/**
 * Shared stealth browser launcher with Cloudflare bypass context.
 * Used by all automation scripts for consistent anti-detection.
 */
import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import type { Browser, BrowserContext, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { getFingerprintRotation, type FingerprintProfile } from './fingerprint.js';

const __browserDir = path.dirname(fileURLToPath(import.meta.url));
function resolveDefaultDataDir(): string {
  let dir = __browserDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return path.join(dir, 'data');
    }
    const parent = path.resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__browserDir, '..', 'data');
}
const DEFAULT_DATA_DIR = resolveDefaultDataDir();

// Register stealth plugin
// @ts-ignore
chromium.use(StealthPlugin());


// ─── IPRoyal Proxy Pool ──────────────────────────────────────────────────────────
// Sticky-session rotating exit pool. Each endpoint is a host:port:user:pass
// seed loaded from IPROYAL_ENDPOINTS (newline-separated). The pool round-robins
// healthy endpoints per browser launch and marks an endpoint unhealthy after 3
// consecutive launch failures. Endpoints share the same zone health file so the
// dashboard /api/proxy/zones surface and checkout flows read one source of truth.

interface ProxyZone {
  id: string;
  label: string;
  country: string;
  healthy: boolean;
  latency: number;
  lastChecked: number;
  failCount: number;
}

function getBrightDataCredentials(): { host: string; port: string; user: string; pass: string } {
  return {
    host: (process.env.BRIGHTDATA_HOST || 'brd.superproxy.io').trim(),
    port: (process.env.BRIGHTDATA_PORT || '33335').trim(),
    // Credentials MUST come from environment — never hardcode secrets in source.
    user: (process.env.BRIGHTDATA_USER || '').trim(),
    pass: (process.env.BRIGHTDATA_PASS || '').trim(),
  };
}

