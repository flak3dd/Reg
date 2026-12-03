/**
 * AutoDork content prober — the "search every result URL for exploits" half of
 * the scan engine.
 *
 * The SERP layer (`web_search.ts`) only gives us titles and snippets, so a
 * leaked `.env` whose snippet says nothing interesting would score zero. This
 * module fetches each candidate URL and reads the body, which is where the
 * evidence actually lives:
 *
 *   - user-supplied keywords ("password", "invoice", "AKIA") are matched with
 *     word-boundary-aware patterns so "key" does not match "keyboard",
 *   - short excerpts around each hit are captured for the report,
 *   - binary payloads (images/PDF/zip) are skipped rather than decoded.
 *
 * `probeUrl` never throws — a dead URL is a probe with `error` set, exactly
 * like `webSearch` returning `null`. `probeMany` fans out with a concurrency
 * cap and takes an injectable prober, so orchestration is unit-testable
 * without network access.
 */

import 'dotenv/config';

export type FetchLike = typeof fetch;
export type Prober = (url: string, opts: ProbeOptions) => Promise<PageProbe>;

export interface PageProbe {
  url: string;
  /** True when the request completed and the body was read. */
  ok: boolean;
  status: number | null;
  /** Bytes read from the wire (capped by `maxBytes`). */
  bytes: number;
  contentType: string | null;
  /** True when the body was longer than `maxBytes`. */
  truncated: boolean;
  /** Decoded body, capped to `maxTextChars`. Empty for binary payloads. */
  text: string;
  /** User keywords found in the body, in the user's own casing. */
  keywords: string[];
  /** Cleaned excerpts around each keyword match. */
  evidence: string[];
  error?: string;
  elapsedMs: number;
}

export interface ProbeOptions {
  /** Per-URL timeout (ms). */
  timeoutMs?: number;
  /** Stop reading after this many bytes. */
  maxBytes?: number;
  /** Keep at most this many characters of body text in the probe. */
  maxTextChars?: number;
  /** Keywords to look for in the body. */
  keywords?: string[];
  /** Injectable fetch (`typeof fetch`) — tests pass a fake. */
  fetchImpl?: FetchLike;
  /** Abort the whole probe fan-out. */
  signal?: AbortSignal;
}

export const PROBE_DEFAULTS = Object.freeze({
  timeoutMs: 8000,
  maxBytes: 200_000,
  maxTextChars: 32_000,
  concurrency: 4,
  limit: 10,
  maxKeywords: 12,
  maxKeywordLength: 60,
  maxEvidence: 6,
  evidenceRadius: 60,
  maxEvidenceLength: 150,
});

/** Default number of result URLs fetched per template by the content probe. */
export const MAX_PROBES_PER_DORK = 5;

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const ACCEPT_HEADER =
  'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,text/plain;q=0.8,*/*;q=0.5';

/** Content types that are pure noise once decoded as text. */
const BINARY_CONTENT_TYPE =
  /^(image\/|audio\/|video\/|font\/|application\/(zip|pdf|gzip|x-tar|x-7z-compressed|x-rar-compressed|octet-stream|vnd\.|msword))/i;

/** Extensions worth reading even when the server mislabels them as binary. */
const TEXTUAL_EXTENSION =
  /\.(env|txt|log|sql|json|xml|conf|config|cfg|ini|yml|yaml|bak|old|dist|properties|md|csv|htm|html|php|asp|aspx|jsp|js|ts)$/i;

// ─── Keywords ──────────────────────────────────────────────────────────────

/**
 * Coerce whatever the client posted into a clean keyword list.
 *
 * Accepts an array or a raw string (commas / semicolons / newlines / pipes are
 * all separators, which is what people type). De-duplicates case-insensitively
 * and caps the list so a paste-bomb cannot stall a scan.
 */
export function extractKeywords(input: unknown, max = PROBE_DEFAULTS.maxKeywords): string[] {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (value === null || value === undefined) return;
    parts.push(String(value));
  };

  if (Array.isArray(input)) {
    for (const item of input) push(item);
  } else if (input && typeof input === 'object') {
    push((input as any).keywords ?? (input as any).keyword ?? '');
  } else {
    push(input);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const raw of part.split(/[,;|\n\r]+/)) {
      const clean = raw
        .replace(/^[\s"'`]+|[\s"'`]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PROBE_DEFAULTS.maxKeywordLength);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= Math.max(1, max)) return out;
    }
  }
  return out;
}

/** Escape a literal string for safe use inside a RegExp. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Word-boundary-aware, case-insensitive pattern for one keyword.
 * `db_password` must not match inside `db_password_hash`, while a keyword that
 * ends in punctuation (`AKIA`, `.env`) keeps its literal meaning.
 */
