/**
 * Bright Data Web Search client — SERP / Scraping Browser backed.
 *
 * Two interchangeable backends, chosen automatically at call time:
 *
 *   1. SERP API  — `POST https://api.brightdata.com/request` with a SERP zone.
 *      Needs BRIGHTDATA_API_KEY + BRIGHTDATA_SERP_ZONE. Fast (~1s), JSON out.
 *   2. Scraping Browser — CDP over `wss://brd-customer-<customer>-zone-<zone>:<pass>@brd.superproxy.io:9222`
 *      (zone type `scraping_browser`). A SERP zone rejects raw HTTP with
 *      "You are trying to use Scraping Browser zone as regular proxy", so a
 *      browser zone *must* be driven with Playwright. Slower (~5s) but works
 *      with the zone this account actually has.
 *
 * Design notes (mirrors `ai_helper.ts` conventions):
 *   - Env is read lazily so tests can flip configuration per case.
 *   - Never throws: returns `null` on failure, reason in `getLastWebSearchError()`.
 *     Checkout must never fail because a search failed.
 *   - Results are normalised, redirect-decoded (bing `ck/a`, google `goto`,
 *     ddg `l/?uddg=`) and cached in-process (TTL) so repeated decline lookups
 *     for the same card/plate text cost nothing.
 *
 * Env:
 *   WEB_SEARCH_ENABLED=0            disable entirely
 *   WEB_SEARCH_ENGINE=google|bing|ddg
 *   WEB_SEARCH_TIMEOUT_MS=45000
 *   WEB_SEARCH_CACHE_TTL_MS=21600000
 *   WEB_SEARCH_IDLE_MS=120000       close the cloud browser after this idle gap
 *   BRIGHTDATA_API_KEY=...
 *   BRIGHTDATA_SERP_ZONE=...        enables the SERP backend
 *   BRIGHTDATA_BROWSER_WS=wss://... full endpoint (overrides the pieces below)
 *   BRIGHTDATA_BROWSER_USER / BRIGHTDATA_BROWSER_PASS
 *   BRIGHTDATA_CUSTOMER / BRIGHTDATA_ZONE / BRIGHTDATA_ZONE_PASS
 *   BRIGHTDATA_BROWSER_HOST=brd.superproxy.io
 *   BRIGHTDATA_BROWSER_PORT=9222
 */

import 'dotenv/config';
import { chromium } from 'playwright';
import * as path from 'path';
import { pathToFileURL } from 'url';

export type SearchEngine = 'google' | 'bing' | 'ddg';
export type SearchBackend = 'serp' | 'browser' | 'direct';

export interface WebSearchResult {
  rank: number;
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  query: string;
  engine: SearchEngine;
  backend: SearchBackend;
  results: WebSearchResult[];
  /** Titles + snippets joined — the field callers classify on. */
  text: string;
  cached: boolean;
  elapsedMs: number;
}

export interface WebSearchOptions {
  engine?: SearchEngine;
  num?: number;
  timeoutMs?: number;
  maxAgeMs?: number;
  /** Bypass the in-process cache for this call. */
  fresh?: boolean;
  /** Force one backend instead of the automatic order. */
  backend?: SearchBackend;
}

/** Minimal shapes so the browser backend can be faked in tests. */
export interface PageLike {
  goto(url: string, options?: any): Promise<any>;
  evaluate(fn: any, arg?: any): Promise<any>;
  waitForSelector?(selector: string, options?: any): Promise<any>;
  url?(): string;
  close(): Promise<void>;
}
export interface ContextLike {
  newPage(): Promise<PageLike>;
  pages(): PageLike[];
}
export interface BrowserLike {
  contexts(): ContextLike[];
  newContext(): Promise<ContextLike>;
  close(): Promise<void>;
}
export type WebSearchConnector = (wsEndpoint: string, timeoutMs: number) => Promise<BrowserLike>;
export type FetchLike = typeof fetch;

const DEFAULT_NUM = 8;
const DEFAULT_TIMEOUT_MS = 45000;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_IDLE_MS = 120000;