// Web Unlocker supports country routing via -country-{code} suffix on username
const PROXY_ZONES: ProxyZone[] = [
  { id: 'web_unlocker_au', label: 'Web Unlocker (AU)', country: 'au', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
  { id: 'web_unlocker', label: 'Web Unlocker', country: 'global', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
];

// ─── IPRoyal sticky-session endpoint pool ─────────────────────────────────────
// Seed format per endpoint: host:port:user:pass (whitespace/newline separated).
// IPRoyal rotates the exit IP inside one endpoint per sticky session; multiple
// endpoints give us multiple independent exits to round-robin across launches.
interface IPRoyalEndpoint extends ProxyZone {
  host: string;
  port: string;
  username: string;
  password: string;
}

const IPROYAL_FAIL_THRESHOLD = 3;

function readIPRoyalEnvRaw(): string {
  const direct = process.env.IPROYAL_ENDPOINTS;
  if (direct && direct.trim()) return direct;
  // Fallback: collect numbered IPROYAL_SEED_<N> vars if IPROYAL_ENDPOINTS is unset
  const numbered = Object.keys(process.env)
    .filter(k => /^IPROYAL_SEED_\d+$/.test(k) && process.env[k]?.trim())
    .sort((a, b) => parseInt(a.slice('IPROYAL_SEED_'.length), 10) - parseInt(b.slice('IPROYAL_SEED_'.length), 10))
    .map(k => process.env[k]!.trim());
  return numbered.join('\n');
}

function parseIPROYALEndpoints(raw: string | undefined): IPRoyalEndpoint[] {
  if (!raw) return [];
  const out: IPRoyalEndpoint[] = [];
  const seen = new Set<string>();
  // Normalize literal "\n" / "\r\n" escapes (e.g. bash `source .env` double-quoted strings)
  const normalized = raw.replace(/(?:\\r)?\\n/g, '\n');
  const seeds = normalized.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  for (const seed of seeds) {
    const parts = seed.split(':');
    if (parts.length < 4) continue;
    const [host, port, username, ...rest] = parts;
    const password = rest.join(':');
    if (!host || !port || !username || !password) continue;
    const key = `${host}:${port}:${username}:${password}`;
    if (seen.has(key)) continue; // dedupe identical exits — but keep distinct sticky sessions
    seen.add(key);
    const countryMatch = password.match(/_country-([a-z]{2})(?:_|$)/i);
    const country = countryMatch ? countryMatch[1].toLowerCase() : 'au';
    out.push({
      id: `iproyal_${out.length + 1}`,
      label: `IPRoyal #${out.length + 1}`,
      country,
      host,
      port,
      username,
      password,
      healthy: true,
      latency: 0,
      lastChecked: 0,
      failCount: 0,
    });
  }
  return out;
}

let iproyalExplicitlyReloaded = false;
let IPROYAL_ENDPOINTS: IPRoyalEndpoint[] = parseIPROYALEndpoints(readIPRoyalEnvRaw());

function ensureIPRoyalLoadedFromEnv() {
  // If browser.ts was imported before dotenv.config() populated process.env,
  // pick up env seeds lazily without overriding an explicit reloadIPRoyalPool('').
  if (!iproyalExplicitlyReloaded && IPROYAL_ENDPOINTS.length === 0) {
    const raw = readIPRoyalEnvRaw();
    if (raw) {
      IPROYAL_ENDPOINTS = parseIPROYALEndpoints(raw);
    }
  }
}

/**
 * Re-seed the IPRoyal pool from an explicit endpoint list (or from env when
 * omitted). Exists for testability and for ops hot-reload after rotating
 * credentials without a process restart.
 * @internal
 */
export function reloadIPRoyalPool(raw?: string): IPRoyalEndpoint[] {
  iproyalExplicitlyReloaded = raw !== undefined;
  const source = raw !== undefined ? raw : readIPRoyalEnvRaw();
  IPROYAL_ENDPOINTS = parseIPROYALEndpoints(source);
  iproyalRotationIndex = 0;
  writeProxyHealth();
  return getIPRoyalEndpoints();
}

export function getIPRoyalEndpoints(): IPRoyalEndpoint[] {
  ensureIPRoyalLoadedFromEnv();
  return IPROYAL_ENDPOINTS.map(e => ({ ...e }));
}

export function hasIPRoyalPool(): boolean {
  ensureIPRoyalLoadedFromEnv();
  return IPROYAL_ENDPOINTS.length > 0;
}

/** Number of seeded IPRoyal sticky endpoints (0 = pool disabled). */
export function IPROYAL_POOL_SIZE(): number {
  ensureIPRoyalLoadedFromEnv();
  return IPROYAL_ENDPOINTS.length;
}

export function buildIPRoyalConfig(endpoint: IPRoyalEndpoint): { server: string; username: string; password: string } {
  // IPRoyal residential/sticky endpoints (e.g. geo.iproyal.com:12321) accept
  // standard HTTP CONNECT proxy tunnels for both HTTP and HTTPS target sites.
  // Using https:// makes Chromium attempt TLS directly to the proxy port and fail.
  return {
    server: `http://${endpoint.host}:${endpoint.port}`,
    username: endpoint.username,
    password: endpoint.password,
  };
}

let iproyalRotationIndex = 0;

/** Round-robin across healthy IPRoyal endpoints. Returns null when pool empty. */
export function getNextHealthyIPRoyalEndpoint(): IPRoyalEndpoint | null {
  ensureIPRoyalLoadedFromEnv();
  if (IPROYAL_ENDPOINTS.length === 0) return null;
  const healthy = IPROYAL_ENDPOINTS.filter(e => e.healthy);
  if (healthy.length === 0) {
    // All endpoints tripped — reset and retry so a transient outage doesn't
    // kill the pool permanently (matches Bright Data pool behaviour).
    IPROYAL_ENDPOINTS.forEach(e => { e.healthy = true; e.failCount = 0; });
    iproyalRotationIndex = 1;
    writeProxyHealth();
    return IPROYAL_ENDPOINTS[0];
  }
  const endpoint = healthy[iproyalRotationIndex % healthy.length];
  iproyalRotationIndex++;
  return endpoint;
}

export function markIPRoyalFailure(endpointId: string) {
  ensureIPRoyalLoadedFromEnv();
  const endpoint = IPROYAL_ENDPOINTS.find(e => e.id === endpointId);
  if (!endpoint) return;
  endpoint.failCount++;
  endpoint.lastChecked = Date.now();
  if (endpoint.failCount >= IPROYAL_FAIL_THRESHOLD) {
    endpoint.healthy = false;
    console.log(`[IPROYAL] Endpoint ${endpoint.label} marked unhealthy after ${endpoint.failCount} failures`);
  }
  writeProxyHealth();
}

export function markIPRoyalSuccess(endpointId: string, latencyMs: number) {
  ensureIPRoyalLoadedFromEnv();
  const endpoint = IPROYAL_ENDPOINTS.find(e => e.id === endpointId);
  if (!endpoint) return;
  endpoint.healthy = true;
  endpoint.failCount = 0;
  endpoint.latency = latencyMs;
  endpoint.lastChecked = Date.now();
  writeProxyHealth();
}

export function findIPRoyalEndpoint(zoneId: string): IPRoyalEndpoint | null {
  ensureIPRoyalLoadedFromEnv();
  return IPROYAL_ENDPOINTS.find(e => e.id === zoneId) || null;
}

let zoneRotationIndex = 0;
let proxyEnabled = false;
let proxyEnabledExplicitlySet = false;
// Avoid writing to real data/proxy_health.json during Vitest runs unless set explicitly.
let proxyHealthFile = process.env.VITEST ? '' : path.join(DEFAULT_DATA_DIR, 'proxy_health.json');

export function setProxyHealthFile(filePath: string) {
  proxyHealthFile = filePath;
}

export function getProxyHealthFile(): string {
  return proxyHealthFile;
}

export function setProxyEnabled(enabled: boolean) {
  proxyEnabled = enabled;
  proxyEnabledExplicitlySet = true;
}

export function isProxyEnabled() {
  return proxyEnabled;
}

export function readProxyEnabledFromDisk(dataDir: string = DEFAULT_DATA_DIR): boolean {
  const filePath = path.join(dataDir, 'proxy_enabled.json');
  try {
    if (!fs.existsSync(filePath)) return false;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')).enabled === true;
  } catch {
    return false;
  }
}

export function syncProxyEnabledFromDisk(dataDir: string = DEFAULT_DATA_DIR): boolean {
  const enabled = readProxyEnabledFromDisk(dataDir);
  setProxyEnabled(enabled);
  return enabled;
}

export function describeActiveProxyPool(): string {
  ensureIPRoyalLoadedFromEnv();
  const parts: string[] = [];
  if (IPROYAL_ENDPOINTS.length > 0) {
    const healthy = IPROYAL_ENDPOINTS.filter(e => e.healthy).length;
    parts.push(`IPRoyal (${healthy}/${IPROYAL_ENDPOINTS.length} healthy sticky exits)`);
  }
  const bd = getBrightDataCredentials();
  if (bd.user && bd.pass) {
    parts.push(`Bright Data (${bd.host}:${bd.port})`);
  }
  return parts.length > 0 ? parts.join(' + ') : 'no proxy credentials configured (direct fallback)';
}

/** Detect proxy / transport errors that warrant marking an endpoint failed and rotating. */
export function isProxyNetworkError(err: unknown): boolean {
  const msg = typeof err === 'string' ? err : ((err as any)?.message || String(err || ''));
  return /(ERR_PROXY_|ERR_TUNNEL_CONNECTION_FAILED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED|ERR_SOCKS_|ERR_TIMED_OUT|ERR_EMPTY_RESPONSE|ERR_SSL_PROTOCOL_ERROR|Proxy Authentication Required|407\b)/i.test(msg);
}

/** Snapshot of every pool endpoint (Bright Data zones + IPRoyal sticky exits). */
export function getProxyZones(): ProxyZone[] {
  ensureIPRoyalLoadedFromEnv();
  const merged: ProxyZone[] = [...PROXY_ZONES];
  for (const e of IPROYAL_ENDPOINTS) {
    merged.push({
      id: e.id,
      label: e.label,
      country: e.country,
      healthy: e.healthy,
      latency: e.latency,
      lastChecked: e.lastChecked,
      failCount: e.failCount,
    });
  }
  return merged.map(z => ({ ...z }));
}

function writeProxyHealth() {
  if (!proxyHealthFile) return;
  try {
    const dir = path.dirname(proxyHealthFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(proxyHealthFile, JSON.stringify(getProxyZones().map(z => ({
      id: z.id, label: z.label, country: z.country,
      healthy: z.healthy, latency: z.latency,
      lastChecked: z.lastChecked, failCount: z.failCount
    })), null, 2));
  } catch {}
}

export function getProxyConfigForZone(zoneId: string): { server: string; username: string; password: string } | null {
  // IPRoyal sticky endpoint ids resolve through the IPRoyal pool.
  const royal = findIPRoyalEndpoint(zoneId);
  if (royal) return buildIPRoyalConfig(royal);
  const bd = getBrightDataCredentials();
  if (!bd.user || !bd.pass) return null;
  const zone = PROXY_ZONES.find(z => z.id === zoneId);
  if (!zone) return null;
  // Web Unlocker country routing: append -country-{code} to username
  const username = zone.country && zone.country !== 'global'
    ? `${bd.user}-country-${zone.country}`
    : bd.user;
  // Bright Data superproxy (port 33335) expects plain HTTP CONNECT tunneling.
  return {
    server: `http://${bd.host}:${bd.port}`,
    username,
    password: bd.pass,
  };
}

export function getNextHealthyZone(): ProxyZone | null {
  const healthy = PROXY_ZONES.filter(z => z.healthy);
  if (healthy.length === 0) {
    // All zones unhealthy — reset and try again
    PROXY_ZONES.forEach(z => { z.healthy = true; z.failCount = 0; });
    zoneRotationIndex = 1;
    writeProxyHealth();
    return PROXY_ZONES[0];
  }
  const zone = healthy[zoneRotationIndex % healthy.length];
  zoneRotationIndex++;
  return zone;
}

export function markZoneFailure(zoneId: string) {
  // IPRoyal endpoints track their own health counters.
  if (findIPRoyalEndpoint(zoneId)) { markIPRoyalFailure(zoneId); return; }
  const zone = PROXY_ZONES.find(z => z.id === zoneId);
  if (!zone) return;
  zone.failCount++;
  zone.lastChecked = Date.now();
  if (zone.failCount >= 3) {
    zone.healthy = false;
    console.log(`[PROXY] Zone ${zone.label} marked unhealthy after ${zone.failCount} failures`);
  }
  writeProxyHealth();
}

export function markZoneSuccess(zoneId: string, latencyMs: number) {
  if (findIPRoyalEndpoint(zoneId)) { markIPRoyalSuccess(zoneId, latencyMs); return; }
  const zone = PROXY_ZONES.find(z => z.id === zoneId);
  if (!zone) return;
  zone.healthy = true;
  zone.failCount = 0;
  zone.latency = latencyMs;
  zone.lastChecked = Date.now();
  writeProxyHealth();
}

export async function checkProxyHealth(zoneId: string): Promise<{ healthy: boolean; latency: number; error?: string; geo?: any; proxyServer?: string }> {
  const config = getProxyConfigForZone(zoneId);
  if (!config) return { healthy: false, latency: 0, error: 'No credentials configured for proxy zone' };
  const start = Date.now();
  try {
    const browser = await chromium.launch({
      headless: true,
      proxy: { server: config.server, username: config.username, password: config.password },
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--ignore-certificate-errors',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    });
    let status = 0;
    let content: string | null = null;
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const page = await context.newPage();
        const response = await page.goto('https://ipinfo.io/json', { timeout: 15000, waitUntil: 'domcontentloaded' });
        status = response?.status() ?? 0;
        content = await page.textContent('body');
      } finally {
        await context.close().catch(() => {});
      }
    } finally {
      await browser.close().catch(() => {});
    }
    const latency = Date.now() - start;
    if (status < 200 || status >= 300) {
      markZoneFailure(zoneId);
      return { healthy: false, latency, error: `Proxy probe returned HTTP ${status || 'no response'}`, proxyServer: config.server };
    }
    let geo: any = null;
    try { geo = JSON.parse(content || ''); } catch {}
    if (!geo || typeof geo !== 'object' || typeof geo.ip !== 'string' || !geo.ip.trim()) {
      markZoneFailure(zoneId);
      return { healthy: false, latency, error: 'Proxy probe did not return valid IP JSON from ipinfo.io', proxyServer: config.server };
    }
    // Mark the originating endpoint/zone healthy via markZoneSuccess (covers IPRoyal + BrightData).
    markZoneSuccess(zoneId, latency);
    return { healthy: true, latency, geo, proxyServer: config.server };
  } catch (e: any) {
    const latency = Date.now() - start;
    markZoneFailure(zoneId);
    return { healthy: false, latency, error: e?.message || String(e), proxyServer: config.server };
  }
}

/** Standard anti-detection HTTP headers for Australian browsing */
/**
 * Context-wide extra headers.
 *
 * IMPORTANT: do NOT add any `Sec-Fetch-*` key here.
 *
 * Playwright's `extraHTTPHeaders` are stamped on EVERY request in the context and,
 * as soon as one `Sec-Fetch-*` header is overridden, Chromium stops computing the
 * rest of the `Sec-Fetch-*` set for that request. The plate-search POST then goes
 * out with a partial/inconsistent Sec-Fetch trio (e.g. `sec-fetch-dest=document`
 * with no `sec-fetch-mode`/`sec-fetch-site`) and the WA DoT (Wicket) account
 * lookup silently answers with the bare search form
 * (`.../accountlookup/?1`) instead of the results page
 * (`.../accountlookup/wicket/page?1`) — i.e. the "search submit failed silently"
 * failure. Verified empirically: adding any single one of
 * `Sec-Fetch-Dest: document`, `Sec-Fetch-Mode: navigate`,
 * `Sec-Fetch-Site: none`, `Sec-Fetch-User: ?1` reproduces it; removing them all
 * (letting Chromium emit correct per-request values) fixes it.
 */
const STEALTH_HEADERS = {
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-AU,en-GB;q=0.9,en-US;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  'Upgrade-Insecure-Requests': undefined,
  'Referer': 'https://www.google.com.au/',
};

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

// Randomized UA pool for desktop Chrome
const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
];

// Randomized viewport pool
const VIEWPORT_POOL = [
  { width: 1920, height: 1080 },
  { width: 1536, height: 864 },
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 1280, height: 720 },
];

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Simulate human-like mouse movements on a page.
 * Call after page.goto to add realistic interaction noise.
 */
export async function humanizeMouse(page: Page): Promise<void> {
  try {
    const w = page.viewportSize()?.width || 1366;
    const h = page.viewportSize()?.height || 768;
    // Move to a few random points with small delays
    for (let i = 0; i < 3; i++) {
      const x = Math.floor(Math.random() * (w - 100)) + 50;
      const y = Math.floor(Math.random() * (h - 100)) + 50;
      await page.mouse.move(x, y, { steps: 5 + Math.floor(Math.random() * 10) });
      await page.waitForTimeout(200 + Math.random() * 500);
    }
  } catch {}
}

interface LaunchOptions {
  headless?: boolean;
  viewport?: { width: number; height: number };
  mobile?: boolean;
  proxy?: boolean;
  /** Optional proxy exit country used to align context locale/timezone/geo */
  proxyCountry?: string;
  /** Explicit fingerprint profile (bypasses rotation) */
  fingerprint?: FingerprintProfile;
}

/**
 * Inject runtime JS patches to defeat fingerprint checks.
 * Runs before any page script via addInitScript.
 */
async function applyAntiDetectPatches(context: BrowserContext, fp?: FingerprintProfile) {
  await context.addInitScript((profile: FingerprintProfile | undefined) => {
    // Fingerprint values from the rotation profile (fallback: derive from UA)
    const FP = profile || null;
    // Seeded random for consistent session fingerprint (use profile seed if provided)
    let seed = FP ? FP.canvasSeed : Date.now();
    const seededRandom = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    const randomInt = (min: number, max: number) => Math.floor(seededRandom() * (max - min + 1)) + min;
    const randomFloat = (min: number, max: number) => seededRandom() * (max - min) + min;

    // Use profile values if available; otherwise derive from UA
    const ua = FP ? FP.userAgent : navigator.userAgent;
    const platform = FP ? FP.platform : (() => {
      if (ua.includes('Macintosh') || ua.includes('Mac OS X')) return 'MacIntel';
      if (ua.includes('Linux')) return 'Linux x86_64';
      return 'Win32';
    })();
    const vendor = FP ? FP.webglVendor : (() => {
      if (platform === 'MacIntel') return 'Google Inc. (Intel)';
      if (platform === 'Linux x86_64') return 'Google Inc. (AMD)';
      return 'Google Inc. (NVIDIA)';
    })();
    const renderer = FP ? FP.webglRenderer : (() => {
      if (platform === 'MacIntel') return 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)';
      if (platform === 'Linux x86_64') return 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)';
      return 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)';
    })();

    // Languages — use profile's shuffled array if available, else shuffle from pool
    const langPool = FP ? FP.languages : ['en-AU', 'en-GB', 'en-US', 'en'];
    Object.defineProperty(navigator, 'languages', { get: () => FP ? [...langPool] : langPool.sort(() => seededRandom() - 0.5) });
    Object.defineProperty(navigator, 'language', { get: () => FP ? FP.locale : 'en-AU' });

    // Platform / hardware / touch (from profile if available)
    Object.defineProperty(navigator, 'platform', { get: () => platform });
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => FP ? FP.hardwareConcurrency : randomInt(4, 16) });
    Object.defineProperty(navigator, 'deviceMemory', { get: () => FP ? FP.deviceMemory : randomInt(4, 16) });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => FP ? FP.maxTouchPoints : 0 });

    // Screen dimensions — use profile if available, else match viewport
    const screenWidth = FP ? FP.screenWidth : window.innerWidth;
    const screenHeight = FP ? FP.screenHeight : window.innerHeight;
    Object.defineProperty(screen, 'width', { get: () => screenWidth });
    Object.defineProperty(screen, 'height', { get: () => screenHeight });
    Object.defineProperty(screen, 'availWidth', { get: () => screenWidth });
    Object.defineProperty(screen, 'availHeight', { get: () => screenHeight - 40 });
    Object.defineProperty(screen, 'colorDepth', { get: () => 24 });
    Object.defineProperty(screen, 'pixelDepth', { get: () => 24 });

    // WebGL vendor/renderer (consistent with platform)
    const getParameter = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function (param: number) {
      if (param === 37445) return vendor;
      if (param === 37446) return renderer;
      return getParameter.call(this, param);
    };

    // WebGL2 spoofing
    if ((window as any).WebGL2RenderingContext) {
      const getParameter2 = (window as any).WebGL2RenderingContext.prototype.getParameter;
      (window as any).WebGL2RenderingContext.prototype.getParameter = function (param: number) {
        if (param === 37445) return vendor;
        if (param === 37446) return renderer;
        return getParameter2.call(this, param);
      };
    }

    // Enhanced canvas fingerprint noise with entropy
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (type?: string, quality?: number) {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 16 && this.height > 16) {
        // Add subtle noise with entropy-based positioning
        const noiseCount = randomInt(3, 8);
        for (let i = 0; i < noiseCount; i++) {
          const x = randomInt(0, this.width - 1);
          const y = randomInt(0, this.height - 1);
          const imgData = ctx.getImageData(x, y, 1, 1);
          imgData.data[0] = imgData.data[0] ^ randomInt(1, 2);
          imgData.data[1] = imgData.data[1] ^ randomInt(1, 2);
          imgData.data[2] = imgData.data[2] ^ randomInt(1, 2);
          ctx.putImageData(imgData, x, y);
        }
      }
      return origToDataURL.call(this, type, quality);
    };

    // Canvas getImageData noise
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (sx: number, sy: number, sw: number, sh: number) {
      const imageData = origGetImageData.call(this, sx, sy, sw, sh);
      if (imageData.data.length > 0) {
        // Add subtle noise to first few pixels
        for (let i = 0; i < Math.min(12, imageData.data.length); i += 4) {
          imageData.data[i] = imageData.data[i] ^ randomInt(0, 1);
        }
      }
      return imageData;
    };

    // AudioContext fingerprint spoofing with consistent noise
    const AudioContextOrig = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (AudioContextOrig) {
      const AudioContextProxy = new Proxy(AudioContextOrig, {
        construct(target: any, args: any[]) {
          const ctx = new target(...args);
          const origCreateAnalyser = ctx.createAnalyser;
          ctx.createAnalyser = function () {
            const analyser = origCreateAnalyser.call(this);
            const origGetChannelData = analyser.getChannelData;
            analyser.getChannelData = function (index: number) {
              const data = origGetChannelData.call(this, index);
              // Add consistent noise based on seed
              for (let i = 0; i < data.length; i++) {
                data[i] = data[i] + randomFloat(-0.0001, 0.0001);
              }
              return data;
            };
            return analyser;
          };
          return ctx;
        },
      });
      (window as any).AudioContext = AudioContextProxy;
      if ((window as any).webkitAudioContext) {
        (window as any).webkitAudioContext = AudioContextProxy;
      }
    }

    // WebRTC IP leak prevention with ICE candidate filtering
    const RTCPeerConnectionOrig = (window as any).RTCPeerConnection || (window as any).webkitRTCPeerConnection;
    if (RTCPeerConnectionOrig) {
      (window as any).RTCPeerConnection = new Proxy(RTCPeerConnectionOrig, {
        construct(target: any, args: any[]) {
          const pc = new target(...args);
          const origCreateDataChannel = pc.createDataChannel;
          pc.createDataChannel = function (...args: any[]) {
            const channel = origCreateDataChannel.apply(this, args);
            const origSend = channel.send;
            channel.send = function (data: any) {
              return;
            };
            return channel;
          };
          const origCreateOffer = pc.createOffer;
          pc.createOffer = function (...args: any[]) {
            const offer = origCreateOffer.apply(this, args);
            return offer;
          };
          const origSetLocalDescription = pc.setLocalDescription;
          pc.setLocalDescription = function (description: any) {
            if (description.sdp) {
              description.sdp = description.sdp.replace(/c=IN IP4 [0-9.]+/g, 'c=IN IP4 0.0.0.0');
              description.sdp = description.sdp.replace(/a=candidate:[0-9]+ [0-9]+ udp [0-9]+ [0-9.]+ [0-9]+ typ host/g, 'a=candidate:0 1 udp 0 0.0.0.0 0 typ host');
            }
            return origSetLocalDescription.call(this, description);
          };
          return pc;
        },
      });
    }

    // Battery API spoofing (remove for consistency - most desktops don't have this)
    Object.defineProperty(navigator, 'getBattery', {
      value: undefined,
    });

    // Media devices spoofing with consistent IDs
    const origEnumerateDevices = (navigator as any).mediaDevices?.enumerateDevices;
    if (origEnumerateDevices) {
      (navigator as any).mediaDevices.enumerateDevices = async () => {
        const devices = await origEnumerateDevices();
        // Use seeded random for consistent device IDs
        return devices.map((d: any) => ({
          ...d,
          deviceId: d.deviceId + '-' + seededRandom().toString(36).substr(2, 9),
        }));
      };
    }

    // Connection type spoofing (from profile if available, else random)
    const connection = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
    if (connection) {
      const connType = FP ? FP.connectionType : ['wifi', '4g', 'ethernet'][randomInt(0, 2)];
      Object.defineProperty(connection, 'effectiveType', { get: () => connType });
      Object.defineProperty(connection, 'rtt', { get: () => FP ? FP.connectionRtt : randomInt(50, 200) });
      Object.defineProperty(connection, 'downlink', { get: () => FP ? FP.connectionDownlink : randomFloat(5, 50) });
    }

    // Font fingerprint spoofing (return empty to avoid detection)
    const origMeasureText = (window as any).document?.fonts?.ready?.then;
    if ((window as any).document?.fonts) {
      Object.defineProperty((window as any).document.fonts, 'ready', {
        get: () => Promise.resolve(),
      });
    }

    // Navigator properties consistency (appVersion tracks the profile UA)
    Object.defineProperty(navigator, 'vendor', { get: () => 'Google Inc.' });
    Object.defineProperty(navigator, 'product', { get: () => 'Gecko' });
    Object.defineProperty(navigator, 'appCodeName', { get: () => 'Mozilla' });
    Object.defineProperty(navigator, 'appName', { get: () => 'Netscape' });
    Object.defineProperty(navigator, 'appVersion', { get: () => ua.replace(/^Mozilla\//, '') });

    // Remove headless-specific properties (plugin list from profile if available)
    const pluginList = FP ? FP.plugins : [
      { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
      { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: 'Portable Document Format' },
      { name: 'Native Client', filename: 'internal-nacl-plugin', description: 'Native Client Application' },
    ];
    Object.defineProperty(navigator, 'plugins', {
      get: () => ({
        length: pluginList.length,
        item: (i: number) => pluginList[i] || null,
        ...(Object.fromEntries(pluginList.map((p) => [p.name, p]))),
        namedItem: (name: string) => pluginList.find(p => p.name === name) || null,
      }),
    });

    // Permissions API spoofing
    const origQuery = (navigator as any).permissions?.query;
    if (origQuery) {
      (navigator as any).permissions.query = (name: string) => Promise.resolve({ state: 'prompt' });
    }

    // Prevent detection of headless via missing chrome object
    (window as any).chrome = {
      runtime: { connect: () => {}, sendMessage: () => {} },
      loadTimes: () => ({}),
      csi: () => ({}),
      app: { isInstalled: false },
    };

    // Enhanced __name fix for Python/WASM errors
    (globalThis as any).__name = '__main__';
    Object.defineProperty(globalThis, '__name__', {
      value: '__main__',
      writable: false,
      configurable: false,
    });
  }, fp);
}

/**
 * Get timezone and geolocation for a given country code.
 * Returns consistent values to match proxy location.
 * For Web Unlocker (global), defaults to Australia.
 */
function getLocaleForCountry(country: string): string {
  const geoMap: Record<string, string> = {
    'global': 'en-AU',
    'au': 'en-AU',
    'us': 'en-US',
    'de': 'de-DE',
    'gb': 'en-GB',
    'jp': 'ja-JP',
  };
  return geoMap[country] || 'en-AU';
}

function getGeoForCountry(country: string): { timezone: string; locale: string; geo: { latitude: number; longitude: number } } {
  const geoMap: Record<string, { timezone: string; locale: string; geo: { latitude: number; longitude: number } }> = {
    'global': { timezone: 'Australia/Sydney', locale: 'en-AU', geo: { latitude: -33.8688, longitude: 151.2093 } },
    'au': { timezone: 'Australia/Sydney', locale: 'en-AU', geo: { latitude: -33.8688, longitude: 151.2093 } },
    'us': { timezone: 'America/New_York', locale: 'en-US', geo: { latitude: 40.7128, longitude: -74.0060 } },
    'de': { timezone: 'Europe/Berlin', locale: 'de-DE', geo: { latitude: 52.5200, longitude: 13.4050 } },
    'gb': { timezone: 'Europe/London', locale: 'en-GB', geo: { latitude: 51.5074, longitude: -0.1278 } },
    'jp': { timezone: 'Asia/Tokyo', locale: 'ja-JP', geo: { latitude: 35.6762, longitude: 139.6503 } },
  };
  return geoMap[country] || geoMap['au']; // Default to Australia
}

/**
 * Create a new stealth context with anti-detection patches.
 * Timezone and geolocation match the proxy zone if enabled.
 */
export async function createStealthContext(browser: Browser, opts: LaunchOptions = {}): Promise<BrowserContext> {
  const { viewport, mobile, proxyCountry } = opts;

  // Get fingerprint profile from rotation manager
  const rotation = getFingerprintRotation();
  let fp: FingerprintProfile;

  if (mobile) {
    // Mobile profile
    fp = rotation.generateMobile(Date.now() + Math.floor(Math.random() * 999999));
  } else if (opts.fingerprint) {
    // Use explicitly provided profile
    fp = opts.fingerprint;
  } else {
    // Align fingerprint geo bundle with the chosen proxy exit country (when known)
    // without mutating proxy rotation indexes.
    const geoBundle = proxyCountry ? getGeoForCountry(proxyCountry) : undefined;
    fp = rotation.next(geoBundle);
  }

  // UA and viewport come from the profile (allow explicit viewport override)
  const ua = fp.userAgent;
  const vp = viewport || { width: fp.screenWidth, height: fp.screenHeight };

  const contextOpts: any = {
    viewport: vp,
    userAgent: ua,
    locale: fp.locale,
    timezoneId: fp.timezone,
    geolocation: fp.geo,
    permissions: ['geolocation'],
    extraHTTPHeaders: STEALTH_HEADERS,
    bypassCSP: true,
    javaScriptEnabled: true,
    ignoreHTTPSErrors: true,
    colorScheme: 'light' as const,
    reducedMotion: 'no-preference' as const,
  };

  const context = await browser.newContext(contextOpts);
  await applyAntiDetectPatches(context, fp);
  return context;
}

/**
 * Launch a stealth browser + context with Cloudflare-ready headers.
 * Returns `proxyId` (null if direct) so callers can report runtime navigation
 * success/failure back via markZoneSuccess/markZoneFailure.
 */
export async function launchStealthBrowser(
  opts: LaunchOptions = {}
): Promise<{ browser: Browser; context: BrowserContext; proxyId: string | null }> {
  const { headless = true, proxy = true } = opts;

  // Auto-sync from data/proxy_enabled.json when a worker subprocess has not
  // explicitly called setProxyEnabled() (skipped under Vitest).
  if (!proxyEnabledExplicitlySet && !process.env.VITEST) {
    syncProxyEnabledFromDisk();
  }

  const baseLaunchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-features=IsolateOrigins,site-per-process',
    '--disable-dev-shm-usage',
    '--disable-infobars',
    '--window-size=1920,1080',
    '--start-maximized',
  ];

  if (proxyEnabled && proxy !== false) {
    ensureIPRoyalLoadedFromEnv();
    const proxiedLaunchArgs = [
      ...baseLaunchArgs,
      // Prevent UDP/STUN WebRTC IP leaks outside the HTTP proxy tunnel.
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ];

    // Lazily pull candidates so we only advance rotation indexes for endpoints
    // we actually attempt (never skipping even-numbered exits on success).
    let lastError = '';
    let attempted = 0;

    const tryCandidate = async (candidate: {
      id: string;
      label: string;
      country: string;
      config: { server: string; username: string; password: string };
    }): Promise<{ browser: Browser; context: BrowserContext; proxyId: string } | null> => {
      attempted++;
      console.log(`[PROXY] Using endpoint: ${candidate.label} (${candidate.id})`);
      let browser: Browser | null = null;
      try {
        browser = await chromium.launch({
          headless,
          args: proxiedLaunchArgs,
          proxy: candidate.config,
        });
        const context = await createStealthContext(browser, {
          ...opts,
          proxyCountry: opts.proxyCountry ?? candidate.country,
        });
        // Note: do NOT call markZoneSuccess here — chromium.launch() does not
        // test network reachability. Callers report actual navigation results.
        return { browser, context, proxyId: candidate.id };
      } catch (e: any) {
        if (browser) await browser.close().catch(() => {});
        lastError = e?.message || String(e);
        console.error(`[PROXY] Endpoint ${candidate.label} failed: ${lastError}`);
        markZoneFailure(candidate.id);
        return null;
      }
    };

    // 1. Try up to 2 IPRoyal sticky exits lazily (2nd only pulled if 1st fails)
    if (hasIPRoyalPool()) {
      const seenRoyal = new Set<string>();
      const maxRoyalTries = Math.min(2, IPROYAL_POOL_SIZE());
      for (let i = 0; i < maxRoyalTries; i++) {
        const endpoint = getNextHealthyIPRoyalEndpoint();
        if (!endpoint || seenRoyal.has(endpoint.id)) break;
        seenRoyal.add(endpoint.id);
        const res = await tryCandidate({
          id: endpoint.id,
          label: endpoint.label,
          country: endpoint.country,
          config: buildIPRoyalConfig(endpoint),
        });
        if (res) return res;
      }
    }

    // 2. Fallback to Bright Data Web Unlocker only if configured
    const bd = getBrightDataCredentials();
    if (bd.user && bd.pass) {
      const zone = getNextHealthyZone();
      if (zone) {
        const zoneConfig = getProxyConfigForZone(zone.id);
        if (zoneConfig) {
          const res = await tryCandidate({
            id: zone.id,
            label: zone.label,
            country: zone.country,
            config: zoneConfig,
          });
          if (res) return res;
        }
      }
    }

    if (attempted > 0) {
      // All attempted proxy candidates failed — fall through to direct connection
      console.log(`[PROXY] All proxy endpoints failed (${lastError}), falling back to direct connection`);
    }
  }

  const browser = await chromium.launch({ headless, args: baseLaunchArgs });
  try {
    const context = await createStealthContext(browser, opts);
    return { browser, context, proxyId: null };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}