export function keywordPattern(keyword: string, flags = 'i'): RegExp {
  const clean = String(keyword ?? '').trim();
  const escaped = escapeRegExp(clean);
  const head = /^[A-Za-z0-9_]/.test(clean) ? '(?:^|[^A-Za-z0-9_])' : '';
  const tail = /[A-Za-z0-9_]$/.test(clean) ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${head}${escaped}${tail}`, flags);
}

function excerptAround(text: string, index: number, length: number, radius: number): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  const slice = text
    .slice(start, end)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PROBE_DEFAULTS.maxEvidenceLength);
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`;
}

/**
 * Which keywords appear in a body, plus an excerpt around each match.
 * Pure — higher layers reuse it for snippets and page HTML alike.
 */
export function scanTextForKeywords(
  text: string,
  keywords: string[] = []
): { keywords: string[]; evidence: string[] } {
  const haystack = String(text || '');
  if (!haystack || !keywords.length) return { keywords: [], evidence: [] };

  const found: string[] = [];
  const evidence: string[] = [];

  for (const keyword of keywords) {
    if (!String(keyword || '').trim()) continue;
    const probe = keywordPattern(keyword, 'gi');
    let hits = 0;
    for (const match of haystack.matchAll(probe)) {
      if (hits === 0 && !found.includes(keyword)) found.push(keyword);
      if (evidence.length < PROBE_DEFAULTS.maxEvidence) {
        const at = match.index ?? 0;
        // The `head` group may swallow the preceding character; anchor the
        // excerpt on the keyword itself when it is inside the match.
        const offset = match[0].toLowerCase().indexOf(keyword.toLowerCase());
        const index = at + (offset > 0 ? offset : 0);
        const excerpt = excerptAround(haystack, index, keyword.length, PROBE_DEFAULTS.evidenceRadius);
        if (excerpt && !evidence.includes(excerpt)) evidence.push(excerpt);
      }
      hits += 1;
      if (hits >= 2 || evidence.length >= PROBE_DEFAULTS.maxEvidence) break;
    }
  }

  return { keywords: found, evidence };
}

// ─── Exploit signals ──────────────────────────────────────────────────────

export interface SignalRule {
  id: string;
  label: string;
  weight: number;
  pattern: RegExp;
}

/** What a real leak looks like in a title/snippet/url/body. */
const SIGNAL_RULES: SignalRule[] = [
  { id: 'private_key', label: 'private key block', weight: 9, pattern: /begin (rsa |ec |openssh |pgp )?private key/i },
  { id: 'aws_key', label: 'AWS access key id', weight: 9, pattern: /\bAKIA[0-9A-Z]{12,}\b/ },
  { id: 'google_key', label: 'Google API key', weight: 7, pattern: /AIza[0-9A-Za-z_-]{20,}/ },
  { id: 'db_secret', label: 'database credential', weight: 8, pattern: /(db_pass(word)?|db_host|database_password|mysql_pwd|connectionstrings)/i },
  { id: 'env_file', label: '.env style key=value', weight: 6, pattern: /[A-Z0-9_]{3,}=[^\s]+/ },
  { id: 'generic_secret', label: 'secret/password token', weight: 4, pattern: /(password|passwd|secret|api[_-]?key|access[_-]?token)/i },
  { id: 'dir_index', label: 'directory index listing', weight: 5, pattern: /index of\b/i },
  { id: 'sql_dump', label: 'SQL dump markers', weight: 6, pattern: /(mysqldump|insert into|create table)/i },
  { id: 'php_error', label: 'PHP stack trace', weight: 4, pattern: /(fatal error|warning: mysqli|stack trace|call to undefined function)/i },
  { id: 'phpinfo', label: 'phpinfo() output', weight: 4, pattern: /(php version|configuration file \(php\.ini\))/i },
  { id: 'docker', label: 'docker manifest', weight: 4, pattern: /(docker-compose|gitlab-runner)/i },
  { id: 'firebase', label: 'firebase database', weight: 5, pattern: /(firebaseio\.com|firebasedatabase)/i },
  { id: 'swagger', label: 'API docs exposed', weight: 3, pattern: /(swagger|openapi)/i },
  { id: 'confidential_doc', label: 'confidential marking', weight: 3, pattern: /(strictly confidential|internal use only|confidential)/i },
];

/** Signals matched in the given text, strongest first. */
export function detectSignals(text: string): SignalRule[] {
  const haystack = String(text || '').replace(/\s+/g, ' ');
  return SIGNAL_RULES.filter((rule) => rule.pattern.test(haystack)).sort((a, b) => b.weight - a.weight);
}