function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function getBrightDataApiKey(): string {
  return (process.env.BRIGHTDATA_API_KEY || '').trim();
}

export function getSerpZone(): string {
  return (process.env.BRIGHTDATA_SERP_ZONE || '').trim();
}

/**
 * Resolve the Scraping Browser CDP endpoint from env. Supports either a
 * pre-built URL or the customer/zone/password pieces.
 */
export function getBrowserWsEndpoint(): string | null {
  const direct = (process.env.BRIGHTDATA_BROWSER_WS || '').trim();
  if (direct) return direct;

  const host = (process.env.BRIGHTDATA_BROWSER_HOST || 'brd.superproxy.io').trim();
  const port = (process.env.BRIGHTDATA_BROWSER_PORT || '9222').trim();
  const user = (process.env.BRIGHTDATA_BROWSER_USER || '').trim();
  const pass = (process.env.BRIGHTDATA_BROWSER_PASS || '').trim();
  if (user && pass) return `wss://${user}:${pass}@${host}:${port}`;

  const customer = (process.env.BRIGHTDATA_CUSTOMER || '').trim();
  const zone = (process.env.BRIGHTDATA_ZONE || '').trim();
  const zonePass = (process.env.BRIGHTDATA_ZONE_PASS || '').trim();
  if (customer && zone && zonePass) {
    return `wss://brd-customer-${customer}-zone-${zone}:${zonePass}@${host}:${port}`;
  }
  return null;
}

export function defaultEngine(): SearchEngine {
  // Bing is the default: Google serves its "unusual traffic" captcha to
  // datacentre/cloud-proxy IPs far more often (verified against the Scraping
  // Browser zone), while Bing's `li.b_algo` markup is stable to scrape.
  const raw = (process.env.WEB_SEARCH_ENGINE || 'bing').trim().toLowerCase();
  return raw === 'google' || raw === 'ddg' || raw === 'bing' ? raw : 'bing';
}

export function isWebSearchEnabled(): boolean {
  const raw = (process.env.WEB_SEARCH_ENABLED || '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false;
  // The keyless direct DuckDuckGo fallback needs no credentials, so web search
  // is available even without a Bright Data account.
  return true;
}

/**
 * Auth/session failures are permanent for the whole run: the same zone or CDP
 * socket answers 403 again, so a retry only buys another browser connect.
 * Bright Data sends `403 Auth Failed (customer_suspended)` when the account is
 * suspended — that is the one that makes every dork come back as an error.
 */
export function isFatalSearchError(message: unknown): boolean {
  const text = String(message || '');
  if (!text) return false;
  // 401/403 are permanent (bad key, suspended zone). 407 is deliberately left
  // out: a proxy auth challenge can race the tunnel handshake and clear on a
  // second connect, so it stays inside the normal retry budget.
  return /customer_suspended|customer is suspended|account is (?:suspended|closed|unpaid)|auth failed|authentication failed|unauthorized|invalid (?:token|api key)|zone .*not found|\b(?:401|403)\b/i.test(
    text
  );
}

/**
 * Collapse a Playwright/Bright Data failure into one readable line. The raw
 * message is a chrome call log (`browserType.connectOverCDP: WebSocket
 * error: wss://user:pass@… 403 Auth Failed`), and the dashboard only has room
 * for a sentence — so the transport noise is stripped and the credentials in
 * the CDP URL are redacted before the text reaches the browser.
 */
export function summarizeSearchError(message: unknown, maxLength = 240): string {
  const lines = String(message || '')
    .split('\n')
    .map((line) =>
      line
        // eslint-disable-next-line no-control-regex
        .replace(/\u001b\[[0-9;]*m/g, '')
        // Playwright bullet + `<ws …>` transport marker
        .replace(/^-?\s*(?:<ws [^>]*>|<cdp [^>]*>)?\s*/i, '')
        // `wss://user:pass@host` → `wss://***@host`, then drop the endpoint
        .replace(/([a-z][\w+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
        .replace(/wss?:\/\/\S+/gi, '')
        .replace(/browserType\.connectOverCDP:\s*/i, '')
        .replace(/^(?:browser|serp)\/\w+:\s*/i, '')
        .replace(/WebSocket error:\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
  // Prefer the line that carries the actual cause over the transport noise.
  const cause =
    lines.find((line) => /auth failed|customer_suspended|suspended|unauthorized|\b(?:401|403)\b/i.test(line)) ||
    lines.find((line) => !/^Call log:/i.test(line)) ||
    lines[0] ||
    '';
  return cause.length > maxLength ? `${cause.slice(0, maxLength - 1)}…` : cause;
}

/** Safe (secret-free) description of the active configuration. */
export function webSearchStatus(): {
  enabled: boolean;
  backend: SearchBackend | null;
  engine: SearchEngine;
  serpZone: string | null;
  browserConfigured: boolean;
  browserHost: string;
  apiKeyConfigured: boolean;
} {
  const serpZone = getSerpZone();
  const browserConfigured = !!getBrowserWsEndpoint();
  const backend: SearchBackend | null = serpZone
    ? 'serp'
    : browserConfigured
      ? 'browser'
      : null;
  return {
    enabled: isWebSearchEnabled(),
    backend,
    engine: defaultEngine(),
    serpZone: serpZone || null,
    browserConfigured,
    browserHost: new URL(getBrowserWsEndpoint() || 'wss://brd.superproxy.io:9222').host,
    apiKeyConfigured: !!getBrightDataApiKey(),
  };
}

// ─── Pure helpers (unit-tested, no I/O) ────────────────────────────────────

/** A hit as scraped from the DOM or parsed from the SERP payload. */
export interface RawHit {
  title: string;
  href: string;
  snippet?: string;
}

/** Hosts that show up as chrome around the actual results. */
const NOISE_HOSTS = [
  'google.com',
  'googleadservices.com',
  'googleusercontent.com',
  'gstatic.com',
  'bing.com',
  'microsofttranslator.com',
  'duckduckgo.com',
  'youtube.com',
];

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Build an engine-specific search URL for the given query. */
export function buildSearchUrl(query: string, engine: SearchEngine, num: number = DEFAULT_NUM): string {
  const q = encodeURIComponent(String(query || '').trim());
  const n = clampInt(num, 1, 20, DEFAULT_NUM);
  switch (engine) {
    case 'bing':
      return `https://www.bing.com/search?q=${q}&count=${n}&setlang=en&cc=AU`;
    case 'ddg':
      return `https://html.duckduckgo.com/html/?q=${q}`;
    case 'google':
    default:
      return `https://www.google.com/search?q=${q}&num=${n}&hl=en&gl=au`;
  }
}

function base64UrlDecode(value: string): string | null {
  try {
    const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/** Pull the first http(s) URL out of decoded protobuf/base64 noise. */
function extractHttpUrl(text: string): string | null {
  const match = /https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/.exec(text || '');
  if (!match) return null;
  try {
    return new URL(match[0]).toString();
  } catch {
    return null;
  }
}

function decodeUriSafe(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Decode a search-engine redirect wrapper into the destination URL.
 * Handles Google (`/url?q=`, `/goto?url=<b64>`), Bing (`/ck/a?u=a1<b64url>`) and
 * DuckDuckGo (`/l/?uddg=`). Non-wrapped URLs pass through unchanged.
 */
export function decodeRedirectUrl(href: string): string {
  const rawHref = String(href || '').trim();
  if (!rawHref) return '';

  let candidate = rawHref.replace(/^\/\//, 'https://');
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://www.google.com${candidate.startsWith('/') ? '' : '/'}${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return rawHref;
  }

  const host = parsed.hostname.toLowerCase();
  const engineHost =
    /(^|\.)google\./.test(host) || /(^|\.)bing\.com$/.test(host) || /(^|\.)duckduckgo\.com$/.test(host);
  const wrappedPath = /\/(url|goto|l)$/.test(parsed.pathname) || /\/ck\/a$/.test(parsed.pathname);
  if (!engineHost && !wrappedPath) return parsed.toString();

  const params = parsed.searchParams;
  const uddg = params.get('uddg');
  if (uddg) return extractHttpUrl(uddg) || decodeUriSafe(uddg) || parsed.toString();

  const q = params.get('q');
  if (q && /^https?:\/\//i.test(q)) return q;

  const encoded = params.get('url') || params.get('u');
  if (encoded) {
    if (/^https?:\/\//i.test(encoded)) return extractHttpUrl(encoded) || parsed.toString();
    const payload = encoded.startsWith('a1') ? encoded.slice(2) : encoded;
    const decoded = base64UrlDecode(payload);
    const inner = decoded ? extractHttpUrl(decoded) : null;
    if (inner) return inner;
  }

  return parsed.toString();
}

/** Lower-cased hostname for a URL, `''` when unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isNoiseHost(host: string): boolean {
  return NOISE_HOSTS.some((noise) => host === noise || host.endsWith(`.${noise}`));
}

/** Stable de-dupe key: host + path + query, ignoring hash and tracking params. */
export function normalizeUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_.*|gclid|fbclid|ref|source)$/i.test(key)) parsed.searchParams.delete(key);
    }
    const pathName = parsed.pathname.replace(/\/+$/, '') || '/';
    const search = parsed.searchParams.toString();
    return `${parsed.hostname.toLowerCase().replace(/^www\./, '')}${pathName}${search ? `?${search}` : ''}`;
  } catch {
    return String(url || '').trim();
  }
}

function cleanText(value: unknown, maxLen = 320): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

/**
 * Normalise raw hits into ranked, de-duplicated results. Drops engine chrome,
 * redirect wrappers, empties and anything past `num`.
 */
export function finalizeResults(
  raw: RawHit[],
  engine: SearchEngine,
  num: number = DEFAULT_NUM
): WebSearchResult[] {
  const limit = clampInt(num, 1, 20, DEFAULT_NUM);
  const out: WebSearchResult[] = [];
  const seen = new Set<string>();

  for (const hit of Array.isArray(raw) ? raw : []) {
    const title = cleanText(hit?.title, 200);
    if (!title) continue;

    const url = decodeRedirectUrl(String(hit?.href || ''));
    if (!/^https?:\/\//i.test(url)) continue;

    const host = hostOf(url);
    if (!host || isNoiseHost(host)) continue;

    const key = normalizeUrlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({ rank: out.length + 1, title, url, snippet: cleanText(hit?.snippet) });
    if (out.length >= limit) break;
  }
  return out;
}

// ─── Direct DuckDuckGo fallback (keyless) ──────────────────────────────────

/** Decode text entities + strip tags from a DDG html fragment. */
function ddgText(fragment: string): string {
  return String(fragment || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, code) => {
      try {
        return String.fromCodePoint(Number(code));
      } catch {
        return '';
      }
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse DuckDuckGo's static `html.duckduckgo.com` results page into raw hits.
 * Links arrive as `//duckduckgo.com/l/?uddg=<encoded>` redirects — the shared
 * `decodeRedirectUrl` unwraps them in `finalizeResults`.
 */
export function parseDdgHtml(html: string): RawHit[] {
  const source = String(html || '');
  const snippets: string[] = [];
  const snippetRe = /<a[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = snippetRe.exec(source)) !== null) snippets.push(ddgText(sm[1]));

  const hits: RawHit[] = [];
  const linkRe = /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(source)) !== null) {
    hits.push({
      title: ddgText(lm[2]),
      href: lm[1],
      snippet: snippets[hits.length] || '',
    });
  }
  return hits;
}

/**
 * Keyless fallback: DuckDuckGo's static HTML endpoint fetched directly from the
 * server (no proxy, no API key). Keeps AutoDork alive when Bright Data is
 * unconfigured or suspended (`403 Auth Failed (customer_suspended)`).
 */
async function searchViaDirect(
  query: string,
  num: number,
  timeoutMs: number
): Promise<WebSearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-AU,en;q=0.9',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Direct DDG HTTP ${res.status}`);
    const html = await res.text();
    if (/anomaly|captcha|unusual traffic/i.test(html.slice(0, 4000))) {
      throw new Error('Direct DDG served a captcha/interstitial');
    }
    return finalizeResults(parseDdgHtml(html), 'ddg', num);
  } finally {
    clearTimeout(timer);
  }
}

/** Parse a Bright Data SERP payload (`{organic: [...]}` or a bare array). */
export function parseSerpPayload(payload: any): RawHit[] {
  const list = Array.isArray(payload)
    ? payload
    : payload?.organic || payload?.results || payload?.items || [];
  if (!Array.isArray(list)) return [];
  return list.map((item: any) => ({
    title: String(item?.title ?? item?.name ?? ''),
    href: String(item?.link ?? item?.url ?? item?.href ?? ''),
    snippet: String(item?.description ?? item?.snippet ?? item?.desc ?? ''),
  }));
}

/**
 * In-page result extraction.
 *
 * Kept as source text (not a TS function) because tsx/esbuild injects
 * `__name(...)` helper calls into transpiled function bodies, which blow up
 * inside the page context (`ReferenceError: __name is not defined`).
 */
const EXTRACT_HITS_SRC = `function (engine) {
  var hits = [];
  var text = function (el) { return el && el.textContent ? el.textContent : ''; };
  var first = function (root, selectors) {
    if (!root) return null;
    for (var i = 0; i < selectors.length; i++) {
      var found = root.querySelector(selectors[i]);
      if (found) return found;
    }
    return null;
  };

  if (engine === 'bing') {
    document.querySelectorAll('li.b_algo').forEach(function (li) {
      var a = li.querySelector('h2 a');
      if (!a) return;
      hits.push({
        title: text(a),
        href: a.getAttribute('href') || '',
        snippet: text(first(li, ['.b_caption p', '.b_snippet', 'p']))
      });
    });
  } else if (engine === 'ddg') {
    document.querySelectorAll('a.result__a').forEach(function (a) {
      var block = a.closest('.result');
      hits.push({
        title: text(a),
        href: a.getAttribute('href') || '',
        snippet: text(first(block, ['.result__snippet']))
      });
    });
  } else {
    document.querySelectorAll('#search a h3, #rso a h3, a h3').forEach(function (h3) {
      var a = h3.closest('a');
      if (!a) return;
      var block = h3.closest('div.MjjYud') || h3.closest('div.g') || h3.closest('div[data-hveid]');
      hits.push({
        title: text(h3),
        href: a.getAttribute('href') || '',
        snippet: text(first(block, ['.VwiC3b', '[data-sncf]', '.IsZvec', '.aCOpRe']))
      });
    });
  }
  return hits;
}`;

/** Expression fed to `page.evaluate` — the engine is inlined into the source. */
export function buildExtractExpression(engine: SearchEngine): string {
  return `(${EXTRACT_HITS_SRC})(${JSON.stringify(engine)})`;
}

// ─── In-process cache + last-error capture ──────────────────────────────────

interface CacheEntry {
  at: number;
  resp: WebSearchResponse;
}
const CACHE = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 200;

export function clearWebSearchCache(): void {
  CACHE.clear();
}

let lastError: string | null = null;

/** Reason the most recent `webSearch()` call failed, or null on success. */
export function getLastWebSearchError(): string | null {
  return lastError;
}

/** Reset the remembered search error (e.g. after credentials are swapped). */
export function clearLastWebSearchError(): void {
  lastError = null;
}

function remember(key: string, resp: WebSearchResponse): void {
  if (CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = CACHE.keys().next().value;
    if (oldest !== undefined) CACHE.delete(oldest);
  }
  CACHE.set(key, { at: Date.now(), resp });
}

// ─── Injectable transport (tests swap these out) ────────────────────────────

const defaultFetch: FetchLike = ((...args: Parameters<typeof fetch>) =>
  fetch(...args)) as FetchLike;
let fetchImpl: FetchLike = defaultFetch;

const defaultConnector: WebSearchConnector = async (wsEndpoint, timeoutMs) =>
  (await chromium.connectOverCDP(wsEndpoint, { timeout: timeoutMs })) as unknown as BrowserLike;
let connector: WebSearchConnector = defaultConnector;

/** Override the HTTP transport used by the SERP backend. Pass null to reset. */
export function setWebSearchFetch(fn: FetchLike | null): void {
  fetchImpl = fn || defaultFetch;
}

/** Override the Playwright connector used by the browser backend. Null resets. */
export function setWebSearchConnector(fn: WebSearchConnector | null): void {
  connector = fn || defaultConnector;
}

/** Titles + snippets joined; the blob callers classify on. */
export function composeText(results: WebSearchResult[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const r of results) {
    const line = `${r.title}. ${r.snippet}`.replace(/\s+/g, ' ').trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines.join('\n');
}

// ─── Cloud browser session (Bright Data Scraping Browser) ──────────────────

interface BrowserSession {
  browser: BrowserLike;
  page: PageLike;
  idle: ReturnType<typeof setTimeout> | null;
}

let session: BrowserSession | null = null;

/** Tear down the pooled cloud browser session (idempotent). */
export async function closeWebSearchSession(): Promise<void> {
  const current = session;
  session = null;
  if (!current) return;
  if (current.idle) clearTimeout(current.idle);
  try {
    await current.page.close();
  } catch {
    /* page already gone */
  }
  try {
    await current.browser.close();
  } catch {
    /* CDP socket already dropped */
  }
}

function touchIdle(): void {
  if (!session) return;
  if (session.idle) clearTimeout(session.idle);
  const idleMs = envNum('WEB_SEARCH_IDLE_MS', DEFAULT_IDLE_MS);
  const owner = session;
  const timer = setTimeout(() => {
    if (session === owner) void closeWebSearchSession();
  }, idleMs);
  if (typeof (timer as any).unref === 'function') (timer as any).unref();
  owner.idle = timer;
}

async function getSessionPage(timeoutMs: number): Promise<PageLike> {
  if (session) {
    touchIdle();
    return session.page;
  }
  const wsEndpoint = getBrowserWsEndpoint();
  if (!wsEndpoint) {
    throw new Error(
      'Scraping Browser not configured (set BRIGHTDATA_BROWSER_WS or BRIGHTDATA_CUSTOMER + BRIGHTDATA_ZONE + BRIGHTDATA_ZONE_PASS)'
    );
  }
  const browser = await connector(wsEndpoint, timeoutMs);
  const contexts = typeof browser.contexts === 'function' ? browser.contexts() : [];
  const context = contexts[0] || (await browser.newContext());
  const page = await context.newPage();
  session = { browser, page, idle: null };
  touchIdle();
  return page;
}

async function searchViaSerp(
  query: string,
  engine: SearchEngine,
  num: number,
  timeoutMs: number
): Promise<WebSearchResult[]> {
  const zone = getSerpZone();
  const apiKey = getBrightDataApiKey();
  if (!zone || !apiKey) {
    throw new Error('SERP backend not configured (BRIGHTDATA_SERP_ZONE + BRIGHTDATA_API_KEY)');
  }
  const base = (process.env.BRIGHTDATA_API_BASE || 'https://api.brightdata.com').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        zone,
        url: buildSearchUrl(query, engine, num),
        format: 'json',
        data_format: 'parsed_light',
        method: 'GET',
      }),
      signal: controller.signal,
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`SERP HTTP ${res.status}: ${body.slice(0, 180)}`);
    let payload: any = null;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error('SERP returned non-JSON payload');
    }
    return finalizeResults(parseSerpPayload(payload), engine, num);
  } finally {
    clearTimeout(timer);
  }
}

const RESULT_SELECTOR: Record<SearchEngine, string> = {
  google: '#search a h3, #rso a h3, a h3',
  bing: 'li.b_algo h2 a',
  ddg: 'a.result__a',
};

// One cloud page cannot be navigated twice at once (two dork scans, or a retry
// overlapping the previous attempt), so navigations are serialised.
let navigationLock: Promise<void> = Promise.resolve();

function withNavigationLock<T>(task: () => Promise<T>): Promise<T> {
  const run = navigationLock.then(task, task);
  navigationLock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function searchViaBrowser(
  query: string,
  engine: SearchEngine,
  num: number,
  timeoutMs: number
): Promise<WebSearchResult[]> {
  const url = buildSearchUrl(query, engine, num);
  let attempts = 0;
  for (;;) {
    try {
      return await withNavigationLock(async () => {
        const page = await getSessionPage(timeoutMs);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        const landed = typeof page.url === 'function' ? page.url() : '';
        if (/\/sorry\/|captcha|unusual traffic/i.test(landed)) {
          throw new Error(`${engine} served a captcha/interstitial (${landed.slice(0, 100)})`);
        }
        // Cloud browsers stream results in after DOM ready — give them a moment.
        if (typeof page.waitForSelector === 'function') {
          await page
            .waitForSelector(RESULT_SELECTOR[engine], { timeout: Math.min(timeoutMs, 15000) })
            .catch(() => undefined);
        }
        const raw = (await page.evaluate(buildExtractExpression(engine))) as RawHit[];
        return finalizeResults(raw, engine, num);
      });
    } catch (error: any) {
      const message = error?.message || String(error);
      // A captcha is an engine-level answer, not a dead session — retrying the
      // same engine on a fresh browser just burns time, so fail fast.
      if (/captcha|interstitial/i.test(message)) throw error;
      // A dead CDP session is the common failure — drop it and retry once.
      await closeWebSearchSession();
      if (++attempts >= 2) throw error;
    }
  }
}

// ─── Public entry points ───────────────────────────────────────────────────

function backendOrder(): SearchBackend[] {
  const order: SearchBackend[] = [];
  if (getSerpZone() && getBrightDataApiKey()) order.push('serp');
  if (getBrowserWsEndpoint()) order.push('browser');
  // Keyless rescue: when Bright Data is unconfigured or suspended, direct
  // DuckDuckGo keeps scans running from the server's own IP.
  order.push('direct');
  return order;
}

/** Primary engine plus one fallback (Google captchas datacentre IPs). */
export function engineLadder(primary: SearchEngine): SearchEngine[] {
  const fallback: Record<SearchEngine, SearchEngine> = { google: 'bing', bing: 'google', ddg: 'bing' };
  const second = fallback[primary];
  return second && second !== primary ? [primary, second] : [primary];
}

/**
 * Run one web search. Never throws — returns `null` and records the reason in
 * `getLastWebSearchError()`. Successful responses are cached in-process for
 * `maxAgeMs` (default 6h) so repeated lookups are free.
 */
export async function webSearch(
  query: string,
  opts: WebSearchOptions = {}
): Promise<WebSearchResponse | null> {
  const q = String(query || '').replace(/\s+/g, ' ').trim();
  if (!q) {
    lastError = 'empty query';
    return null;
  }
  if (!isWebSearchEnabled()) {
    lastError = 'web search disabled or unconfigured';
    return null;
  }

  const engine = opts.engine || defaultEngine();
  const num = clampInt(opts.num, 1, 20, DEFAULT_NUM);
  const timeoutMs = clampInt(
    opts.timeoutMs,
    1000,
    180000,
    envNum('WEB_SEARCH_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)
  );
  const ttlMs = opts.maxAgeMs ?? envNum('WEB_SEARCH_CACHE_TTL_MS', DEFAULT_CACHE_TTL_MS);
  const cacheKey = `${engine}|${num}|${q.toLowerCase()}`;

  if (!opts.fresh) {
    const hit = CACHE.get(cacheKey);
    if (hit && Date.now() - hit.at <= ttlMs) {
      return { ...hit.resp, cached: true, elapsedMs: 0 };
    }
  }

  const order = opts.backend ? [opts.backend] : backendOrder();
  if (!order.length) {
    lastError = 'no search backend configured';
    return null;
  }

  const started = Date.now();
  const failures: string[] = [];
  let firstEmpty: WebSearchResponse | null = null;
  const engines = opts.engine ? [opts.engine] : engineLadder(engine);

  for (const backend of order) {
    // A valid empty answer from a cloud backend means "nothing indexed" — the
    // direct fallback must not override it (or pay a needless request).
    if (backend === 'direct' && firstEmpty) break;
    // The direct fallback always queries DuckDuckGo's html endpoint — the
    // engine ladder (bing/google) only applies to the cloud backends.
    const backendEngines: SearchEngine[] =
      backend === 'direct' ? ['ddg'] : engines;
    for (const attemptEngine of backendEngines) {
      try {
        const results =
          backend === 'serp'
            ? await searchViaSerp(q, attemptEngine, num, timeoutMs)
            : backend === 'direct'
              ? await searchViaDirect(q, num, timeoutMs)
              : await searchViaBrowser(q, attemptEngine, num, timeoutMs);

        const resp: WebSearchResponse = {
          query: q,
          engine: attemptEngine,
          backend,
          results,
          text: composeText(results),
          cached: false,
          elapsedMs: Date.now() - started,
        };

        if (results.length > 0) {
          remember(cacheKey, resp);
          lastError = null;
          return resp;
        }

        // An empty result set is a valid answer ("nothing indexed"), not a
        // failure — but a later attempt may still know better, so keep trying.
        failures.push(`${backend}/${attemptEngine}: 0 results`);
        if (!firstEmpty) firstEmpty = resp;
      } catch (error: any) {
        // One line per backend/engine: the raw Playwright stack is unreadable
        // in a dashboard log and in the per-dork `details` column.
        failures.push(`${backend}/${attemptEngine}: ${summarizeSearchError(error?.message || error)}`);
      }
    }
  }

  if (firstEmpty) {
    remember(cacheKey, firstEmpty);
    lastError = null;
    return firstEmpty;
  }

  // Both engines usually fail the same way, so dedupe on the failure text and
  // keep the first backend/engine that reported it.
  const unique = new Map<string, string>();
  for (const failure of failures) {
    const payload = failure.replace(/^[\w-]+\/[\w-]+:\s*/, '');
    if (!unique.has(payload)) unique.set(payload, failure);
  }
  lastError = [...unique.values()].join(' | ').slice(0, 600) || 'search failed';
  return null;
}

/** Convenience wrapper for callers that only want the text blob. */
export async function webSearchText(
  query: string,
  opts: WebSearchOptions = {}
): Promise<string | null> {
  const resp = await webSearch(query, opts);
  return resp ? resp.text : null;
}

/** Exposed for callers that size their own pools/timeouts. */
export const WEB_SEARCH_DEFAULTS = Object.freeze({
  num: DEFAULT_NUM,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  cacheTtlMs: DEFAULT_CACHE_TTL_MS,
  idleMs: DEFAULT_IDLE_MS,
});

// ─── CLI: npx tsx src/web_search.ts "site:example.com admin" ────────────────

const isMain = process.argv[1]
  ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
  : false;

if (isMain) {
  const query = process.argv.slice(2).join(' ').trim() || 'site:example.com admin';
  console.log('[web_search] config:', JSON.stringify(webSearchStatus()));
  webSearch(query, { fresh: true })
    .then((resp) => {
      if (!resp) {
        console.error('[web_search] failed:', getLastWebSearchError());
        process.exitCode = 1;
        return;
      }
      console.log(
        `[web_search] ${resp.backend}/${resp.engine} — ${resp.results.length} results in ${resp.elapsedMs}ms`
      );
      for (const r of resp.results) {
        console.log(`  ${r.rank}. ${r.title}\n     ${r.url}\n     ${r.snippet}`);
      }
    })
    .catch((error) => {
      console.error('[web_search] fatal:', error?.message || error);
      process.exitCode = 1;
    })
    .finally(() => closeWebSearchSession());
}