/** Promise-based delay used to pace the scan fan-out. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── URL fetching ─────────────────────────────────────────────────────────

function isBinary(contentType: string | null, pathname = ''): boolean {
  if (!contentType) return false;
  if (TEXTUAL_EXTENSION.test(pathname)) return false;
  return BINARY_CONTENT_TYPE.test(contentType.trim());
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

async function readCapped(
  res: any,
  maxBytes: number
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const reader = res?.body?.getReader?.();
  if (reader) {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length) {
        chunks.push(value as Uint8Array);
        bytes += value.length;
      }
      if (bytes >= maxBytes) {
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // A cancelled stream is exactly what we asked for.
        }
        break;
      }
    }
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(concatChunks(chunks, bytes)),
      bytes,
      truncated,
    };
  }

  // Fake responses in tests (and minimal polyfills) only expose `.text()`.
  const text = typeof res?.text === 'function' ? String(await res.text()) : '';
  const truncated = text.length > maxBytes;
  return { text: truncated ? text.slice(0, maxBytes) : text, bytes: text.length, truncated };
}

function headerOf(res: any, name: string): string | null {
  try {
    const value = res?.headers?.get?.(name);
    return value ? String(value) : null;
  } catch {
    return null;
  }
}

/**
 * Fetch one URL and describe what is in the body.
 * Never throws; on failure `ok` is false and `error` explains why.
 */
export async function probeUrl(url: string, opts: ProbeOptions = {}): Promise<PageProbe> {
  const startedAt = Date.now();
  const timeoutMs = Math.max(1000, Math.floor(opts.timeoutMs ?? PROBE_DEFAULTS.timeoutMs));
  const maxBytes = Math.max(1024, Math.floor(opts.maxBytes ?? PROBE_DEFAULTS.maxBytes));
  const maxTextChars = Math.max(512, Math.floor(opts.maxTextChars ?? PROBE_DEFAULTS.maxTextChars));
  const keywords = opts.keywords || [];
  const target = String(url ?? '').trim();

  const base: PageProbe = {
    url: target,
    ok: false,
    status: null,
    bytes: 0,
    contentType: null,
    truncated: false,
    text: '',
    keywords: [],
    evidence: [],
    elapsedMs: 0,
  };

  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return { ...base, error: 'invalid URL', elapsedMs: Date.now() - startedAt };
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { ...base, error: `unsupported scheme ${parsed.protocol}`, elapsedMs: Date.now() - startedAt };
  }
  if (opts.signal?.aborted) {
    return { ...base, error: 'aborted', elapsedMs: Date.now() - startedAt };
  }

  const fetchImpl: FetchLike = opts.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener?.('abort', onAbort);

  try {
    const res = await fetchImpl(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: ACCEPT_HEADER,
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    const contentType = headerOf(res, 'content-type');
    const status = typeof (res as any)?.status === 'number' ? (res as any).status : null;

    if (isBinary(contentType, parsed.pathname)) {
      return {
        ...base,
        ok: true,
        status,
        contentType,
        error: 'binary body skipped',
        elapsedMs: Date.now() - startedAt,
      };
    }

    const body = await readCapped(res, maxBytes);
    const scanned = scanTextForKeywords(body.text, keywords);

    return {
      url: target,
      ok: true,
      status,
      bytes: body.bytes,
      contentType,
      truncated: body.truncated,
      text: body.text.slice(0, maxTextChars),
      keywords: scanned.keywords,
      evidence: scanned.evidence,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error: any) {
    const message = error?.name === 'AbortError' ? 'timeout/aborted' : error?.message || String(error);
    return { ...base, error: message, elapsedMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener?.('abort', onAbort);
  }
}



export interface ProbeManyOptions extends ProbeOptions {
  /** Max URLs probed at once (default 4). */
  concurrency?: number;
  /** Hard cap on the number of URLs probed. */
  limit?: number;
  /** Injectable prober — defaults to `probeUrl`. */
  prober?: Prober;
}

function uniqueUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls || []) {
    const value = String(url ?? '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * Probe a batch of URLs with a concurrency cap, de-duplicated and bounded.
 * Results keep input order so reports are stable between runs.
 */
export async function probeMany(urls: string[], opts: ProbeManyOptions = {}): Promise<PageProbe[]> {
  const prober: Prober = opts.prober || probeUrl;
  const limit = Math.max(1, Math.min(20, Math.floor(opts.limit ?? PROBE_DEFAULTS.limit)));
  const concurrency = Math.max(1, Math.min(8, Math.floor(opts.concurrency ?? PROBE_DEFAULTS.concurrency)));
  const list = uniqueUrls(urls).slice(0, limit);
  const results: PageProbe[] = new Array(list.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (opts.signal?.aborted) return;
      const index = cursor++;
      if (index >= list.length) return;
      results[index] = await prober(list[index], opts);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
  return results.filter(Boolean);
}
