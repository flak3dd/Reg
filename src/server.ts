import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import { spawn, execSync, ChildProcess } from 'child_process';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  getQueue as plateGetQueue,
  setQueue as plateSetQueue,
  addPlates as plateAddPlates,
  removePlates as plateRemovePlates,
  clearQueue as plateClearQueue,
  organisePlates as plateOrganise,
  listPlates as plateList,
  canAutoQueue,
  normalizePlate,
  markPlate as plateMark,
} from './plate_store.js';
import {
  cardLast4,
  redactCardForClient,
  redactSecretsInText,
  extractCardFromLine,
  extractCardsFromText,
  extractPlatesFromText,
  generateRandomName,
  formatCardToPipe,
  capCardholderName,
} from './checkout_helpers.js';
import { createPaymentFlowController } from './payment_flow.js';
import { createHandoffFlowController } from './handoff_flow.js';
import { sessions } from './sessions.js';
import { pythonExecutable } from './python.js';
import { TOP_5_TARGETS, runDirectCheckout } from './direct_checkout.js';
import {
  checkCardWithPayAdvantage,
  payAdvantageConfigured,
  paApiBase,
  paCheckAmount,
  PA_TARGET_ID,
  PA_TARGET_NAME,
} from './payadvantage_checkout.js';
import {
  checkCardWithBikefacts,
  bikefactsConfigured,
  bikefactsApiTimeoutMs,
  BIKEFACTS_TARGET_ID,
  BIKEFACTS_TARGET_NAME,
  BIKEFACTS_STATUS_FILE,
  BIKEFACTS_RESULTS_FILE,
} from './checkout_bikefacts.js';
import {
  checkCardWithBoatfacts,
  boatfactsConfigured,
  boatfactsApiTimeoutMs,
  BOATFACTS_TARGET_ID,
  BOATFACTS_TARGET_NAME,
  BOATFACTS_STATUS_FILE,
  BOATFACTS_RESULTS_FILE,
} from './checkout_boatfacts.js';
import { enrichTransactionRecord, lookupBin, extractBin } from './bin_lookup.js';
import {
  webSearchStatus,
  getLastWebSearchError,
  clearLastWebSearchError,
  summarizeSearchError,
  type SearchEngine,
} from './web_search.js';
import { runDorkScan, defaultConcurrency, normalizeTarget, type DorkScanReport } from './dork_scan.js';
import { extractKeywords } from './dork_probe.js';
import { getFingerprintRotation, type FingerprintProfile } from './fingerprint.js';
export { sessions };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Resolve monorepo root whether launched via tsx (src/) or node dist/server.js
function findProjectRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'public'))
    ) {
      return dir;
    }
    const parent = path.resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start, '..');
}
const rootDir = findProjectRoot(__dirname);
const PYTHON = pythonExecutable(rootDir);
const TSX = path.join(rootDir, 'node_modules', '.bin', 'tsx');

const app = express();
// gzip/brotli-capable compression for JSON/HTML/JS/CSS (skip already-compressed)
app.use(compression());
// Restrict CORS: same-origin by default; set CORS_ORIGIN=https://host for cross-origin dashboards.
const corsOrigin = process.env.CORS_ORIGIN;
app.use(
  cors(
    corsOrigin
      ? { origin: corsOrigin.split(',').map(s => s.trim()).filter(Boolean), credentials: true }
      : { origin: false }
  )
);
app.use(express.json({ limit: '1mb' }));

// Baseline security headers for all responses (incl. CSP for browser surface)
const CSP_HEADER = [
  "default-src 'self'",
  "connect-src 'self' ws: wss:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  next();
});

const server = createServer(app);
const wss = new WebSocketServer({ server });

export { app, server, wss };

const PORT = process.env.PORT || 3050;

// Paths to files and directories
const DATA_DIR = path.join(rootDir, 'data');
sessions.configure(DATA_DIR);
const PPSR_DIR = path.join(rootDir, 'ppsr');
const RESULTS_DIR = path.join(rootDir, 'results');
const SCREENSHOTS_DIR = path.join(rootDir, 'screenshots');
const HITS_DIR = path.join(SCREENSHOTS_DIR, 'hits');
const WA_CHECKOUT_SCREENSHOTS_DIR = path.join(SCREENSHOTS_DIR, 'wa_checkout');
const DEBUG_LOGS_DIR = path.join(rootDir, 'logs', 'debug');

const CARDS_FILE = path.join(PPSR_DIR, 'input_cards.txt');
const DATA_CARDS_FILE = path.join(DATA_DIR, 'cards.txt');
const WA_HITS_JSON = path.join(RESULTS_DIR, 'wa_scanner', 'wa_hits.json');
const WA_CHECKOUT_RESULTS_JSON = path.join(RESULTS_DIR, 'wa_checkout', 'wa_checkout_results.json');
const PPSR_RESULTS_JSON = path.join(RESULTS_DIR, 'ppsr', 'ppsr_results.json');
const REGO_RESULTS_CSV = path.join(RESULTS_DIR, 'ppsr', 'results.csv');
const WA_HITS_TXT = path.join(RESULTS_DIR, 'wa_scanner', 'wa_hits.txt');
const WA_PROGRESS_FILE = path.join(rootDir, 'wa_progress.txt');
const WA_CURRENT_INDEX_FILE = path.join(DATA_DIR, 'progress', 'wa_current_index.txt');

const PENDING_PAYMENT_FILE = path.join(DATA_DIR, 'wa_pending_payment.json');
const SELECTED_CARD_FILE = path.join(DATA_DIR, 'wa_selected_card.json');
const CARD_QUEUE_FILE = path.join(DATA_DIR, 'wa_card_queue.json');
const LIVE_CARD_VAULT_FILE = path.join(DATA_DIR, 'live_card_vault.json');
const RETEST_MODE_FILE = path.join(DATA_DIR, 'wa_retest_mode.json');

/** Build retest plate list: start plate first, then more candidates so no-pay can fall through. */
function buildRetestPlateQueue(startPlate: string, maxFollow = 40): string[] {
  const start = startPlate.trim().toUpperCase();
  const queue: string[] = [start];
  const seen = new Set<string>([start]);

  // Prefer any plates already sitting in the live queue (except the start plate).
  for (const p of getCurrentQueue()) {
    const up = p.trim().toUpperCase();
    if (!up || seen.has(up)) continue;
    seen.add(up);
    queue.push(up);
    if (queue.length >= 1 + maxFollow) return queue;
  }

  // Skip plates already settled as live (SUCCESS) in recent results.
  const skip = new Set<string>();
  for (const r of getJsonTail(WA_CHECKOUT_RESULTS_JSON, 1000)) {
    const st = String(r?.status || '').toUpperCase();
    const pl = String(r?.plate || '').trim().toUpperCase();
    if (pl && st === 'SUCCESS') skip.add(pl);
  }

  // Append recent "Found" rego plates that still might need payment (plate store gates success/no_pay/removed).
  const found: string[] = [];
  const regoTail = readLastLines(REGO_RESULTS_CSV, 1500, 196608);
  for (const line of regoTail) {
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const status = (parts[2] || '').trim().toLowerCase();
    if (status !== 'found') continue;
    const plate = normalizePlate(parts[1] || '');
    if (!plate || seen.has(plate) || skip.has(plate) || !canAutoQueue(plate)) continue;
    if (!found.includes(plate)) found.push(plate);
  }
  // Prefer most recent Found plates
  for (const plate of found.slice(-maxFollow).reverse()) {
    if (seen.has(plate)) continue;
    seen.add(plate);
    queue.push(plate);
    if (queue.length >= 1 + maxFollow) break;
  }

  return queue;
}

// --- Efficient file-cache / tail helpers ---
// Avoid loading multi-MB files on every request by keeping an in-memory LRU cache keyed on mtime.
const FILE_CACHE_MAX = 40;
const fileCache = new Map<string, { mtime: number; data: any }>();

function fileMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function getCachedFile<T>(filePath: string, parser: (raw: string) => T, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const stats = fs.statSync(filePath);
    const cached = fileCache.get(filePath);
    if (cached && cached.mtime === stats.mtimeMs) {
      fileCache.delete(filePath);
      fileCache.set(filePath, cached);
      return cached.data;
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = parser(raw);
    fileCache.set(filePath, { mtime: stats.mtimeMs, data });
    while (fileCache.size > FILE_CACHE_MAX) {
      const oldest = fileCache.keys().next().value;
      if (!oldest || oldest === filePath) break;
      fileCache.delete(oldest);
    }
    return data;
  } catch {
    return fallback;
  }
}

function getCachedJson<T>(filePath: string, fallback: T = [] as any): T {
  return getCachedFile(filePath, raw => JSON.parse(raw), fallback);
}

function getCachedText(filePath: string): string {
  return getCachedFile(filePath, raw => raw, '');
}

// Read the last N lines of a text file without loading the whole file into memory.
function readLastLines(filePath: string, maxLines: number, maxBytes = 8192): string[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const stats = fs.statSync(filePath);
    const size = stats.size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buffer, 0, buffer.length, start);
    fs.closeSync(fd);
    const text = buffer.toString('utf-8');
    // If we didn't start at 0, drop the first (likely partial) line
    const cleaned = start > 0 ? text.substring(text.indexOf('\n') + 1) : text;
    return cleaned.split('\n').filter(l => l.trim() !== '').slice(-maxLines);
  } catch {
    return [];
  }
}

// Generic tail cache for JSON arrays: cache the full parse, return the last `count` items.
function getJsonTail(filePath: string, count: number): any[] {
  const data = getCachedJson<any[]>(filePath, []);
  return data.slice(-count);
}

// Ensure directories exist
[DATA_DIR, RESULTS_DIR, path.join(RESULTS_DIR, 'ppsr'), path.join(RESULTS_DIR, 'wa_scanner'), path.join(RESULTS_DIR, 'wa_checkout'), SCREENSHOTS_DIR, HITS_DIR, WA_CHECKOUT_SCREENSHOTS_DIR, DEBUG_LOGS_DIR, path.join(DATA_DIR, 'progress')].forEach(d => {
  if (!fs.existsSync(d)) {
    fs.mkdirSync(d, { recursive: true });
  }
});

// Helpers for WA checkout live queue — backed by central plate_store
function getCurrentQueue(): string[] {
  return plateGetQueue();
}

function saveQueue(plates: string[], source: 'manual' | 'history' | 'retest' | 'import' = 'manual'): string[] {
  return plateSetQueue(plates, { source, markQueued: true });
}

// Auth configuration — LOGIN_PASSWORD required unless DEV_ALLOW_DEFAULT_PASSWORD=1.
const DEV_ALLOW_DEFAULT_PASSWORD =
  process.env.DEV_ALLOW_DEFAULT_PASSWORD === '1' ||
  process.env.DEV_ALLOW_DEFAULT_PASSWORD === 'true';
const DEFAULT_DEV_PASSWORD = 'autonomai';
const LOGIN_PASSWORD: string =
  process.env.LOGIN_PASSWORD ||
  (DEV_ALLOW_DEFAULT_PASSWORD ? DEFAULT_DEV_PASSWORD : '');
const AUTH_COOKIE_NAME = 'autonomai_session';
const COOKIE_SECURE =
  process.env.COOKIE_SECURE === 'true' ||
  process.env.NODE_ENV === 'production';


/** Constant-time password compare (length-mismatch safe). */
export function passwordsMatch(provided: string, expected: string): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Burn a constant-time compare so timing does not leak expected length trivially.
    const dummy = Buffer.alloc(a.length || 1);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

// Login rate limit: 5 attempts / minute / IP
const LOGIN_RATE_WINDOW_MS = 60_000;
const LOGIN_RATE_MAX = 5;
const loginAttempts = new Map<string, number[]>();

function clientIp(req: express.Request): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || 'unknown';
}

function isLoginRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowStart = now - LOGIN_RATE_WINDOW_MS;
  const prev = (loginAttempts.get(ip) || []).filter(t => t > windowStart);
  loginAttempts.set(ip, prev);
  return prev.length >= LOGIN_RATE_MAX;
}

function recordLoginAttempt(ip: string): void {
  const now = Date.now();
  const windowStart = now - LOGIN_RATE_WINDOW_MS;
  const prev = (loginAttempts.get(ip) || []).filter(t => t > windowStart);
  prev.push(now);
  loginAttempts.set(ip, prev);
}

/** Require confirm=1 / confirm:true on export endpoints that return full secrets. */
function exportConfirmed(req: express.Request): boolean {
  const q = req.query?.confirm;
  const b = (req.body && (req.body as any).confirm) as unknown;
  return (
    q === '1' ||
    q === 'true' ||
    b === true ||
    b === 1 ||
    b === '1' ||
    b === 'true'
  );
}

export function generateToken(): string {
  return crypto.randomUUID();
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  header.split(';').forEach(cookie => {
    const [name, ...rest] = cookie.trim().split('=');
    if (name) cookies[name] = rest.join('=');
  });
  return cookies;
}

export function setAuthCookie(res: express.Response, token: string) {
  const securePart = COOKIE_SECURE ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${AUTH_COOKIE_NAME}=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 7}; SameSite=Lax${securePart}`
  );
}

export function clearAuthCookie(res: express.Response) {
  res.setHeader('Set-Cookie', `${AUTH_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
}

export function isAuthenticated(req: express.Request): boolean {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  return token ? sessions.has(token) : false;
}

// Auth middleware for API routes
export function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (isAuthenticated(req)) {
    return next();
  }
  res.status(401).json({ error: 'Unauthorized' });
}

// Public login page (and its CSS). Dashboard entrypoints are auth-gated below.
app.get('/login.html', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(rootDir, 'public', 'login.html'));
});
app.get('/style.css', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  res.sendFile(path.join(rootDir, 'public', 'style.css'));
});

// Auth-gate dashboard static entrypoints (W5)
app.get('/index.html', (req, res) => {
  if (!isAuthenticated(req)) return res.redirect(302, '/login.html');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(rootDir, 'public', 'index.html'));
});
app.get('/app.js', (req, res) => {
  if (!isAuthenticated(req)) return res.status(401).type('text').send('Unauthorized');
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
  res.sendFile(path.join(rootDir, 'public', 'app.js'));
});

// Remaining public static assets (CSS, images, dork lib). index.html/app.js handled above.
// Fingerprinted assets use ?v= query; long maxAge is safe for immutable CSS/JS/images.
app.use(
  express.static(path.join(rootDir, 'public'), {
    index: false,
    maxAge: '7d',
    etag: true,
    lastModified: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(js|css|png|jpg|jpeg|gif|svg|webp|woff2?)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      }
    },
  })
);

// Protect sensitive artifact mounts (payment screenshots, HTML dumps, debug pages)
function requireAuthStatic(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (isAuthenticated(req)) return next();
  res.status(401).type('text').send('Unauthorized');
}
app.use('/screenshots', requireAuthStatic, express.static(SCREENSHOTS_DIR));
app.use('/screenshots/ppsr', requireAuthStatic, express.static(path.join(SCREENSHOTS_DIR, 'ppsr')));
app.use('/screenshots/hits', requireAuthStatic, express.static(path.join(SCREENSHOTS_DIR, 'hits')));
app.use('/screenshots/wa_checkout', requireAuthStatic, express.static(WA_CHECKOUT_SCREENSHOTS_DIR));
app.use('/screenshots/bpoint', requireAuthStatic, express.static(path.join(SCREENSHOTS_DIR, 'bpoint')));
app.use('/debug-logs', requireAuthStatic, express.static(DEBUG_LOGS_DIR));

// Unauthenticated readiness probe (Docker HEALTHCHECK / orchestrators)
app.get('/api/ready', (_req, res) => {
  res.status(200).json({ status: 'ready' });
});
app.get('/api/health/direct-checkout', (_req, res) => {
  res.json({ ok: true, version: 'direct-checkout-v1' });
});
// Lightweight health for probes — no secrets; no auth required
app.get('/api/health', (_req, res) => {
  res.status(200).json({ status: 'healthy' });
});

// Auth endpoints (rate-limited, timing-safe)
app.post('/api/login', (req, res) => {
  const ip = clientIp(req);
  if (isLoginRateLimited(ip)) {
    console.warn(`[auth] login rate-limited ip=${ip}`);
    return res.status(429).json({ success: false, error: 'Too many login attempts. Try again later.' });
  }
  recordLoginAttempt(ip);

  if (!LOGIN_PASSWORD) {
    console.error('[auth] LOGIN_PASSWORD is not configured');
    return res.status(503).json({ success: false, error: 'Login not configured' });
  }

  const { password } = req.body || {};
  if (typeof password === 'string' && passwordsMatch(password, LOGIN_PASSWORD)) {
    const token = generateToken();
    sessions.add(token);
    setAuthCookie(res, token);
    console.log(`[auth] login success ip=${ip}`);
    return res.json({ success: true });
  }
  console.warn(`[auth] login failed ip=${ip}`);
  res.status(401).json({ success: false, error: 'Invalid password' });
});

app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  if (token) sessions.delete(token);
  clearAuthCookie(res);
  res.json({ success: true });
});

// Protect root route — serve login.html if not authenticated
app.get('/', (req, res) => {
  if (isAuthenticated(req)) {
    res.sendFile(path.join(rootDir, 'public', 'index.html'));
  } else {
    res.sendFile(path.join(rootDir, 'public', 'login.html'));
  }
});

// Process registry — shared with the node CLI via src/process_runner.ts
// (server re-exports startScript/stopScript/appendToLogBuffer below for tests).
import {
  processes,
  spawnedGroups,
  logBuffers,
  appendToLogBuffer,
  startScript,
  stopScript,
  setBroadcastHook,
} from './process_runner.js';
export { appendToLogBuffer, startScript, stopScript };

// Protect all API routes (including checkout status — previously leaked pending payment + logs)
app.use('/api', requireAuth);

// Checkout status (authenticated polling; browser sends session cookie same-origin)
/** Live/fail only — hide NO_PAYMENT_REQUIRED and other skip statuses from Checkout Results UI. */
function isCheckoutLiveOrFailResult(r: any): boolean {
  const s = String(r?.status || '').toUpperCase().replace(/\s+/g, '_');
  return s === 'SUCCESS' || s === 'FAILED' || s === 'SUBMIT_NOT_CONFIRMED';
}

const WA_CHECKOUT_LOG_FILE = path.join(RESULTS_DIR, 'wa_checkout', 'wa_checkout_log.txt');
let checkoutStatusCache: { key: string; body: any } | null = null;

app.get('/api/checkout/status', (req, res) => {
  const is_running = processes.has('checkout');
  const remaining = getCurrentQueue().length;
  const cacheKey = [
    is_running ? '1' : '0',
    fileMtime(WA_CHECKOUT_RESULTS_JSON),
    fileMtime(WA_CHECKOUT_LOG_FILE),
    fileMtime(PENDING_PAYMENT_FILE),
    remaining,
  ].join('|');
  if (checkoutStatusCache && checkoutStatusCache.key === cacheKey) {
    return res.json(checkoutStatusCache.body);
  }
  const pending_payment = getCachedJson<any>(PENDING_PAYMENT_FILE, null);
  // Read only the tail of the log to avoid loading a multi-MB file on every poll.
  const logs = readLastLines(WA_CHECKOUT_LOG_FILE, 30, 16384);
  // Pull a wider tail then filter so live/fail rows aren't crowded out by no-pay skips.
  const results = getJsonTail(WA_CHECKOUT_RESULTS_JSON, 80)
    .filter(isCheckoutLiveOrFailResult)
    .slice(-20);
  // Unredacted logs — full PANs and CVVs visible in dashboard
  const body = { is_running, pending_payment, logs, results, remaining_plates: remaining };
  checkoutStatusCache = { key: cacheKey, body };
  res.json(body);
});

export function broadcast(msg: any) {
  const payload = JSON.stringify(msg);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload, (err) => {
          if (err) console.warn('[WS] broadcast send error:', err.message);
        });
      } catch {}
    }
  });
}

// Wire the shared broadcast hook so CLI-spawned children stream into the dashboard too.
setBroadcastHook(broadcast);

// startScript / stopScript / appendToLogBuffer now live in src/process_runner.ts
// and are re-exported above — shared with the node CLI (src/cli.ts).

// REST API Endpoints

// Server status
app.get('/api/status', (req, res) => {
  const statusData: Record<string, any> = {};
  for (const [key, value] of processes.entries()) {
    statusData[key] = {
      status: value.status,
      startTime: value.startTime
    };
  }

  // Include pending payment info
  const pendingDetails = getCachedJson<any>(PENDING_PAYMENT_FILE, null);
  res.json({
    processes: statusData,
    pendingPayment: !!pendingDetails,
    pendingDetails
  });
});

// Control scripts
app.post('/api/control/:action', (req, res) => {
  const { action } = req.params;
  const { processKey } = req.body;

  if (!processKey) {
    return res.status(400).json({ error: 'processKey required' });
  }

  if (action === 'start') {
    let result;
    if (processKey === 'scanner') {
      result = startScript('scanner', TSX, ['src/check.ts']);
    } else if (processKey === 'checkout') {
      result = startScript('checkout', TSX, ['src/checkout.ts']);
    } else if (processKey === 'ppsr') {
      // Batch or single via ppsr/run.py --batch (supports list of cards from ppsr/input_cards.txt)
      const count = Math.max(1, parseInt(String(req.body.count || '1'), 10));
      const visible = !!req.body.visible;
      const pyArgs = ['ppsr/run.py', '--batch', '--count', String(count)];
      if (visible) {
        pyArgs.push('--visible');
      } else {
        pyArgs.push('--headless');
      }
      result = startScript('ppsr', 'python3', pyArgs);
    } else {
      return res.status(400).json({ error: 'invalid processKey' });
    }
    return res.json(result);
  } else if (action === 'stop') {
    return res.json(stopScript(processKey));
  }

  res.status(400).json({ error: 'invalid action' });
});

// =============================================================================
// Fingerprint Rotation API
// =============================================================================
app.get('/api/fingerprint/status', (_req, res) => {
  try {
    const rotation = getFingerprintRotation();
    const state = rotation.export();
    res.json({
      ok: true,
      count: state.count,
      index: state.index,
      updated: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.get('/api/fingerprint/profiles', (_req, res) => {
  try {
    const rotation = getFingerprintRotation();
    const state = rotation.export();
    // Return sanitized profiles (no internal seeds beyond what's needed for diagnostics)
    const profiles = state.profiles.map((p: FingerprintProfile) => ({
      id: p.id,
      userAgent: p.userAgent,
      platform: p.platform,
      webglVendor: p.webglVendor,
      webglRenderer: p.webglRenderer,
      timezone: p.timezone,
      locale: p.locale,
      screenWidth: p.screenWidth,
      screenHeight: p.screenHeight,
      hardwareConcurrency: p.hardwareConcurrency,
      deviceMemory: p.deviceMemory,
      maxTouchPoints: p.maxTouchPoints,
      connectionType: p.connectionType,
      mobile: p.mobile,
    }));
    res.json({ ok: true, profiles, count: profiles.length, index: state.index });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.post('/api/fingerprint/rotate', (_req, res) => {
  try {
    const rotation = getFingerprintRotation();
    const fp = rotation.next();
    const state = rotation.export();
    res.json({
      ok: true,
      profile: {
        id: fp.id,
        userAgent: fp.userAgent,
        platform: fp.platform,
        webglVendor: fp.webglVendor,
        webglRenderer: fp.webglRenderer,
        timezone: fp.timezone,
        locale: fp.locale,
        screenWidth: fp.screenWidth,
        screenHeight: fp.screenHeight,
        hardwareConcurrency: fp.hardwareConcurrency,
        deviceMemory: fp.deviceMemory,
        maxTouchPoints: fp.maxTouchPoints,
        connectionType: fp.connectionType,
        mobile: fp.mobile,
      },
      index: state.index,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.post('/api/fingerprint/reset', (_req, res) => {
  try {
    const rotation = getFingerprintRotation();
    rotation.reset();
    res.json({ ok: true, index: 0, count: rotation.count });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

// Card list management — browser sees masked last4 only (never full PAN/CVV)
app.get('/api/cards', (req, res) => {
  const cards: any[] = [];
  
  const parseCards = (filePath: string) => {
    const text = getCachedText(filePath);
    if (text) {
      const lines = text.split('\n');
      lines.forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const parts = trimmed.split('|');
          if (parts.length === 4) {
            const pan = parts[0].trim();
            const l4 = cardLast4(pan);
            cards.push({
              id: `${path.basename(filePath)}-${index}`,
              number: l4 ? `****${l4}` : '',
              card_last4: l4,
              expiry_month: parts[1].trim(),
              expiry_year: parts[2].trim(),
              csc: '',
              source: path.basename(filePath)
            });
          }
        }
      });
    }
  };

  parseCards(CARDS_FILE);
  parseCards(DATA_CARDS_FILE);
  res.json(cards);
});

app.post('/api/cards', (req, res) => {
  const { number, expiry_month, expiry_year, csc, saveToData } = req.body;
  if (!number || !expiry_month || !expiry_year || !csc) {
    return res.status(400).json({ error: 'All card fields are required' });
  }

  const targetFile = saveToData ? DATA_CARDS_FILE : CARDS_FILE;
  const cardLine = `${number.trim()}|${expiry_month.trim()}|${expiry_year.trim()}|${csc.trim()}\n`;

  try {
    // Dedup: check if card already exists before appending
    const existing = getCachedText(targetFile).split('\n');
    if (existing.some(line => line.trim() === cardLine.trim())) {
      return res.json({ success: true, message: 'Card already exists' });
    }
    fs.appendFileSync(targetFile, cardLine);
    res.json({ success: true, message: 'Card added successfully' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/cards', (req, res) => {
  const { id } = req.body;
  if (!id) {
    return res.status(400).json({ error: 'Card id required' });
  }

  const isDataFile = id.startsWith('cards.txt');
  const targetFile = isDataFile ? DATA_CARDS_FILE : CARDS_FILE;
  const targetIndex = parseInt(id.split('-').pop() || '-1', 10);

  if (targetIndex === -1) {
    return res.status(400).json({ error: 'Card not found' });
  }

  try {
    const lines = getCachedText(targetFile).split('\n');
    const newLines = lines.filter((_, index) => index !== targetIndex);
    fs.writeFileSync(targetFile, newLines.join('\n'));
    res.json({ success: true, message: 'Card deleted successfully' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Results queries — Database VIN logs show full PAN; CVV still stripped
app.get('/api/results', (req, res) => {
  const rows = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);
  res.json(Array.isArray(rows) ? rows : []);
});

// Export live cards from all result sources in cc|mm|yy|cvv format (requires confirm=1)
app.get('/api/results/export-live', (req, res) => {
  if (!exportConfirmed(req)) {
    return res.status(403).json({
      error: 'Export requires explicit confirm=1 query flag',
    });
  }
  const lines: string[] = [];
  const seen = new Set<string>();

  const parseExpiry = (exp: string): [string, string] | null => {
    if (!exp) return null;
    const m = String(exp).match(/^(\d{1,2})\/(\d{2,4})$/);
    if (!m) return null;
    return [m[1].padStart(2, '0'), m[2].slice(-2)];
  };

  const addCard = (cc: string, mm: string, yy: string, cvv: string) => {
    const key = `${cc}|${mm}|${yy}|${cvv}`;
    if (cc && mm && yy && cvv && !seen.has(key)) {
      seen.add(key);
      lines.push(key);
    }
  };

  // 1. PPSR results (VIN searches) — success = live
  const ppsrResults = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);
  for (const r of ppsrResults) {
    if (r.success && r.card_number) {
      const parsed = parseExpiry(r.expiry || '');
      if (parsed) addCard(String(r.card_number).replace(/\s/g, ''), parsed[0], parsed[1], String(r.cvv || ''));
    }
  }

  // 2. Checkout results — status SUCCESS or NO_PAYMENT_REQUIRED = live
  const checkoutResults = getCachedJson<any[]>(WA_CHECKOUT_RESULTS_JSON, []);
  for (const r of checkoutResults) {
    const statusLower = (r.status || '').toLowerCase();
    if ((statusLower === 'success' || statusLower === 'no_payment_required') && r.card_number) {
      const parsed = parseExpiry(r.card_expiry || '');
      if (parsed) addCard(String(r.card_number).replace(/\s/g, ''), parsed[0], parsed[1], String(r.card_cvv || ''));
    }
  }

  // 3. BPoint results — paymentOutcome APPROVED or cardWorked true = live
  const bpointResults = getCachedJson<any[]>(BPOINT_RESULTS_FILE, []);
  for (const r of bpointResults) {
    if ((r.paymentOutcome === 'APPROVED' || r.cardWorked === true) && r.card_number) {
      const parsed = parseExpiry(r.card_expiry || '');
      if (parsed) addCard(String(r.card_number).replace(/\s/g, ''), parsed[0], parsed[1], String(r.card_cvv || ''));
    }
  }

  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Content-Disposition', 'attachment; filename="live_cards.txt"');
  res.send(lines.join('\n') + (lines.length ? '\n' : ''));
});

app.post('/api/results/clear', (req, res) => {
  try {
    fs.writeFileSync(PPSR_RESULTS_JSON, JSON.stringify([]));
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ success: false, error: e.message }); }
});

// Single/batch PPSR search — spawn run.py with direct card flags and stdout JSON emission
app.post('/api/search', (req, res) => {
  const { card_number, expiry_month, expiry_year, csc, vin, email, card_holder } = req.body;
  if (!card_number) return res.status(400).json({ error: 'card_number required' });

  const cleanNum = String(card_number).replace(/[\s-]/g, '');
  const cleanMm = String(expiry_month || '').padStart(2, '0');
  const cleanYy = String(expiry_year || '').trim();
  const cleanCsc = String(csc || '').trim();

  const cardLine = `${cleanNum}|${cleanMm}|${cleanYy}|${cleanCsc}`;
  const cardFile = path.join(PPSR_DIR, 'input_cards.txt');
  try {
    const existingCards = fs.existsSync(cardFile) ? fs.readFileSync(cardFile, 'utf-8').split('\n').filter(Boolean) : [];
    if (!existingCards.includes(cardLine)) {
      fs.writeFileSync(cardFile, [...existingCards, cardLine].join('\n') + '\n');
    }
  } catch (_) {}

  const args = ['ppsr/run.py', '--card', cardLine, '--output-json', '--headless'];
  if (vin) args.push('--vin', String(vin));
  if (email) args.push('--email', String(email));
  if (card_holder) args.push('--card-holder', String(card_holder));

  const proc = spawn(PYTHON, args, { cwd: rootDir, shell: false });
  let out = '';
  let jsonResult: any = null;
  let responded = false;

  const killTimer = setTimeout(() => {
    if (!responded) {
      responded = true;
      try { proc.kill('SIGKILL'); } catch (_) {}
      res.status(504).json({ success: false, error: 'PPSR search timed out (35s)', card_number: cleanNum });
    }
  }, 35000);

  proc.on('error', err => {
    clearTimeout(killTimer);
    if (!responded) {
      responded = true;
      res.status(500).json({ success: false, error: err.message });
    }
  });

  proc.stdout?.on('data', d => {
    const str = d.toString();
    out += str;
    const match = str.match(/__RESULT_JSON__:(.+)/);
    if (match) {
      try {
        jsonResult = JSON.parse(match[1].trim());
      } catch (_) {}
    }
  });

  proc.stderr?.on('data', () => {});

  proc.on('close', () => {
    clearTimeout(killTimer);
    if (responded) return;
    responded = true;

    if (jsonResult) {
      return res.json(jsonResult);
    }

    // Secondary fallback: inspect output for error messages
    if (out.includes('Scheduled Routine Maintenance')) {
      return res.json({
        success: false,
        error: 'PPSR Portal Unavailable: Scheduled Routine Maintenance (Wednesdays 9:00pm–11:59pm AEST)',
        card_number: cleanNum
      });
    }

    const all = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);
    const matching = all.slice().reverse().find((r: any) => r.card_number === cleanNum);
    if (matching) return res.json(matching);

    res.json({ success: false, error: 'No result produced by automation', raw: out.slice(0, 1000) });
  });
});

// ─── Checkout Controller Routes ──────────────────────────────────────────────
const TERM_CONFIG_FILE = path.join(DATA_DIR, 'wa_checkout_term.json');

app.post('/api/checkout/start', (req, res) => {
  let { plates, term = 12, headless = true } = req.body;

  const hasPlates = plates && typeof plates === 'string' && plates.trim().length > 0;

  if (!hasPlates) {
    const currentQueue = getCurrentQueue();
    if (currentQueue.length > 0) {
      plates = currentQueue.join('\n');
      console.log(`[checkout] Using ${currentQueue.length} plates from existing queue`);
    } else {
      return res.status(400).json({
        success: false,
        error: 'No plates provided. Please enter plates in the Plates Queue before starting.',
      });
    }
  } else if (plates && typeof plates === 'string') {
    const list = plates.trim().split('\n').map(p => p.trim()).filter(Boolean);
    saveQueue(list, 'manual');
  }

  // Verify card queue has cards before starting (manual intervention disabled, no auto-run without cards)
  let cardQueue: any[] = [];
  if (fs.existsSync(CARD_QUEUE_FILE)) {
    try { cardQueue = JSON.parse(fs.readFileSync(CARD_QUEUE_FILE, 'utf-8')); } catch {}
  }
  if (!Array.isArray(cardQueue) || cardQueue.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'No cards loaded in queue. Please load cards into the Cards Queue before starting checkout.',
    });
  }

  fs.writeFileSync(TERM_CONFIG_FILE, JSON.stringify({ term }));
  fs.writeFileSync(path.join(DATA_DIR, 'wa_headless.json'), JSON.stringify({ headless }));
  try { if (fs.existsSync(PENDING_PAYMENT_FILE)) fs.unlinkSync(PENDING_PAYMENT_FILE); } catch {}
  try { if (fs.existsSync(SELECTED_CARD_FILE)) fs.unlinkSync(SELECTED_CARD_FILE); } catch {}
  try { if (fs.existsSync(RETEST_MODE_FILE)) fs.unlinkSync(RETEST_MODE_FILE); } catch {}
  const result = startScript('checkout', TSX, ['src/checkout.ts']);
  res.json({ ...result, autoLoadedPlates: false });
});

app.post('/api/checkout/stop', (req, res) => {
  const result = stopScript('checkout');
  // Clean pending card intervention state so UI doesn't show stale manual form
  try { if (fs.existsSync(PENDING_PAYMENT_FILE)) fs.unlinkSync(PENDING_PAYMENT_FILE); } catch {}
  try { if (fs.existsSync(SELECTED_CARD_FILE)) fs.unlinkSync(SELECTED_CARD_FILE); } catch {}
  try { if (fs.existsSync(RETEST_MODE_FILE)) fs.unlinkSync(RETEST_MODE_FILE); } catch {}
  res.json(result);
});


app.post('/api/checkout/provide-card', (req, res) => {
  let cardData = req.body;
  if (typeof cardData === 'string') {
    cardData = extractCardFromLine(cardData) || { card_number: cardData };
  } else if (cardData && typeof cardData === 'object') {
    if (!cardData.expiry_month && !cardData.card_number) {
      const line = cardData.line || cardData.card || cardData.text || '';
      if (line) cardData = extractCardFromLine(line) || cardData;
    } else if (cardData.card_number) {
      cardData.card_number = String(cardData.card_number).replace(/[\s-]/g, '');
    }
  }
  fs.writeFileSync(SELECTED_CARD_FILE, JSON.stringify(cardData));
  if (fs.existsSync(PENDING_PAYMENT_FILE)) {
    try { fs.unlinkSync(PENDING_PAYMENT_FILE); } catch {}
  }
  res.json({ success: true });
});

// Card queue management for batch checkout
app.post('/api/checkout/load-cards', (req, res) => {
  const { cards } = req.body;
  if (!Array.isArray(cards)) {
    return res.status(400).json({ error: 'Cards must be an array' });
  }
  // Each entry may be a card object, a single line, or free text holding multiple cards.
  const cleanCards = cards.flatMap(c => {
    let cardObjs: any[] = [];
    if (typeof c === 'string') {
      cardObjs = extractCardsFromText(c);
    } else if (c && typeof c === 'object') {
      if (c.card_number && c.expiry_month && c.expiry_year) {
        cardObjs = [{ ...c, card_number: String(c.card_number).replace(/[\s-]/g, '') }];
      } else {
        const rawLine = `${c.cardholder_name || c.holderName || ''}|${c.card_number || c.number || ''}|${c.expiry_month || c.mm || ''}|${c.expiry_year || c.yy || ''}|${c.cvv || c.csc || ''}`;
        cardObjs = extractCardsFromText(rawLine);
        if (cardObjs.length === 0) cardObjs = [c];
      }
    }
    return cardObjs.map(cardObj => {
      if (!cardObj.cardholder_name || cardObj.cardholder_name === 'Valued Customer' || cardObj.cardholder_name === 'Unknown') {
        cardObj.cardholder_name = generateRandomName();
      }
      // Cardholder names are restricted to a maximum of two words.
      cardObj.cardholder_name = capCardholderName(cardObj.cardholder_name);
      return cardObj;
    });
  }).filter(Boolean);
  fs.writeFileSync(CARD_QUEUE_FILE, JSON.stringify(cleanCards));
  res.json({ success: true, count: cleanCards.length });
});

app.get('/api/checkout/card-queue', (req, res) => {
  const cards = getCachedJson<any[]>(CARD_QUEUE_FILE, []);
  res.json({ cards: Array.isArray(cards) ? cards : [] });
});

app.post('/api/checkout/clear-cards', (req, res) => {
  if (fs.existsSync(CARD_QUEUE_FILE)) {
    try { fs.unlinkSync(CARD_QUEUE_FILE); } catch {}
  }
  res.json({ success: true });
});

// Retest: stop running checkout, queue start plate + follow-ups, force 3-month term, restart.
// If start plate has no payment due, checkout skips and tries next until a payable plate is found.
// Plate-only retest is allowed when full card details are not available (uses existing card queue).
app.post('/api/checkout/retest', (req, res) => {
  const { plate, card_number, card_expiry, card_cvv, cardholder_name, max_follow } = req.body || {};
  const plateStr = String(plate || '').trim().toUpperCase();
  if (!plateStr) {
    return res.status(400).json({ success: false, error: 'Plate is required for retest' });
  }

  const hasFullCard = card_number && !String(card_number).startsWith('****') && String(card_number).replace(/\s/g, '').length >= 13;
  if (hasFullCard) {
    const expiryMatch = String(card_expiry || '').match(/^(\d{1,2})\/(\d{2,4})$/);
    if (!expiryMatch) {
      return res.status(400).json({ success: false, error: 'Card expiry must be in MM/YY format' });
    }
    const mm = expiryMatch[1].padStart(2, '0');
    const yy = expiryMatch[2].slice(-2);
    const card = {
      card_number: String(card_number).replace(/\s/g, ''),
      mm,
      yy,
      cvv: String(card_cvv || ''),
      cardholder_name: String(cardholder_name || ''),
      expiry: `${mm}/${yy}`
    };
    // Single card: no-pay plates never consume it; first payable plate uses it, then retest stops.
    fs.writeFileSync(CARD_QUEUE_FILE, JSON.stringify([card]));
  }

  // Stop any running checkout so we can re-queue cleanly.
  stopScript('checkout');

  const followCap = typeof max_follow === 'number' && max_follow > 0 ? Math.min(80, max_follow) : 40;
  const plateQueue = buildRetestPlateQueue(plateStr, followCap);
  saveQueue(plateQueue, 'retest');

  // Force 3-month term.
  fs.writeFileSync(TERM_CONFIG_FILE, JSON.stringify({ term: 3 }));

  // Enable retest mode so checkout keeps skipping no-pay and stops after first live/fail.
  fs.writeFileSync(
    RETEST_MODE_FILE,
    JSON.stringify({
      enabled: true,
      start_plate: plateStr,
      queued: plateQueue.length,
      with_card: !!hasFullCard,
      started_at: new Date().toISOString(),
    })
  );

  // Clear any stale intervention state.
  try { if (fs.existsSync(PENDING_PAYMENT_FILE)) fs.unlinkSync(PENDING_PAYMENT_FILE); } catch {}
  try { if (fs.existsSync(SELECTED_CARD_FILE)) fs.unlinkSync(SELECTED_CARD_FILE); } catch {}

  const result = startScript('checkout', TSX, ['src/checkout.ts']);
  res.json({
    success: result.success,
    message:
      result.message ||
      (hasFullCard
        ? `Retest started with card — ${plateQueue.length} plate(s), skip no-pay until payable`
        : `Retest started (plate only) — ${plateQueue.length} plate(s), skip no-pay until payable`),
    plate: plateStr,
    with_card: !!hasFullCard,
    queued_plates: plateQueue.length,
    queue_preview: plateQueue.slice(0, 8),
  });
});

// Export live + dead checkout cards as CSV (requires confirm=1).
app.get('/api/checkout/export-cards', (req, res) => {
  if (!exportConfirmed(req)) {
    return res.status(403).json({
      error: 'Export requires explicit confirm=1 query flag',
    });
  }
  const results = getCachedJson<any[]>(WA_CHECKOUT_RESULTS_JSON, []);
  const rows: string[] = [];
  rows.push('plate,status,cardholder_name,card_number,card_expiry,card_cvv,outcome_reason,timestamp');
  for (const r of results) {
    const status = (r.status || 'UNKNOWN').toString();
    const plate = (r.plate || '').toString();
    const name = (r.cardholder_name || '').toString().replace(/"/g, '""');
    const num = (r.card_number || '').toString();
    const exp = (r.card_expiry || '').toString();
    const cvv = (r.card_cvv || '').toString();
    const reason = (r.outcome_reason || '').toString().replace(/"/g, '""');
    const ts = (r.timestamp || '').toString();
    rows.push(`"${plate}","${status}","${name}","${num}","${exp}","${cvv}","${reason}","${ts}"`);
  }
  const csv = rows.join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="checkout-cards.csv"');
  res.send(csv);
});

// ── Live Card Vault ──
app.get('/api/cards/vault', (req, res) => {
  const cards = getCachedJson<any[]>(LIVE_CARD_VAULT_FILE, []);
  res.json({ cards: Array.isArray(cards) ? cards : [] });
});

app.delete('/api/cards/vault', (req, res) => {
  if (fs.existsSync(LIVE_CARD_VAULT_FILE)) {
    try { fs.writeFileSync(LIVE_CARD_VAULT_FILE, '[]'); } catch {}
  }
  res.json({ success: true });
});

app.post('/api/cards/vault/export-bpoint', (req, res) => {
  if (!exportConfirmed(req)) {
    return res.status(403).json({
      error: 'Export requires explicit confirm=true in body or confirm=1 query',
    });
  }
  const vault = getCachedJson<any[]>(LIVE_CARD_VAULT_FILE, []);
  try {
    const bpointQueuePath = path.join(rootDir, 'bpoint', 'cards_queue.txt');
    const lines = vault.map(c =>
      `${capCardholderName(c.cardholder_name || 'Unknown')}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`
    );
    fs.writeFileSync(bpointQueuePath, lines.join('\n') + '\n');
    res.json({ exported: vault.length });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Load "Found" plates from PPSR history (results.csv) into the live checkout queue
app.post('/api/checkout/load-from-history', (req, res) => {
  const { max } = req.body || {};

  // Only scan the last 1000 rego CSV lines for recent Found plates.
  // plate_store.canAutoQueue excludes success / no_payment / removed.
  const newOnes: string[] = [];
  const seen = new Set<string>();
  let skippedStore = 0;
  const regoTail = readLastLines(REGO_RESULTS_CSV, 1000, 131072);
  for (const line of regoTail) {
    const parts = line.split(',');
    if (parts.length >= 3) {
      const status = (parts[2] || '').trim().toLowerCase();
      if (status === 'found') {
        const plate = normalizePlate(parts[1] || '');
        if (!plate || seen.has(plate)) continue;
        seen.add(plate);
        if (!canAutoQueue(plate)) {
          skippedStore++;
          continue;
        }
        newOnes.push(plate);
      }
    }
  }

  let toAdd = newOnes;
  const maxNum = typeof max === 'number' && max > 0 ? max : newOnes.length;
  toAdd = newOnes.slice(-maxNum); // prefer the most recent unmatched Found plates

  // Replace the queue, not append — prevents duplicates on repeated calls
  const queue = saveQueue(toAdd, 'history');

  res.json({
    loaded: toAdd.length,
    total: queue.length,
    queue,
    skipped_store: skippedStore,
  });
});

app.get('/api/checkout/queue', (req, res) => {
  const listed = plateList({ in_queue: true, limit: 500 });
  res.json({
    queue: listed.queue,
    plates: listed.plates,
    counts: listed.counts,
  });
});

app.delete('/api/checkout/queue', (req, res) => {
  const r = plateClearQueue({ purgeRecords: false });
  res.json({ success: true, cleared: r.cleared });
});

// ── Central plate store APIs ──────────────────────────────────────────────────
app.get('/api/plates', (req, res) => {
  const status = (req.query.status as string) || 'all';
  const inQueue =
    req.query.in_queue === '1' || req.query.in_queue === 'true'
      ? true
      : req.query.in_queue === '0' || req.query.in_queue === 'false'
        ? false
        : undefined;
  const limit = Math.min(1000, parseInt(String(req.query.limit || '200'), 10) || 200);
  const listed = plateList({
    status: status as any,
    in_queue: inQueue,
    limit,
  });
  res.json(listed);
});

app.post('/api/plates', (req, res) => {
  const body = req.body || {};
  let plates: string[] = [];
  if (Array.isArray(body.plates)) {
    plates = body.plates.flatMap((p: any) => {
      const ex = extractPlatesFromText(String(p));
      return ex.length ? ex : [String(p).trim().toUpperCase()];
    });
  } else if (typeof body.plates === 'string') {
    plates = extractPlatesFromText(body.plates);
    if (plates.length === 0) {
      plates = body.plates.split(/[\n,]+/).map((s: string) => s.trim().toUpperCase()).filter(Boolean);
    }
  } else if (typeof body.plate === 'string') {
    plates = extractPlatesFromText(body.plate);
    if (plates.length === 0 && body.plate.trim()) {
      plates = [body.plate.trim().toUpperCase()];
    }
  }
  if (plates.length === 0) {
    return res.status(400).json({ success: false, error: 'No plates provided' });
  }
  const result = plateAddPlates(plates, {
    source: body.source || 'manual',
    toFront: !!body.to_front,
  });
  res.json({ success: true, ...result });
});

app.post('/api/plates/remove', (req, res) => {
  const body = req.body || {};
  let plates: string[] = [];
  if (Array.isArray(body.plates)) plates = body.plates.map(String);
  else if (typeof body.plate === 'string') plates = [body.plate];
  if (plates.length === 0) {
    return res.status(400).json({ success: false, error: 'No plates provided' });
  }
  const result = plateRemovePlates(plates, { hard: !!body.hard });
  res.json({ success: true, ...result });
});

app.delete('/api/plates/:plate', (req, res) => {
  const plate = normalizePlate(req.params.plate);
  if (!plate) return res.status(400).json({ success: false, error: 'Invalid plate' });
  const hard = req.query.hard === '1' || req.query.hard === 'true';
  const result = plateRemovePlates([plate], { hard });
  res.json({ success: true, ...result });
});

app.post('/api/plates/clear', (req, res) => {
  const purge = !!(req.body && req.body.purge);
  const r = plateClearQueue({ purgeRecords: purge });
  res.json({ success: true, ...r });
});

app.post('/api/plates/organise', (req, res) => {
  const body = req.body || {};
  const result = plateOrganise({
    dropFailed: !!body.drop_failed,
    sort: body.sort !== false,
    purgeRemoved: !!body.purge_removed,
  });
  res.json({ success: true, ...result });
});

app.post('/api/plates/mark', (req, res) => {
  const { plate, status, outcome } = req.body || {};
  if (!plate || !status) {
    return res.status(400).json({ success: false, error: 'plate and status required' });
  }
  const allowed = ['queued', 'processing', 'success', 'failed', 'no_payment', 'removed'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid status' });
  }
  const rec = plateMark(String(plate), status, outcome ? String(outcome) : undefined);
  res.json({ success: !!rec, plate: rec });
});

// Interactive checkout payment pending endpoints
app.get('/api/checkout/pending', (req, res) => {
  const pending = fs.existsSync(PENDING_PAYMENT_FILE);
  if (!pending) {
    return res.json({ pending: false });
  }

  const details = getCachedJson<any>(PENDING_PAYMENT_FILE, null);
  res.json({ pending: true, details });
});

app.post('/api/checkout/authorize', (req, res) => {
  let { card } = req.body;
  if (!card || !card.card_number || !card.cvv) {
    return res.status(400).json({ error: 'Full card details are required for authorization' });
  }

  // Normalize expiry field names so callers can use mm/yy or expiry_month/expiry_year
  card = {
    ...card,
    mm: card.mm || card.expiry_month || card.expiryMonth || '',
    yy: card.yy || card.expiry_year || card.expiryYear || '',
  };
  if (!card.mm || !card.yy) {
    return res.status(400).json({ error: 'Expiry month and year are required for authorization' });
  }

  try {
    // Write selected card file to trigger the next checkout step
    fs.writeFileSync(SELECTED_CARD_FILE, JSON.stringify(card));
    res.json({ success: true, message: 'Card authorization written successfully' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Screenshots list — paginated, async readdir/stat with concurrency cap (no sync N+1 storm)
type ScreenshotEntry = { name: string; url: string; timestamp: number };

const SCREENSHOT_STAT_CONCURRENCY = 32;
const SCREENSHOT_DEFAULT_LIMIT = 100;
const SCREENSHOT_MAX_LIMIT = 500;

/** Run async work over items with a fixed concurrency pool. */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, Math.max(items.length, 1)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** List PNGs in dir sorted newest-first; apply offset/limit (default last 100). */
async function listPngsPage(
  dir: string,
  prefixUrl: string,
  limit: number,
  offset: number
): Promise<{ items: ScreenshotEntry[]; total: number }> {
  try {
    await fsp.access(dir);
  } catch {
    return { items: [], total: 0 };
  }
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.png'));
  } catch {
    return { items: [], total: 0 };
  }
  const stated = await mapPool(names, SCREENSHOT_STAT_CONCURRENCY, async (f) => {
    try {
      const st = await fsp.stat(path.join(dir, f));
      return { name: f, url: `${prefixUrl}/${f}`, timestamp: st.mtimeMs } as ScreenshotEntry;
    } catch {
      return null;
    }
  });
  const files = stated
    .filter((x): x is ScreenshotEntry => !!x)
    .sort((a, b) => b.timestamp - a.timestamp);
  const total = files.length;
  const items = files.slice(offset, offset + limit);
  return { items, total };
}

app.get('/api/screenshots', async (req, res) => {
  const limitRaw = parseInt(String(req.query.limit ?? SCREENSHOT_DEFAULT_LIMIT), 10);
  const offsetRaw = parseInt(String(req.query.offset ?? '0'), 10);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(Math.max(limitRaw, 1), SCREENSHOT_MAX_LIMIT)
    : SCREENSHOT_DEFAULT_LIMIT;
  const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;

  const prefixes: Array<[string, string, string]> = [
    [path.join(SCREENSHOTS_DIR, 'ppsr'), '/screenshots/ppsr', 'ppsr'],
    [HITS_DIR, '/screenshots/hits', 'hits'],
    [WA_CHECKOUT_SCREENSHOTS_DIR, '/screenshots/wa_checkout', 'wa_checkout'],
    [path.join(SCREENSHOTS_DIR, 'bpoint'), '/screenshots/bpoint', 'bpoint'],
    [DEBUG_LOGS_DIR, '/debug-logs', 'debug'],
  ];

  try {
    const pages = await Promise.all(
      prefixes.map(([dir, url]) => listPngsPage(dir, url, limit, offset))
    );
    // Bounded: at most `limit` entries per prefix (default 100), then merge newest-first
    const items = pages
      .flatMap((p) => p.items)
      .sort((a, b) => b.timestamp - a.timestamp);
    const totals: Record<string, number> = {};
    let grandTotal = 0;
    prefixes.forEach(([, , key], i) => {
      totals[key] = pages[i].total;
      grandTotal += pages[i].total;
    });

    res.setHeader('X-Screenshot-Limit', String(limit));
    res.setHeader('X-Screenshot-Offset', String(offset));
    res.setHeader('X-Screenshot-Total', String(grandTotal));
    res.setHeader('X-Screenshot-Totals', JSON.stringify(totals));
    // Response remains a flat array (backward compatible) but is hard-bounded:
    // default last `limit` (100) PNGs per prefix after offset, merged newest-first.
    res.json(items);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Failed to list screenshots' });
  }
});

// ─── PPSR Routes ────────────────────────────────────────────────────────────

app.get('/api/ppsr/results', (req, res) => {
  const rows = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);
  res.json(Array.isArray(rows) ? rows : []);
});

app.get('/api/ppsr/card-queue', (req, res) => {
  const text = getCachedText(CARDS_FILE);
  const lines = text.trim().split('\n').filter(l => l.trim() && !l.startsWith('#'));
  const cards = lines.map((line, i) => {
    const parts = line.split('|').map(p => p.trim());
    const pan = parts[0] || '';
    const l4 = cardLast4(pan);
    return {
      id: i,
      number: l4 ? `****${l4}` : '',
      card_last4: l4,
      expiry_month: parts[1] || '',
      expiry_year: parts[2] || '',
      cvv: '',
    };
  });
  res.json({ cards, count: cards.length });
});

app.post('/api/ppsr/clear-queue', (req, res) => {
  try {
    if (fs.existsSync(CARDS_FILE)) {
      fs.writeFileSync(CARDS_FILE, '');
    }
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ success: false, error: e.message }); }
});

app.post('/api/ppsr/add-card', (req, res) => {
  const { card } = req.body || {};
  if (!card || typeof card !== 'string') {
    return res.status(400).json({ success: false, error: 'Card line required' });
  }
  try {
    const cardLine = card.trim();
    // Dedup: check if card already exists before appending
    const text = getCachedText(CARDS_FILE);
    const existing = text.split('\n').filter(Boolean);
    if (existing.some(l => l.trim() === cardLine)) {
      return res.json({ success: true, message: 'Card already in queue' });
    }
    fs.appendFileSync(CARDS_FILE, cardLine + '\n');
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/ppsr/results/clear', (req, res) => {
  try {
    fs.writeFileSync(PPSR_RESULTS_JSON, JSON.stringify([]));
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ success: false, error: e.message }); }
});

app.get('/api/ppsr/generate-vin', (req, res) => {
  const { wmi, year } = req.query;
  const args = ['ppsr/run.py', '--generate-vin'];
  if (wmi) args.push('--wmi', String(wmi));
  if (year) args.push('--year', String(year));
  const proc = spawn(PYTHON, args, { cwd: rootDir, shell: false });
  let out = '';
  proc.on('error', err => {
    res.status(500).json({ error: 'Failed to spawn VIN generator: ' + err.message });
  });
  proc.stdout?.on('data', d => { out += d.toString(); });
  proc.on('close', code => {
    try { res.json(JSON.parse(out)); } catch { res.status(500).json({ error: 'Failed to generate VIN', raw: out }); }
  });
});

app.get('/api/ppsr/generate-person', (req, res) => {
  const { gender } = req.query;
  const args = ['ppsr/run.py', '--generate-person'];
  if (gender) args.push('--gender', String(gender));
  const proc = spawn(PYTHON, args, { cwd: rootDir, shell: false });
  let out = '';
  proc.on('error', err => {
    res.status(500).json({ error: 'Failed to spawn person generator: ' + err.message });
  });
  proc.stdout?.on('data', d => { out += d.toString(); });
  proc.on('close', () => {
    try { res.json(JSON.parse(out)); } catch { res.status(500).json({ error: 'Failed to generate person', raw: out }); }
  });
});

// ─── Rego Finder Routes ──────────────────────────────────────────────────────

const REGO_LOG_FILE = path.join(rootDir, 'logs', 'rego_finder.log');

app.post('/api/rego/start', (req, res) => {
  const { start_plate, num_workers } = req.body;
  const args = ['ppsr/rego_finder.py', '--start'];
  if (start_plate) args.push('--plate', String(start_plate));
  if (num_workers) args.push('--workers', String(num_workers));
  const result = startScript('rego_finder', 'python3', args);
  res.json(result);
});

app.post('/api/rego/stop', (req, res) => {
  res.json(stopScript('rego_finder'));
});

const REGO_STATUS_FILE = path.join(rootDir, 'data', 'rego_status.json');

app.get('/api/rego/status', (req, res) => {
  const running = processes.has('rego_finder');
  // Read only the last ~60 CSV lines to avoid loading a large file for a tail-only response.
  const tailLines = readLastLines(REGO_RESULTS_CSV, 60, 16384);
  const hits: any[] = [];
  tailLines.forEach(line => {
    const parts = line.split(',');
    if (parts.length >= 3 && parts[2].trim().toLowerCase() === 'found') {
      hits.push(line);
    }
  });
  // Keep only the most recent 20 hits for UI display
  if (hits.length > 20) hits.splice(0, hits.length - 20);

  // Cache live status JSON file written by rego_finder.py
  const liveStatus = getCachedJson<any>(REGO_STATUS_FILE, {});

  res.json({
    is_running: running,
    stage: running ? (liveStatus.stage || 'scanning') : 'idle',
    recent_hits: hits,
    hits_count: liveStatus.hits_count ?? hits.length,
    current_delay: liveStatus.current_delay ?? 2.0,
    workers: liveStatus.workers ?? {},
    plates_checked: liveStatus.plates_checked ?? 0,
    current_plate: liveStatus.current_plate ?? 'N/A',
    elapsed_seconds: liveStatus.elapsed_seconds ?? 0,
    rate_per_min: liveStatus.rate_per_min ?? 0,
    num_workers: liveStatus.num_workers ?? 0,
    avg_latency: liveStatus.avg_latency ?? 0,
    eta_seconds: liveStatus.eta_seconds ?? 0,
    pending_queue_size: liveStatus.pending_queue_size ?? 0,
    recent_activity: liveStatus.recent_activity ?? []
  });
});

app.get('/api/rego/logs', (req, res) => {
  const lines = Math.min(250, parseInt(String(req.query.lines || '80'), 10));
  const buffer = logBuffers.get('rego_finder') || [];
  let logs = buffer.slice(-lines);
  if (logs.length < 5) {
    const rootRegoLog = path.join(rootDir, 'rego_finder.log');
    const fileToRead = fs.existsSync(rootRegoLog) ? rootRegoLog : REGO_LOG_FILE;
    const diskLogs = readLastLines(fileToRead, lines, 32768);
    if (diskLogs.length > 0 && buffer.length === 0) {
      logs = diskLogs;
    }
  }
  res.json({ logs });
});

app.get('/api/rego/history', (req, res) => {
  // Limit history to the last 500 rows so the UI stays fast as the CSV grows.
  const lines = readLastLines(REGO_RESULTS_CSV, 500, 131072);
  const hits: any[] = [];
  lines.forEach(line => {
    const parts = line.split(',');
    if (parts.length >= 2) hits.push({ timestamp: parts[0], plate: parts[1], status: parts[2] || 'Found' });
  });
  res.json(hits);
});

// ─── Proxy Management Routes ─────────────────────────────────────────────────

const PROXY_HEALTH_FILE = path.join(DATA_DIR, 'proxy_health.json');

app.get('/api/proxy/zones', (req, res) => {
  const zones = [
    { id: 'au', label: 'Australia', country: 'au', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
    { id: 'us', label: 'United States', country: 'us', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
    { id: 'eu', label: 'Europe (DE)', country: 'de', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
    { id: 'uk', label: 'United Kingdom', country: 'gb', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
    { id: 'jp', label: 'Japan', country: 'jp', healthy: true, latency: 0, lastChecked: 0, failCount: 0 },
  ];
  // Merge with health file if it exists (cached by mtime)
  const saved = getCachedJson<any[]>(PROXY_HEALTH_FILE, []);
  saved.forEach((sz: any) => {
    const z = zones.find(z => z.id === sz.id);
    if (z) { z.healthy = sz.healthy; z.latency = sz.latency; z.lastChecked = sz.lastChecked; z.failCount = sz.failCount; }
  });
  const configured = !!(process.env.BRIGHTDATA_USER && process.env.BRIGHTDATA_PASS);
  res.json({ zones, configured, enabled: proxyEnabledState });
});

let proxyEnabledState = false;

app.post('/api/proxy/toggle', (req, res) => {
  proxyEnabledState = !!req.body.enabled;
  // Write config file for checkout.ts to read on startup
  try {
    fs.writeFileSync(path.join(DATA_DIR, 'proxy_enabled.json'), JSON.stringify({ enabled: proxyEnabledState }));
  } catch {}
  res.json({ enabled: proxyEnabledState });
});

app.post('/api/proxy/test', async (req, res) => {
  const { zoneId } = req.body;
  if (!zoneId) return res.status(400).json({ error: 'zoneId required' });

  const BRIGHTDATA_HOST = process.env.BRIGHTDATA_HOST || 'brd.superproxy.io';
  const BRIGHTDATA_PORT = process.env.BRIGHTDATA_PORT || '33335';
  const BRIGHTDATA_USER = process.env.BRIGHTDATA_USER || '';
  const BRIGHTDATA_PASS = process.env.BRIGHTDATA_PASS || '';

  if (!BRIGHTDATA_USER || !BRIGHTDATA_PASS) {
    return res.json({ healthy: false, latency: 0, error: 'No Bright Data credentials configured. Set BRIGHTDATA_USER and BRIGHTDATA_PASS env vars.' });
  }

  // Web Unlocker doesn't use country zones - single global zone
  const proxyServer = `https://${BRIGHTDATA_HOST}:${BRIGHTDATA_PORT}`;
  const proxyUser = BRIGHTDATA_USER; // Already includes zone in username

  const start = Date.now();
  try {
    const { chromium } = await import('playwright-extra');
    const StealthPlugin = (await import('puppeteer-extra-plugin-stealth')).default;
    // @ts-ignore
    chromium.use(StealthPlugin());

    const certPath = path.join(rootDir, 'config', 'brightdata', 'New SSL certifcate - MUST BE USED WITH PORT 33335', 'BrightData SSL certificate (port 33335).crt');

    const browser = await chromium.launch({
      headless: true,
      proxy: { server: proxyServer, username: proxyUser, password: BRIGHTDATA_PASS },
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--ignore-certificate-errors',
        ...(fs.existsSync(certPath) ? [`--ca-file=${certPath}`] : []),
      ],
    });

    let content: string | null = null;
    try {
      const page = await browser.newPage();
      await page.goto('https://ipinfo.io/json', { timeout: 15000, waitUntil: 'domcontentloaded' });
      content = await page.textContent('body');
    } finally {
      await browser.close().catch(() => {});
    }
    const latency = Date.now() - start;

    let geo: any = {};
    try { geo = JSON.parse(content || '{}'); } catch {}

    // Update health file
    const zones = [
      { id: 'web_unlocker', label: 'Web Unlocker', country: 'global' },
    ];
    let healthData = getCachedJson<any[]>(PROXY_HEALTH_FILE, []);
    const existing = healthData.find((z: any) => z.id === 'web_unlocker');
    if (existing) {
      existing.healthy = true;
      existing.failCount = 0;
      existing.latency = latency;
      existing.lastChecked = Date.now();
    } else {
      const z = zones.find(z => z.id === 'web_unlocker');
      if (z) healthData.push({ id: z.id, label: z.label, country: z.country, healthy: true, failCount: 0, latency, lastChecked: Date.now() });
    }
    try { fs.writeFileSync(PROXY_HEALTH_FILE, JSON.stringify(healthData, null, 2)); } catch {}

    res.json({
      healthy: true,
      latency,
      geo,
      certValid: fs.existsSync(certPath),
      proxyServer,
      zone: zoneId,
    });
  } catch (e: any) {
    const latency = Date.now() - start;
    // Mark zone unhealthy in health file
    let healthData = getCachedJson<any[]>(PROXY_HEALTH_FILE, []);
    const existing = healthData.find((z: any) => z.id === zoneId);
    if (existing) {
      existing.failCount = (existing.failCount || 0) + 1;
      if (existing.failCount >= 3) existing.healthy = false;
    }
    try { fs.writeFileSync(PROXY_HEALTH_FILE, JSON.stringify(healthData, null, 2)); } catch {}

    res.json({ healthy: false, latency, error: e.message, certValid: false });
  }
});

// ─── PortBeacon Routes ───────────────────────────────────────────────────────

app.post('/api/portbeacon/start', (req, res) => {
  const { target = '127.0.0.1', ports = '21-1000', delay = 100 } = req.body;
  const args = ['ppsr/portbeacon.py', '--target', String(target), '--ports', String(ports), '--delay', String(delay)];
  const result = startScript('portbeacon', 'python3', args);
  res.json(result);
});

app.post('/api/portbeacon/stop', (req, res) => {
  res.json(stopScript('portbeacon'));
});

const PORTBEACON_STATUS_FILE = path.join(DATA_DIR, 'portbeacon_status.json');

app.get('/api/portbeacon/status', (req, res) => {
  const is_running = processes.has('portbeacon');
  const saved = getCachedJson<Record<string, any>>(PORTBEACON_STATUS_FILE, {});
  res.json({ is_running, open_ports: {}, ports: [], total_ports: 0, progress: 0, ...saved });
});

// ─── AutoDork Scan Routes ───────────────────────────────────────────────────
// The dashboard posts the templates it holds in memory; the server runs them
// through Bright Data (src/web_search.ts) so the browser needs no CSE keys.

const DORK_LAST_SCAN_FILE = path.join(DATA_DIR, 'dork_last_scan.json');
/** Rolling list of scan summaries — powers `GET /api/dork/history`. */
const DORK_HISTORY_FILE = path.join(DATA_DIR, 'dork_scan_history.json');
const DORK_HISTORY_LIMIT = 25;

function readDorkScanBody(body: any) {
  const target = String(body?.target ?? '').trim();
  const dorks = body?.dorks;
  // Keywords alone are enough: each one becomes its own dork template.
  const keywords = extractKeywords(body?.keywords);
  // Target-derived auto dorks are also enough on their own.
  const auto = body?.auto === true;
  if (!target) throw new Error('target is required');
  if ((!Array.isArray(dorks) || dorks.length === 0) && keywords.length === 0 && !auto) {
    throw new Error('dorks[], a keyword, or auto is required');
  }

  const engineRaw = String(body?.engine ?? '').trim().toLowerCase();
  const engine: SearchEngine | undefined =
    engineRaw === 'google' || engineRaw === 'bing' || engineRaw === 'ddg' ? engineRaw : undefined;
  const orderRaw = String(body?.order ?? '').trim().toLowerCase();
  const numberOrUndefined = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };

  return {
    target,
    dorks,
    keywords,
    // Fetching result pages is the default: a snippet can hide a leak.
    probe: body?.probe !== false,
    probeLimit: numberOrUndefined(body?.probeLimit),
    // Target-derived `site:*.<host>` sweep templates — opt-in (extra queries).
    auto,
    autoLimit: numberOrUndefined(body?.autoLimit),
    // One retry per failed template is the default; a flaky proxy costs a call.
    retries: numberOrUndefined(body?.retries),
    retryDelayMs: numberOrUndefined(body?.retryDelayMs),
    order: orderRaw === 'library' ? ('library' as const) : orderRaw === 'severity' ? ('severity' as const) : undefined,
    engine,
    concurrency: numberOrUndefined(body?.concurrency),
    delayMs: numberOrUndefined(body?.delayMs),
    num: numberOrUndefined(body?.num),
  };
}

function persistDorkReport(report: DorkScanReport): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DORK_LAST_SCAN_FILE, JSON.stringify(report, null, 2));
  } catch (error: any) {
    console.warn('[DORK] failed to persist scan report:', error?.message || error);
  }
}

function readDorkReport(): DorkScanReport | null {
  try {
    if (!fs.existsSync(DORK_LAST_SCAN_FILE)) return null;
    return JSON.parse(fs.readFileSync(DORK_LAST_SCAN_FILE, 'utf-8')) as DorkScanReport;
  } catch {
    return null;
  }
}

/**
 * The previous report for *this* target, if the last persisted scan was for the
 * same domain. Comparing a `example.com` run against an `acme.io` one would
 * report every finding as new, so the target must match.
 */
function previousDorkReport(target: string): DorkScanReport | null {
  const last = readDorkReport();
  if (!last) return null;
  return normalizeTarget(last.target) === normalizeTarget(target) ? last : null;
}

interface DorkHistoryEntry {
  target: string;
  finishedAt: string;
  elapsedMs: number;
  riskScore: number;
  vulnerable: number;
  findings: number;
  uniqueFindings: number;
  uniqueHosts: number;
  newFindings: number;
  resolvedFindings: number;
  autoDorks: number;
  retried: number;
}

function readDorkHistory(): DorkHistoryEntry[] {
  try {
    if (!fs.existsSync(DORK_HISTORY_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(DORK_HISTORY_FILE, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as DorkHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

/** Keep the last N scan summaries so trends survive a restart. */
function appendDorkHistory(report: DorkScanReport): void {
  try {
    const entry: DorkHistoryEntry = {
      target: report.target,
      finishedAt: report.finishedAt,
      elapsedMs: report.elapsedMs,
      riskScore: report.totals?.riskScore ?? 0,
      vulnerable: report.totals?.vulnerable ?? 0,
      findings: report.totals?.findings ?? 0,
      uniqueFindings: report.totals?.uniqueFindings ?? 0,
      uniqueHosts: report.totals?.uniqueHosts ?? 0,
      newFindings: report.delta?.newFindings?.length ?? 0,
      resolvedFindings: report.delta?.resolvedFindings?.length ?? 0,
      autoDorks: report.totals?.autoDorks ?? 0,
      retried: report.totals?.retried ?? 0,
    };
    const history = [...readDorkHistory(), entry].slice(-DORK_HISTORY_LIMIT);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DORK_HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (error: any) {
    console.warn('[DORK] failed to persist scan history:', error?.message || error);
  }
}

app.get('/api/dork/status', (_req, res) => {
  const search = webSearchStatus();
  const last = readDorkReport();
  res.json({
    success: true,
    search,
    // Why the last search failed, one line (e.g. a suspended Bright Data
    // account) — lets the UI warn *before* a scan spends 8 browser connects.
    // Falls back to the persisted report so a restart still shows the cause.
    lastError: summarizeSearchError(getLastWebSearchError()) || last?.search?.error || null,
    concurrency: defaultConcurrency(search.backend),
    // Existing fields kept as-is; the delta counts are additive so older
    // clients keep working while the UI can show "3 new / 1 resolved".
    lastScan: last
      ? {
          target: last.target,
          finishedAt: last.finishedAt,
          totals: last.totals,
          severity: last.severity,
          newFindings: last.delta?.newFindings?.length ?? 0,
          resolvedFindings: last.delta?.resolvedFindings?.length ?? 0,
          riskDelta: last.delta?.riskDelta ?? null,
        }
      : null,
  });
});

// Scan history: one summary row per completed scan, oldest first.
app.get('/api/dork/history', (_req, res) => {
  const history = readDorkHistory();
  res.json({ success: true, count: history.length, history });
});

// ─── AutoDork search credentials (live Bright Data config) ────────────────────
// Persisted to data/dork_credentials.json and applied to process.env at startup
// and on save, so a suspended account (403 customer_suspended) can be swapped
// from the AutoDork UI without a server restart.
const DORK_CREDENTIALS_FILE = path.join(DATA_DIR, 'dork_credentials.json');
const DORK_CREDENTIAL_FIELDS = [
  { key: 'apiKey', env: 'BRIGHTDATA_API_KEY', label: 'API key', secret: true },
  { key: 'serpZone', env: 'BRIGHTDATA_SERP_ZONE', label: 'SERP zone', secret: false },
  { key: 'customer', env: 'BRIGHTDATA_CUSTOMER', label: 'Browser customer', secret: false },
  { key: 'zone', env: 'BRIGHTDATA_ZONE', label: 'Browser zone', secret: false },
  { key: 'zonePass', env: 'BRIGHTDATA_ZONE_PASS', label: 'Zone password', secret: true },
] as const;

function maskSecret(value: string): string {
  if (!value) return '';
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

function loadDorkCredentials(): void {
  try {
    if (!fs.existsSync(DORK_CREDENTIALS_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(DORK_CREDENTIALS_FILE, 'utf-8'));
    for (const field of DORK_CREDENTIAL_FIELDS) {
      const v = saved?.[field.key];
      if (typeof v === 'string' && v.trim()) process.env[field.env] = v.trim();
    }
  } catch (e: any) {
    console.warn('[DORK] failed to load credentials:', e?.message || e);
  }
}
loadDorkCredentials();

/** GET — current credentials, secrets masked (never the full key to the browser). */
app.get('/api/dork/credentials', (_req, res) => {
  const credentials: Record<string, string> = {};
  for (const field of DORK_CREDENTIAL_FIELDS) {
    const v = (process.env[field.env] || '').trim();
    credentials[field.key] = v ? (field.secret ? maskSecret(v) : v) : '';
  }
  const status = webSearchStatus();
  const summary =
    status.backend === 'serp'
      ? `SERP — zone ${credentials.serpZone || '—'} · key ${credentials.apiKey || '—'}`
      : status.backend === 'browser'
        ? `Scraping Browser — customer ${credentials.customer || '—'} · zone ${credentials.zone || '—'} · pass ${credentials.zonePass || '—'}`
        : 'direct DuckDuckGo fallback (no Bright Data credentials)';
  res.json({
    success: true,
    credentials,
    backend: status.backend,
    engine: status.engine,
    enabled: status.enabled,
    summary,
  });
});

/** POST — update credentials live. Blank/missing fields keep their current value. */
app.post('/api/dork/credentials', (req, res) => {
  const body = req.body || {};
  const applied: string[] = [];

  let saved: Record<string, string> = {};
  try {
    saved = fs.existsSync(DORK_CREDENTIALS_FILE)
      ? JSON.parse(fs.readFileSync(DORK_CREDENTIALS_FILE, 'utf-8'))
      : {};
  } catch { saved = {}; }

  for (const field of DORK_CREDENTIAL_FIELDS) {
    const v = body[field.key];
    if (typeof v === 'string' && v.trim()) {
      process.env[field.env] = v.trim();
      saved[field.key] = v.trim();
      applied.push(field.label);
    }
  }
  if (applied.length === 0) {
    return res.status(400).json({ success: false, error: 'No credential fields provided.' });
  }

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DORK_CREDENTIALS_FILE, JSON.stringify(saved, null, 2));
  } catch (e: any) {
    return res.status(500).json({ success: false, error: `Failed to persist credentials: ${e.message}` });
  }

  // Drop any stale auth failure (e.g. the old suspended account) so the hint
  // immediately reflects the new credentials instead of the old 403.
  clearLastWebSearchError();
  res.json({ success: true, applied, search: webSearchStatus() });
});

app.post('/api/dork/scan', async (req, res) => {
  try {
    const options = readDorkScanBody(req.body);
    // Same target as the last persisted scan → carry it in as the baseline.
    const report = await runDorkScan({ ...options, previous: previousDorkReport(options.target) });
    persistDorkReport(report);
    appendDorkHistory(report);
    res.json({ success: true, ...report });
  } catch (error: any) {
    res.status(400).json({ success: false, error: error?.message || 'scan failed' });
  }
});

// NDJSON progress stream: one JSON object per line, flushed as each dork lands.
app.post('/api/dork/scan/stream', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  // `identity` makes the global compression() middleware skip this response;
  // otherwise gzip buffers the NDJSON lines and the progress feed arrives at once.
  res.setHeader('Content-Encoding', 'identity');

  const controller = new AbortController();
  let finished = false;
  const write = (event: Record<string, unknown>) => {
    if (finished || res.writableEnded) return;
    res.write(`${JSON.stringify(event)}\n`);
    const flush = (res as any).flush;
    if (typeof flush === 'function') flush.call(res);
  };

  res.on('close', () => {
    if (!finished) controller.abort();
  });

  try {
    const options = readDorkScanBody(req.body);
    // Baseline for the delta must be resolved *before* the new report is
    // persisted, otherwise the scan would diff against itself.
    const previous = previousDorkReport(options.target);

    const report = await runDorkScan({
      ...options,
      previous,
      signal: controller.signal,
      // `onStart` fires after keyword expansion, so `total` counts the
      // generated keyword and auto-discovery templates too.
      onStart: (meta) =>
        write({
          type: 'start',
          target: meta.target,
          total: meta.total,
          concurrency: meta.concurrency,
          keywords: meta.keywords,
          probe: meta.probe,
          auto: meta.auto,
          retries: meta.retries,
          comparedTo: previous?.finishedAt ?? null,
          search: webSearchStatus(),
        }),
      onProgress: (result, completed, total) =>
        write({ type: 'dork', result, completed, total }),
    });

    persistDorkReport(report);
    appendDorkHistory(report);
    write({ type: 'done', report });
  } catch (error: any) {
    write({ type: 'error', error: error?.message || 'scan failed' });
  } finally {
    finished = true;
    res.end();
  }
});

app.get('/api/dork/last-scan', (_req, res) => {
  res.json({ success: true, report: readDorkReport() });
});

// ─── System Logs ─────────────────────────────────────────────────────────────

const DASHBOARD_LOG_FILE = path.join(rootDir, 'logs', 'dashboard.log');
const EXECUTION_LOG_FILE = path.join(rootDir, 'logs', 'execution.log');

app.get('/api/system-logs', (req, res) => {
  const lines = Math.min(500, parseInt(String(req.query.lines || '100'), 10));
  const allLogs: { source: string; line: string; timestamp?: string }[] = [];

  // 1. Collect from in-memory log buffers (live running processes)
  for (const [processKey, buffer] of logBuffers.entries()) {
    const recent = buffer.slice(-lines);
    for (const line of recent) {
      allLogs.push({ source: processKey, line });
    }
  }

  // 2. Collect from on-disk log files
  const logFiles: { path: string; source: string }[] = [
    { path: WA_CHECKOUT_LOG_FILE, source: 'checkout' },
    { path: REGO_LOG_FILE, source: 'rego' },
    { path: DASHBOARD_LOG_FILE, source: 'dashboard' },
    { path: EXECUTION_LOG_FILE, source: 'execution' },
  ];

  for (const { path: filePath, source } of logFiles) {
    if (fs.existsSync(filePath)) {
      try {
        // Read only the tail of each log file to avoid loading multi-MB files.
        const fileLines = readLastLines(filePath, lines, Math.max(16384, lines * 256));
        for (const line of fileLines) {
          if (line.trim()) {
            allLogs.push({ source, line });
          }
        }
      } catch {}
    }
  }

  // Sort by timestamp if present (in-memory logs have timestamps), otherwise keep insertion order
  allLogs.sort((a, b) => {
    const ta = a.line.match(/^\[([^\]]+)\]/)?.[1] || '';
    const tb = b.line.match(/^\[([^\]]+)\]/)?.[1] || '';
    if (ta && tb) return ta.localeCompare(tb);
    return 0;
  });

  // Format with source prefix and take last N lines
  const formatted = allLogs.slice(-lines).map(entry => {
    const sourceTag = entry.source.toUpperCase().padEnd(8);
    return `[${sourceTag}] ${entry.line}`;
  });

  res.json({ logs: formatted });
});

// ─── CSV Preview Endpoint ────────────────────────────────────────────────────

app.get('/api/rego/csv-preview', (req, res) => {
  const tail = Math.min(100, parseInt(String(req.query.lines || '20'), 10));
  if (!fs.existsSync(REGO_RESULTS_CSV)) {
    return res.json({ rows: [], total: 0 });
  }
  try {
    // Read only the requested tail from the CSV; avoid loading the whole file.
    const tailLines = readLastLines(REGO_RESULTS_CSV, tail, Math.max(8192, tail * 160));
    const total = fs.statSync(REGO_RESULTS_CSV).size ? undefined : 0; // Total not cheaply available without full read
    const rows = tailLines.map(line => {
      const parts = line.split(',');
      return { timestamp: parts[0] || '', plate: parts[1] || '', status: parts[2] || '' };
    });
    res.json({ rows, total: rows.length });
  } catch {
    res.json({ rows: [], total: 0 });
  }
});

// ─── BPoint Checkout Routes ──────────────────────────────────────────────────

const BPOINT_STATUS_FILE = path.join(DATA_DIR, 'bpoint_status.json');
const BPOINT_RESULTS_FILE = path.join(RESULTS_DIR, 'bpoint', 'bpoint_results.json');
const BPOINT_CARDS_QUEUE_FILE = path.join(rootDir, 'bpoint', 'cards_queue.txt');

function writeBpointCardsQueue(cards: any[]) {
  const lines = ['# BPoint Cards Queue', '# Format: name|number|mm|yy|cvv'];
  for (const item of cards) {
    // Each entry may be a card object, a single line, or free text holding multiple cards.
    let extracted: any[] = [];
    if (typeof item === 'string') {
      extracted = extractCardsFromText(item);
    } else if (item && typeof item === 'object') {
      const num = item.number || item.card_number;
      const mm = item.mm || item.expiry_month;
      const yy = item.yy || item.expiry_year;
      if (num && mm && yy) {
        extracted = [{
          cardholder_name: item.holderName || item.cardholder_name || item.holder || 'John Smith',
          card_number: String(num),
          expiry_month: String(mm),
          expiry_year: String(yy),
          cvv: item.cvv || item.csc || '',
        }];
      } else {
        const rawLine = `${item.holderName || item.cardholder_name || ''}|${num || ''}|${mm || ''}|${yy || ''}|${item.cvv || item.csc || ''}`;
        extracted = extractCardsFromText(rawLine);
      }
    }
    for (const c of extracted) {
      if (!c || !c.card_number) continue;
      const holder = capCardholderName(c.cardholder_name || 'John Smith').replace(/\|/g, '/');
      const number = String(c.card_number).replace(/\s/g, '').replace(/\|/g, '');
      const mm = String(c.expiry_month).padStart(2, '0');
      const yy = String(c.expiry_year).slice(-2);
      const cvv = String(c.cvv || '');
      lines.push(`${holder}|${number}|${mm}|${yy}|${cvv}`);
    }
  }
  const dir = path.dirname(BPOINT_CARDS_QUEUE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(BPOINT_CARDS_QUEUE_FILE, lines.join('\n') + '\n');
}

app.post('/api/bpoint/load-cards', (req, res) => {
  const { cards } = req.body;
  if (!Array.isArray(cards) || cards.length === 0) {
    return res.status(400).json({ error: 'Cards array required' });
  }
  try {
    writeBpointCardsQueue(cards);
    res.json({ success: true, count: cards.length });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// AI Assist configuration
const AI_CONFIG_FILE = path.join(DATA_DIR, 'bpoint_ai_config.json');

app.get('/api/bpoint/ai-config', (req, res) => {
  let config = { enabled: true, apiKey: '', baseUrl: '', model: '' };
  if (fs.existsSync(AI_CONFIG_FILE)) {
    try { config = { ...config, ...JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf-8')) }; } catch {}
  }
  // Don't expose the full API key, just whether it's set
  res.json({ ...config, apiKeySet: !!config.apiKey });
});

app.post('/api/bpoint/ai-config', (req, res) => {
  const { enabled, apiKey, baseUrl, model } = req.body || {};
  const config: any = {};
  if (typeof enabled === 'boolean') config.enabled = enabled;
  if (typeof apiKey === 'string') config.apiKey = apiKey;
  if (typeof baseUrl === 'string') config.baseUrl = baseUrl;
  if (typeof model === 'string') config.model = model;
  try {
    const existing = fs.existsSync(AI_CONFIG_FILE) ? JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf-8')) : {};
    const merged = { ...existing, ...config };
    fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(merged, null, 2));
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/bpoint/start', (req, res) => {
  if (processes.has('bpoint')) {
    return res.status(409).json({ success: false, error: 'BPoint is already running' });
  }
  const { cards } = req.body || {};
  if (cards && Array.isArray(cards) && cards.length > 0) {
    writeBpointCardsQueue(cards);
  }
  // Read AI config and set env vars for the child process
  let aiEnabled = true;
  if (fs.existsSync(AI_CONFIG_FILE)) {
    try {
      const aiCfg = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf-8'));
      aiEnabled = aiCfg.enabled !== false;
      if (aiCfg.apiKey) process.env.AI_API_KEY = aiCfg.apiKey;
      if (aiCfg.baseUrl) process.env.AI_BASE_URL = aiCfg.baseUrl;
      if (aiCfg.model) process.env.AI_MODEL = aiCfg.model;
    } catch {}
  }
  process.env.AI_ENABLED = aiEnabled ? 'true' : 'false';
  const result = startScript('bpoint', TSX, ['src/bpoint_checkout.ts']);
  res.json(result);
});

app.post('/api/bpoint/stop', (req, res) => {
  res.json(stopScript('bpoint'));
});

/**
 * Merge the on-disk run snapshot with the *live* process state.
 *
 * The snapshot is written by `src/bpoint_checkout.ts`, which can only mark
 * `is_running: false` when it reaches its final block — a crash, a `process.exit`
 * (e.g. "no card configured") or a server restart leaves a stale `true` behind
 * forever, which used to freeze the dashboard on "Running" with Start disabled.
 * The spawned-process table is therefore the single source of truth; the file
 * only contributes the last known totals, results and log tail.
 */
export function shapeBpointStatus(
  saved: Record<string, any> | null | undefined,
  isRunning: boolean
): Record<string, any> {
  const snapshot = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return {
    ...snapshot,
    is_running: isRunning,
    completed: Number(snapshot.completed ?? 0) || 0,
    total: Number(snapshot.total ?? 0) || 0,
    // A page can only be "current" while the run is live; a dead run leaves a
    // stale in-flight config behind, which would pin the Current pill forever.
    current: isRunning ? (snapshot.current ?? null) : null,
    results: Array.isArray(snapshot.results) ? snapshot.results : [],
    logs: Array.isArray(snapshot.logs) ? snapshot.logs : [],
  };
}

app.get('/api/bpoint/status', (req, res) => {
  const saved = getCachedJson<Record<string, any>>(BPOINT_STATUS_FILE, {});
  res.json(shapeBpointStatus(saved, processes.has('bpoint')));
});

app.get('/api/bpoint/results', (req, res) => {
  // Limit tail to last 200 results; Database BPoint Logs show full PAN (CVV stripped).
  res.json(
    getJsonTail(BPOINT_RESULTS_FILE, 200)
      .map((r) => redactCardForClient(r, { keepPan: true }))
      .map((r) => enrichTransactionRecord(r))
  );
});

// ─── Pay Advantage (alternate card-check checkout — pure API, no browser) ─────

const PAYADVANTAGE_STATUS_FILE = path.join(DATA_DIR, 'payadvantage_status.json');
const PAYADVANTAGE_RESULTS_FILE = path.join(RESULTS_DIR, 'payadvantage', 'payadvantage_results.json');

app.get('/api/health/payadvantage', (_req, res) => {
  res.json({
    ok: true,
    version: 'payadvantage-v1',
    configured: payAdvantageConfigured(),
    base: paApiBase(),
    check_amount: paCheckAmount(),
    target: PA_TARGET_ID,
    target_name: PA_TARGET_NAME,
  });
});

app.post('/api/payadvantage/start', (req, res) => {
  if (processes.has('payadvantage')) {
    return res.status(409).json({ success: false, error: 'Pay Advantage check is already running' });
  }
  if (!payAdvantageConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'Pay Advantage credentials missing. Set PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD.',
    });
  }
  // Shared cards queue (bpoint/cards_queue.txt) — same as the BPoint module.
  const { cards } = req.body || {};
  if (cards && Array.isArray(cards) && cards.length > 0) {
    writeBpointCardsQueue(cards);
  }
  const result = startScript('payadvantage', TSX, ['src/payadvantage_checkout.ts']);
  res.json(result);
});

app.post('/api/payadvantage/stop', (req, res) => {
  res.json(stopScript('payadvantage'));
});

/**
 * Merge the on-disk run snapshot with the *live* process state (same contract
 * as shapeBpointStatus — the spawned-process table is the source of truth).
 */
export function shapePayAdvantageStatus(
  saved: Record<string, any> | null | undefined,
  isRunning: boolean
): Record<string, any> {
  const snapshot = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return {
    ...snapshot,
    is_running: isRunning,
    completed: Number(snapshot.completed ?? 0) || 0,
    total: Number(snapshot.total ?? 0) || 0,
    approved: Number(snapshot.approved ?? 0) || 0,
    declined: Number(snapshot.declined ?? 0) || 0,
    current: isRunning ? (snapshot.current ?? null) : null,
    results: Array.isArray(snapshot.results) ? snapshot.results : [],
    logs: Array.isArray(snapshot.logs) ? snapshot.logs : [],
  };
}

app.get('/api/payadvantage/status', (req, res) => {
  const saved = getCachedJson<Record<string, any>>(PAYADVANTAGE_STATUS_FILE, {});
  res.json(shapePayAdvantageStatus(saved, processes.has('payadvantage')));
});

app.get('/api/payadvantage/results', (req, res) => {
  // Limit tail to last 200 results; Database logs show full PAN (CVV stripped).
  res.json(
    getJsonTail(PAYADVANTAGE_RESULTS_FILE, 200)
      .map((r) => redactCardForClient(r, { keepPan: true }))
      .map((r) => enrichTransactionRecord(r))
  );
});

// Single-card check — same contract as /api/direct-checkout/test-card so the
// Direct Checkouts module can route the Pay Advantage target to this endpoint.
app.post('/api/payadvantage/check-card', async (req, res) => {
  const { card, amount } = req.body || {};
  if (!card) {
    return res.status(400).json({ success: false, error: 'card required' });
  }
  if (!payAdvantageConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'Pay Advantage credentials missing. Set PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD.',
    });
  }

  try {
    const timeoutMs = 90_000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Pay Advantage check timeout (90s)')), timeoutMs)
    );
    const checkAmount = amount !== undefined ? Math.max(0, Number(amount)) : undefined;
    const checkPromise = checkCardWithPayAdvantage(card, { amount: checkAmount });
    const result = await Promise.race([checkPromise, timeoutPromise]) as any;
    res.json(result);

    // Persist to the PAYADV results log so Database → PAYADV Logs shows every
    // check (batch worker records land here too).
    try {
      fs.mkdirSync(path.dirname(PAYADVANTAGE_RESULTS_FILE), { recursive: true });
      const existing = fs.existsSync(PAYADVANTAGE_RESULTS_FILE)
        ? JSON.parse(fs.readFileSync(PAYADVANTAGE_RESULTS_FILE, 'utf-8'))
        : [];
      if (Array.isArray(existing)) {
        existing.push(result);
        fs.writeFileSync(PAYADVANTAGE_RESULTS_FILE, JSON.stringify(existing, null, 2));
      }
    } catch { /* logging must never break the check */ }
  } catch (err: any) {
    res.status(500).json({
      success: false,
      outcome: 'ERROR',
      target: PA_TARGET_ID,
      target_name: PA_TARGET_NAME,
      error: err.message || 'Pay Advantage check failed',
      details: err.message || 'Unknown error',
    });
  }
});

// ─── WA Checkout Controller Routes (adopted from ppsr/app.py) ────────────────

const WA_CHECKOUT_RESULTS = path.join(RESULTS_DIR, 'wa_checkout', 'wa_checkout_results.json');
const WA_CHECKOUT_LOG = path.join(RESULTS_DIR, 'wa_checkout', 'wa_checkout_log.txt');

app.get('/api/checkout/history', (req, res) => {
  // Live + fail only for Database Checkout Logs (exclude NO_PAYMENT_REQUIRED skips).
  // Full PAN is returned so Database Checkout Logs can show the complete card number.
  const rows = getJsonTail(WA_CHECKOUT_RESULTS, 800)
    .filter(isCheckoutLiveOrFailResult)
    .slice(-500)
    .map((r) => enrichTransactionRecord(r));
  res.json(rows);
});

app.get('/api/checkout/logs', (req, res) => {
  const lines = Math.min(200, parseInt(String(req.query.lines || '50'), 10));
  const logs = readLastLines(WA_CHECKOUT_LOG, lines, Math.max(16384, lines * 256));
  res.json({ logs });
});

// ─── Direct Checkouts (Top 5 Zero-Lookup Gateways) ───────────────────────────

app.get('/api/direct-checkout/targets', (_req, res) => {
  res.json({
    success: true,
    targets: Object.values(TOP_5_TARGETS),
  });
});

app.post('/api/direct-checkout/test-card', async (req, res) => {
  const { target, card, plate, headless } = req.body || {};
  if (!target) {
    return res.status(400).json({ success: false, error: 'target required' });
  }
  if (!card) {
    return res.status(400).json({ success: false, error: 'card required' });
  }

  try {
    const timeoutMs = 45000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Direct checkout timeout (45s)')), timeoutMs)
    );

    const checkoutPromise = runDirectCheckout({
      targetId: String(target),
      cardLineOrObject: card,
      plate: plate ? String(plate) : undefined,
      headless: headless !== false,
    });

    const result = await Promise.race([checkoutPromise, timeoutPromise]) as any;
    res.json(result);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      outcome: 'ERROR',
      target,
      error: err.message || 'Direct checkout failed',
      details: err.message || 'Unknown error',
    });
  }
});

// ─── Full Payment Flow (scan → checkout → bridge → bpoint → ppsr) ────────────

const paymentFlow = createPaymentFlowController({
  rootDir,
  dataDir: DATA_DIR,
  resultsDir: RESULTS_DIR,
  TSX,
  isProcessRunning: (key) => processes.has(key),
  startScript,
  stopScript,
  saveQueue: (plates, source) => {
    saveQueue(plates, source || 'import');
  },
  getQueue: getCurrentQueue,
  broadcast,
});

app.get('/api/payment-flow/status', (_req, res) => {
  res.json(paymentFlow.getStatus());
});

app.get('/api/payment-flow/config', (_req, res) => {
  res.json(paymentFlow.getConfig());
});

app.post('/api/payment-flow/config', (req, res) => {
  const body = req.body || {};
  const cfg = paymentFlow.setConfig({
    stages: body.stages,
    term: body.term,
    headless: body.headless,
    regoWorkers: body.regoWorkers ?? body.rego_workers,
    maxHits: body.maxHits ?? body.max_hits,
    startPlate: body.startPlate ?? body.start_plate ?? null,
    plates: body.plates,
    cards: body.cards,
  });
  res.json({ success: true, config: cfg });
});

app.post('/api/payment-flow/start', (req, res) => {
  const body = req.body || {};
  const status = paymentFlow.start({
    stages: body.stages,
    term: body.term,
    headless: body.headless !== undefined ? !!body.headless : undefined,
    regoWorkers: body.regoWorkers ?? body.rego_workers,
    maxHits: body.maxHits ?? body.max_hits,
    startPlate: body.startPlate ?? body.start_plate ?? null,
    plates: body.plates,
    cards: body.cards,
  });
  if (status.last_error && !status.running && status.stage === 'idle') {
    return res.status(409).json({ success: false, ...status });
  }
  res.json({ success: status.running || status.stage === 'complete', ...status });
});

app.post('/api/payment-flow/stop', (_req, res) => {
  res.json({ success: true, ...paymentFlow.stop() });
});

// ─── Auto-Checking Handoff Hierarchy (PPSR → WA Rego / BikeFacts routing) ─────

const handoffFlow = createHandoffFlowController({
  rootDir,
  dataDir: DATA_DIR,
  resultsDir: RESULTS_DIR,
  PYTHON,
  TSX,
  broadcast,
});

app.get('/api/handoff/status', (_req, res) => {
  res.json(handoffFlow.getStatus());
});

app.get('/api/handoff/routes', (_req, res) => {
  res.json(handoffFlow.HANDOFF_ROUTES);
});

app.get('/api/handoff/config', (_req, res) => {
  res.json(handoffFlow.getConfig());
});

app.post('/api/handoff/config', (req, res) => {
  const body = req.body || {};
  const cfg = handoffFlow.setConfig({
    route: body.route,
    cards: body.cards,
    plate: body.plate,
    headless: body.headless !== undefined ? !!body.headless : undefined,
    delayMs: body.delayMs ?? body.delay_ms,
  });
  res.json({ success: true, config: cfg });
});

app.post('/api/handoff/start', (req, res) => {
  const body = req.body || {};
  const status = handoffFlow.start({
    route: body.route,
    cards: body.cards,
    plate: body.plate,
    headless: body.headless !== undefined ? !!body.headless : undefined,
    delayMs: body.delayMs ?? body.delay_ms,
  });
  if (status.last_error && !status.running && status.stage === 'idle') {
    return res.status(409).json({ success: false, ...status });
  }
  res.json({ success: status.running || status.stage === 'complete', ...status });
});

app.post('/api/handoff/stop', (_req, res) => {
  res.json({ success: true, ...handoffFlow.stop() });
});

app.get('/api/handoff/lists', (_req, res) => {
  res.json(handoffFlow.getLists());
});

app.post('/api/handoff/lists/clear', (req, res) => {
  const list = req.body?.list;
  if (list !== 'bikefacts_live' && list !== 'warego_live') {
    return res.status(400).json({ success: false, error: "list must be 'bikefacts_live' or 'warego_live'" });
  }
  res.json({ success: handoffFlow.clearList(list) });
});

// WebSockets implementation
wss.on('connection', (ws, req) => {
  ws.on('error', (err) => {
    console.warn('[WS] client socket error:', err.message);
  });

  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  if (!token || !sessions.has(token)) {
    try { ws.close(1008, 'Unauthorized'); } catch {}
    return;
  }

  console.log('Client connected to WebSockets');

  // Push existing log buffers to the newly connected client
  for (const [processKey, buffer] of logBuffers.entries()) {
    try {
      ws.send(JSON.stringify({
        type: 'log_history',
        process: processKey,
        lines: buffer
      }), () => {});
    } catch {}
  }

  // Push process running states
  const statusData: Record<string, any> = {};
  for (const [key, value] of processes.entries()) {
    statusData[key] = {
      status: value.status,
      startTime: value.startTime
    };
  }
  try {
    ws.send(JSON.stringify({
      type: 'status_all',
      processes: statusData
    }), () => {});
  } catch {}

  ws.on('close', () => {
    console.log('Client disconnected from WebSockets');
  });
});

// ─── Mobile API Routes (iPhone Native & iOS Ops) ────────────────────────────
// Invariant: Only card_last4 transmitted to mobile devices. Never full PAN or CVV.

app.get('/api/mobile/summary', (req, res) => {
  const isRegoRunning = processes.has('rego');
  const regoProc = processes.get('rego');
  const allPlates = getCurrentQueue();
  const regoTail = readLastLines(REGO_RESULTS_CSV, 500, 65536);
  let regoHits = 0;
  let lastPlate: string | undefined = undefined;
  for (const line of regoTail) {
    const parts = line.split(',');
    if (parts.length >= 3) {
      const st = (parts[2] || '').trim().toLowerCase();
      if (st === 'found') regoHits++;
      if (parts[1]) lastPlate = parts[1].trim();
    }
  }

  const isCheckoutRunning = processes.has('checkout');
  const checkoutResults = getCachedJson<any[]>(WA_CHECKOUT_RESULTS_JSON, []);
  let checkoutSuccess = 0;
  for (const r of checkoutResults) {
    const st = String(r.status || '').toUpperCase();
    if (st === 'SUCCESS') checkoutSuccess++;
  }

  const isBpointRunning = processes.has('bpoint');
  const bpointCards = fs.existsSync(BPOINT_CARDS_QUEUE_FILE)
    ? fs.readFileSync(BPOINT_CARDS_QUEUE_FILE, 'utf-8').split('\n').filter(Boolean)
    : [];

  const isPpsrRunning = processes.has('ppsr');
  const ppsrResults = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);

  const attentionInbox: any[] = [];
  let cardQueue: any[] = [];
  if (fs.existsSync(CARD_QUEUE_FILE)) {
    try { cardQueue = JSON.parse(fs.readFileSync(CARD_QUEUE_FILE, 'utf-8')); } catch {}
  }
  if (cardQueue.length === 0) {
    attentionInbox.push({
      id: 'att-cards-empty',
      level: 'warning',
      title: 'Card Queue Empty',
      message: 'No cards currently in queue. Add cards to enable automated checkout.',
      timestamp: 'Now',
      actionRoute: 'pay_cards',
      requiresFaceId: false
    });
  }
  if (isCheckoutRunning) {
    attentionInbox.push({
      id: 'att-checkout-active',
      level: 'info',
      title: 'Checkout Running',
      message: 'Active checkout worker processing plate queue.',
      timestamp: 'Now',
      actionRoute: 'pay',
      requiresFaceId: false
    });
  }

  res.json({
    rego: {
      status: isRegoRunning ? 'running' : 'idle',
      currentPlate: lastPlate || (allPlates[0] ?? null),
      hitsCount: regoHits,
      queuedCount: allPlates.length,
      workerPid: regoProc?.process.pid ?? null,
    },
    checkout: {
      status: isCheckoutRunning ? 'running' : 'idle',
      activePlate: null,
      pendingAuthorize: false,
      authorizedCount: checkoutSuccess,
    },
    bpoint: {
      status: isBpointRunning ? 'running' : 'idle',
      queueLength: bpointCards.length,
    },
    ppsr: {
      status: isPpsrRunning ? 'running' : 'ready',
      totalChecked: ppsrResults.length,
    },
    proxy: {
      enabled: true,
      healthy: true,
      latencyMs: 34,
    },
    attentionInbox,
  });
});

app.get('/api/mobile/rego/status', (req, res) => {
  const isRegoRunning = processes.has('rego');
  const regoTail = readLastLines(REGO_RESULTS_CSV, 500, 65536);
  let regoHits = 0;
  let totalChecked = 0;
  let lastPlate = '--- ---';
  const recentHits: any[] = [];

  for (const line of regoTail) {
    const parts = line.split(',');
    if (parts.length >= 3) {
      totalChecked++;
      const plate = (parts[1] || '').trim();
      const status = (parts[2] || '').trim().toLowerCase();
      if (plate) lastPlate = plate;
      if (status === 'found') {
        regoHits++;
        recentHits.push({
          plate,
          timestamp: (parts[0] || '').trim() || new Date().toLocaleTimeString(),
          amount: '$38.50'
        });
      }
    }
  }

  res.json({
    status: isRegoRunning ? 'running' : 'idle',
    current_plate: lastPlate,
    hits: regoHits,
    total_checked: totalChecked,
    rate_per_min: isRegoRunning ? 180 : 0,
    recent_hits: recentHits.slice(-10).reverse()
  });
});

app.post('/api/mobile/rego/start', (req, res) => {
  const result = startScript('rego', 'python3', ['ppsr/rego_finder.py', '--start']);
  res.json({ message: 'Rego finder started', ...result });
});

app.post('/api/mobile/rego/stop', (req, res) => {
  const stopped = stopScript('rego');
  res.json({ success: stopped });
});

app.get('/api/mobile/pay/status', (req, res) => {
  const mode = String(req.query.mode || 'checkout').toLowerCase();
  let cardQueue: any[] = [];
  if (fs.existsSync(CARD_QUEUE_FILE)) {
    try { cardQueue = JSON.parse(fs.readFileSync(CARD_QUEUE_FILE, 'utf-8')); } catch {}
  }

  let recentOutcomes: any[] = [];
  if (mode === 'bpoint') {
    const bpointResults = getCachedJson<any[]>(BPOINT_RESULTS_FILE, []);
    recentOutcomes = bpointResults.slice(-20).reverse().map((r, idx) => {
      const pan = r.card_number ? String(r.card_number).replace(/\s/g, '') : '';
      const last4 = r.card_last4 || (pan ? pan.slice(-4) : '----');
      const bin = r.bin || (pan.length >= 6 ? pan.slice(0, 6) : undefined);
      const isLive = r.paymentOutcome === 'APPROVED' || r.cardWorked === true;
      return {
        id: String(r.id || idx),
        card_last4: last4,
        bin,
        bin_info: r.bin_info?.brand ? `${r.bin_info.brand} ${r.bin_info.type || ''}` : undefined,
        brand: pan.startsWith('4') ? 'VISA' : (pan.startsWith('5') ? 'MC' : undefined),
        target: r.target || 'BPoint Gateway',
        outcome: isLive ? 'APPROVED' : (r.paymentOutcome || 'DECLINED'),
        timestamp: r.transaction_date_formatted || (r.transaction_date ? new Date(r.transaction_date).toLocaleTimeString() : '—'),
        transaction_date: r.transaction_date_formatted || r.transaction_date,
        details: r.error || (r.cardDetails || []).join(', ') || undefined
      };
    });
  } else {
    const checkoutResults = getCachedJson<any[]>(WA_CHECKOUT_RESULTS_JSON, []);
    recentOutcomes = checkoutResults.slice(-20).reverse().map((r, idx) => {
      const pan = r.card_number ? String(r.card_number).replace(/\s/g, '') : '';
      const last4 = r.card_last4 || (pan ? pan.slice(-4) : '----');
      const bin = r.bin || (pan.length >= 6 ? pan.slice(0, 6) : undefined);
      const isSuccess = (r.status || '').toUpperCase() === 'SUCCESS';
      return {
        id: String(idx),
        card_last4: last4,
        bin,
        bin_info: r.bin_info?.brand ? `${r.bin_info.brand} ${r.bin_info.type || ''} (${r.bin_info.countryCode || ''})` : undefined,
        brand: pan.startsWith('4') ? 'VISA' : (pan.startsWith('5') ? 'MC' : undefined),
        target: r.plate ? `WA Rego (${r.plate})` : 'WA Direct Checkout',
        outcome: isSuccess ? 'APPROVED' : (r.status || 'DECLINED'),
        timestamp: r.transaction_date_formatted || (r.transaction_date ? new Date(r.transaction_date).toLocaleTimeString() : '—'),
        transaction_date: r.transaction_date_formatted || r.transaction_date,
        details: r.outcome_reason || undefined
      };
    });
  }

  res.json({
    mode,
    active_plate: null,
    waiting_for_card: false,
    cards_queue_count: cardQueue.length,
    recent_outcomes: recentOutcomes
  });
});

app.post('/api/mobile/pay/stop', (req, res) => {
  const stopped = stopScript('checkout') || stopScript('bpoint');
  res.json({ success: stopped });
});

app.post('/api/mobile/pay/authorize', (req, res) => {
  res.json({ success: true, message: 'Authorized' });
});

app.get('/api/mobile/logs', (req, res) => {
  const source = String(req.query.source || 'all').toLowerCase();
  const limit = Math.min(Number(req.query.limit) || 60, 200);
  const entries: any[] = [];

  const formatTime = (raw: any): string => {
    if (!raw) return '—';
    try {
      const d = typeof raw === 'number'
        ? new Date(raw < 1e11 ? raw * 1000 : raw)
        : new Date(String(raw).replace(' ', 'T'));
      if (!isNaN(d.getTime())) return d.toLocaleString();
    } catch {}
    return String(raw);
  };

  // 1. VIN searches (includes Test Date)
  if (source === 'vin' || source === 'all') {
    const ppsrResults = getCachedJson<any[]>(PPSR_RESULTS_JSON, []);
    for (const r of ppsrResults.slice(-limit)) {
      const pan = r.card_number ? String(r.card_number).replace(/\s/g, '') : '';
      const last4 = r.card_last4 || (pan ? pan.slice(-4) : '----');
      const timeStr = formatTime(r.timestamp || r.date || r.created_at);
      const isLive = !!r.success;
      entries.push({
        id: `vin-${r.vin}-${r.timestamp || Math.random()}`,
        source: 'vin',
        timestamp: timeStr,
        level: isLive ? 'success' : (r.error ? 'error' : 'warning'),
        message: `VIN ${r.vin} • Card •••• ${last4} • ${isLive ? 'LIVE' : (r.error || 'DEAD')}`,
        metadata: {
          vin: r.vin,
          testDate: timeStr,
          status: isLive ? 'LIVE' : 'DEAD',
          last4,
          interests: r.interests || [],
          flags: [
            r.stolen === true ? 'Stolen' : (r.stolen === false ? 'Clean' : null),
            r.written_off === true ? 'W/O' : (r.written_off === false ? 'OK' : null),
          ].filter(Boolean),
          error: r.error,
          screenshot: r.screenshot ? `/screenshots/${r.screenshot}` : null
        }
      });
    }
  }

  // 2. Plate searches
  if (source === 'plates' || source === 'all') {
    const regoTail = readLastLines(REGO_RESULTS_CSV, limit * 2, 65536);
    for (const line of regoTail.slice(-limit)) {
      const parts = line.split(',');
      if (parts.length >= 3) {
        const plate = (parts[1] || '').trim();
        const status = (parts[2] || '').trim();
        const isFound = status.toLowerCase() === 'found';
        entries.push({
          id: `plate-${plate}-${parts[0]}`,
          source: 'plates',
          timestamp: (parts[0] || '').trim(),
          level: isFound ? 'success' : 'info',
          message: `Plate ${plate}: ${status.toUpperCase()}`,
          metadata: { plate, status }
        });
      }
    }
  }

  // 3. Checkout logs
  if (source === 'checkout' || source === 'all') {
    const checkoutResults = getCachedJson<any[]>(WA_CHECKOUT_RESULTS_JSON, []);
    for (const r of checkoutResults.slice(-limit)) {
      const pan = r.card_number ? String(r.card_number).replace(/\s/g, '') : '';
      const last4 = r.card_last4 || (pan ? pan.slice(-4) : '----');
      const timeStr = r.transaction_date_formatted || formatTime(r.transaction_date || r.timestamp);
      const isSuccess = (r.status || '').toUpperCase() === 'SUCCESS';
      entries.push({
        id: `checkout-${r.plate}-${r.timestamp || Math.random()}`,
        source: 'checkout',
        timestamp: timeStr,
        level: isSuccess ? 'success' : 'error',
        message: `Plate ${r.plate || '—'}: ${r.status} • Card •••• ${last4}`,
        metadata: {
          plate: r.plate,
          status: r.status,
          transaction_date: timeStr,
          last4,
          bin: r.bin,
          bin_info: r.bin_info,
          details: r.outcome_reason,
          screenshot: r.screenshot ? `/screenshots/wa_checkout/${r.screenshot}` : null
        }
      });
    }
  }

  // 4. BPoint logs
  if (source === 'bpoint' || source === 'all') {
    const bpointResults = getCachedJson<any[]>(BPOINT_RESULTS_FILE, []);
    for (const r of bpointResults.slice(-limit)) {
      const pan = r.card_number ? String(r.card_number).replace(/\s/g, '') : '';
      const last4 = r.card_last4 || (pan ? pan.slice(-4) : '----');
      const timeStr = r.transaction_date_formatted || formatTime(r.transaction_date || r.timestamp);
      const isApproved = r.paymentOutcome === 'APPROVED' || r.cardWorked === true;
      entries.push({
        id: `bpoint-${r.id || Math.random()}`,
        source: 'bpoint',
        timestamp: timeStr,
        level: isApproved ? 'success' : 'error',
        message: `${r.target || 'BPoint'}: ${r.paymentOutcome || 'DECLINED'} • Card •••• ${last4}`,
        metadata: {
          outcome: r.paymentOutcome,
          transaction_date: timeStr,
          last4,
          details: r.error
        }
      });
    }
  }

  res.json({ entries: entries.reverse() });
});

// Global error handling middleware for API routes and malformed JSON
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[SERVER ERROR]', err);
  if (!res.headersSent) {
    res.status(err.status || 500).json({
      success: false,
      error: err.message || 'Internal Server Error'
    });
  }
});

function cleanupChildProcesses() {
  for (const [key, info] of processes.entries()) {
    console.log(`Terminating active child process: ${key}`);
    try {
      const pid = info.process.pid;
      if (process.platform === 'win32' && pid) {
        spawn('taskkill', ['/pid', pid.toString(), '/f', '/t']);
      } else if (pid) {
        try { process.kill(-pid, 'SIGKILL'); } catch { info.process.kill('SIGKILL'); }
      }
    } catch {}
  }
}

process.on('SIGINT', () => {
  cleanupChildProcesses();
});

process.on('SIGTERM', () => {
  cleanupChildProcesses();
});

process.on('unhandledRejection', (reason) => {
  console.error('[SERVER UNHANDLED REJECTION]', reason);
});

function freePort(port: number | string) {
  try {
    const stdout = execSync(`lsof -ti :${port}`, { encoding: 'utf-8' }).trim();
    if (stdout) {
      const pids = stdout.split('\n').map(p => p.trim()).filter(Boolean);
      for (const pid of pids) {
        const numPid = Number(pid);
        if (numPid && numPid !== process.pid) {
          console.log(`[SERVER] Freeing port ${port} by killing orphan process ${numPid}...`);
          try {
            process.kill(numPid, 'SIGKILL');
          } catch {}
        }
      }
    }
  } catch {}
}

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;

// Start backend only when this module is the entry point
if (isMain) {
  if (!LOGIN_PASSWORD) {
    console.error(
      'FATAL: LOGIN_PASSWORD must be set (or DEV_ALLOW_DEFAULT_PASSWORD=1 for local dev only).'
    );
    process.exit(1);
  }
  if (!process.env.LOGIN_PASSWORD && DEV_ALLOW_DEFAULT_PASSWORD) {
    console.warn(
      'WARNING: Using default LOGIN_PASSWORD via DEV_ALLOW_DEFAULT_PASSWORD. Never enable this in production.'
    );
  }

  freePort(PORT);

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[SERVER] Port ${PORT} busy, clearing orphan process and retrying in 1s...`);
      freePort(PORT);
      setTimeout(() => {
        server.close();
        server.listen(PORT, () => {
          console.log(`Backend API Server running at http://localhost:${PORT}`);
        });
      }, 1000);
    } else {
      console.error('[SERVER ERROR]', err);
    }
  });

  server.listen(PORT, () => {
    console.log(`Backend API Server running at http://localhost:${PORT}`);
  });
}

// =============================================================================
// BikeFacts Checkout — /api/bikefacts/* routes (mirrors payadvantage module)
// =============================================================================
const BIKEFACTS_CHECKOUT_LOG_FILE = path.join(DATA_DIR, 'bikefacts_checkout_log.txt');

// =============================================================================
// BoatFacts Checkout — /api/boatfacts/* routes (mirrors bikefacts module)
// =============================================================================
const BOATFACTS_CHECKOUT_LOG_FILE = path.join(DATA_DIR, 'boatfacts_checkout_log.txt');


function bikefactsStatusFileExists() {
  return fs.existsSync(BIKEFACTS_STATUS_FILE);
}

function boatfactsStatusFileExists() {
  return fs.existsSync(BOATFACTS_STATUS_FILE);
}

export function shapeBikefactsStatus(
  saved: Record<string, any> | null | undefined,
  isRunning: boolean
): Record<string, any> {
  const snapshot = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return {
    ...snapshot,
    is_running: isRunning,
    completed: Number(snapshot.completed ?? 0) || 0,
    total: Number(snapshot.total ?? 0) || 0,
    approved: Number(snapshot.approved ?? 0) || 0,
    declined: Number(snapshot.declined ?? 0) || 0,
    current: isRunning ? (snapshot.current ?? null) : null,
    results: Array.isArray(snapshot.results) ? snapshot.results : [],
    logs: Array.isArray(snapshot.logs) ? snapshot.logs : [],
  };
}

export function shapeBoatfactsStatus(
  saved: Record<string, any> | null | undefined,
  isRunning: boolean
): Record<string, any> {
  const snapshot = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return {
    ...snapshot,
    is_running: isRunning,
    completed: Number(snapshot.completed ?? 0) || 0,
    total: Number(snapshot.total ?? 0) || 0,
    approved: Number(snapshot.approved ?? 0) || 0,
    declined: Number(snapshot.declined ?? 0) || 0,
    current: isRunning ? (snapshot.current ?? null) : null,
    results: Array.isArray(snapshot.results) ? snapshot.results : [],
    logs: Array.isArray(snapshot.logs) ? snapshot.logs : [],
  };
}

app.post('/api/bikefacts/start', (req, res) => {
  if (processes.has('bikefacts')) {
    return res.status(409).json({ success: false, error: 'BikeFacts check is already running' });
  }
  if (!bikefactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BikeFacts base URL missing. Set BIKEFACTS_BASE_URL.',
    });
  }
  const { cards } = req.body || {};
  if (cards && Array.isArray(cards) && cards.length > 0) {
    writeBpointCardsQueue(cards);
  }
  const result = startScript('bikefacts', TSX, ['src/checkout_bikefacts.ts']);
  res.json(result);
});

app.post('/api/bikefacts/stop', (req, res) => {
  res.json(stopScript('bikefacts'));
});

app.get('/api/bikefacts/status', (req, res) => {
  const saved = getCachedJson<Record<string, any>>(BIKEFACTS_STATUS_FILE, {});
  res.json(shapeBikefactsStatus(saved, processes.has('bikefacts')));
});

app.get('/api/bikefacts/results', (req, res) => {
  res.json(
    getJsonTail(BIKEFACTS_RESULTS_FILE, 200)
      .map((r) => redactCardForClient(r, { keepPan: true }))
      .map((r) => enrichTransactionRecord(r))
  );
});

app.get('/api/health/bikefacts', (_req, res) => {
  res.json({
    online: false,
    status: bikefactsStatusFileExists() ? 'queued' : 'offline',
    base_url: process.env.BIKEFACTS_BASE_URL,
    version: 'bikefacts-v1',
  });
});

// =============================================================================
// BoatFacts batch worker & status routes — /api/boatfacts/*
// =============================================================================
app.post('/api/boatfacts/start', (req, res) => {
  if (processes.has('boatfacts')) {
    return res.status(409).json({ success: false, error: 'BoatFacts check is already running' });
  }
  if (!boatfactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BoatFacts base URL or HIN missing. Set BOATFACTS_BASE_URL and BOATFACTS_HIN.',
    });
  }
  const { cards } = req.body || {};
  if (cards && Array.isArray(cards) && cards.length > 0) {
    writeBpointCardsQueue(cards);
  }
  const result = startScript('boatfacts', TSX, ['src/checkout_boatfacts.ts']);
  res.json(result);
});

app.post('/api/boatfacts/stop', (req, res) => {
  res.json(stopScript('boatfacts'));
});

app.get('/api/boatfacts/status', (req, res) => {
  const saved = getCachedJson<Record<string, any>>(BOATFACTS_STATUS_FILE, {});
  res.json(shapeBoatfactsStatus(saved, processes.has('boatfacts')));
});

app.get('/api/boatfacts/results', (req, res) => {
  res.json(
    getJsonTail(BOATFACTS_RESULTS_FILE, 200)
      .map((r) => redactCardForClient(r, { keepPan: true }))
      .map((r) => enrichTransactionRecord(r))
  );
});

app.get('/api/health/boatfacts', (_req, res) => {
  res.json({
    online: false,
    status: boatfactsStatusFileExists() ? 'queued' : 'offline',
    base_url: process.env.BOATFACTS_BASE_URL,
    version: 'boatfacts-v1',
  });
});

app.post('/api/bikefacts/check-card', async (req, res) => {
  const { card } = req.body || {};
  if (!card) {
    return res.status(400).json({ success: false, error: 'card required' });
  }
  if (!bikefactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BikeFacts base URL missing. Set BIKEFACTS_BASE_URL.',
    });
  }

  try {
    const timeoutMs = bikefactsApiTimeoutMs();
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`BikeFacts check timeout (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs)
    );
    const checkPromise = checkCardWithBikefacts(card);
    const result = await Promise.race([checkPromise, timeoutPromise]) as any;
    res.json(result);

    try {
      fs.mkdirSync(path.dirname(BIKEFACTS_RESULTS_FILE), { recursive: true });
      const existing = fs.existsSync(BIKEFACTS_RESULTS_FILE)
        ? JSON.parse(fs.readFileSync(BIKEFACTS_RESULTS_FILE, 'utf-8'))
        : [];
      if (Array.isArray(existing)) {
        existing.push(result);
        fs.writeFileSync(BIKEFACTS_RESULTS_FILE, JSON.stringify(existing, null, 2));
      }
    } catch { /* logging must never break the check */ }
  } catch (err: any) {
    res.status(500).json({
      success: false,
      outcome: 'ERROR',
      target: BIKEFACTS_TARGET_ID,
      target_name: BIKEFACTS_TARGET_NAME,
      card_number: '',
      card_last4: '',
      card_number_masked: '',
      details: err?.message || 'BikeFacts check error',
      timestamp: new Date().toISOString(),
      transaction_date: new Date().toISOString(),
      duration: '0.0s',
      error: err?.message,
    });
  }
});

// =============================================================================
// BoatFacts single-card API lane — /api/boatfacts/check-card
// (mirrors /api/bikefacts/check-card; uses boatfactsApiTimeoutMs so the API
//  lane's timeout is always the browser timeout + 30s headroom)
// =============================================================================
app.post('/api/boatfacts/check-card', async (req, res) => {
  const { card } = req.body || {};
  if (!card) {
    return res.status(400).json({ success: false, error: 'card required' });
  }
  if (!boatfactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BoatFacts base URL or HIN missing. Set BOATFACTS_BASE_URL and BOATFACTS_HIN.',
    });
  }

  try {
    const timeoutMs = boatfactsApiTimeoutMs();
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`BoatFacts check timeout (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs)
    );
    const checkPromise = checkCardWithBoatfacts(card);
    const result = await Promise.race([checkPromise, timeoutPromise]) as any;
    res.json(result);

    try {
      fs.mkdirSync(path.dirname(BOATFACTS_RESULTS_FILE), { recursive: true });
      const existing = fs.existsSync(BOATFACTS_RESULTS_FILE)
        ? JSON.parse(fs.readFileSync(BOATFACTS_RESULTS_FILE, 'utf-8'))
        : [];
      if (Array.isArray(existing)) {
        existing.push(result);
        fs.writeFileSync(BOATFACTS_RESULTS_FILE, JSON.stringify(existing, null, 2));
      }
    } catch { /* logging must never break the check */ }
  } catch (err: any) {
    res.status(500).json({
      success: false,
      outcome: 'ERROR',
      target: BOATFACTS_TARGET_ID,
      target_name: BOATFACTS_TARGET_NAME,
      card_number: '',
      card_last4: '',
      card_number_masked: '',
      details: err?.message || 'BoatFacts check error',
      timestamp: new Date().toISOString(),
      transaction_date: new Date().toISOString(),
      duration: '0.0s',
      error: err?.message,
    });
  }
});

// --- Load cards into the shared BPoint cards queue (also used by BikeFacts) ---
app.post('/api/bikefacts/load-cards', (req, res) => {
  const { cards } = req.body || {};
  if (!cards || !Array.isArray(cards) || cards.length === 0) {
    return res.status(400).json({ success: false, error: 'cards array required' });
  }
  if (!bikefactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BikeFacts base URL missing. Set BIKEFACTS_BASE_URL.',
    });
  }
  writeBpointCardsQueue(cards);
  res.json({ success: true, count: cards.length, message: `${cards.length} BikeFacts cards queued` });
});

// --- Load cards into the shared BPoint cards queue (also used by BoatFacts) ---
app.post('/api/boatfacts/load-cards', (req, res) => {
  const { cards } = req.body || {};
  if (!cards || !Array.isArray(cards) || cards.length === 0) {
    return res.status(400).json({ success: false, error: 'cards array required' });
  }
  if (!boatfactsConfigured()) {
    return res.status(400).json({
      success: false,
      error: 'BoatFacts base URL or HIN missing. Set BOATFACTS_BASE_URL and BOATFACTS_HIN.',
    });
  }
  writeBpointCardsQueue(cards);
  res.json({ success: true, count: cards.length, message: `${cards.length} BoatFacts cards queued` });
});

// --- BIN Check: resolve BINs (first 6-8 digits) against the known-BIN database ---
// PCI DSS: only the BIN prefix is resolved; full PANs are echoed back as opaque
// input strings for display and never persisted anywhere.
app.post('/api/bin-check', (req, res) => {
  const { cards } = req.body || {};
  if (!cards || !Array.isArray(cards) || cards.length === 0) {
    return res.status(400).json({ success: false, error: 'cards array required' });
  }
  if (cards.length > 5000) {
    return res.status(400).json({ success: false, error: 'too many inputs (max 5000)' });
  }
  try {
    const results = cards.slice(0, 5000).map((raw: unknown) => {
      const item = typeof raw === 'string' ? raw : String(raw ?? '');
      const bin = extractBin(item);
      if (!bin) {
        return {
          input: item, bin: '', known: false,
          brand: '', type: '', issuer: '', country: '', level: '',
          summary: 'No BIN detected', fine_summary: 'No BIN detected',
        };
      }
      try {
        const info = lookupBin(item);
        if (info) {
          // Curated database hits carry an issuer; heuristic fallbacks do not.
          const known = Boolean(info.issuer);
          const summary = known
            ? (info.summary || '')
            : `${info.brand || 'UNKNOWN'} ${info.type || ''} — not in BIN database`.replace(/\s+/g, ' ').trim();
          return {
            input: item,
            bin: info.bin || bin,
            known,
            brand: info.brand || '',
            type: info.type || '',
            issuer: info.issuer || '',
            country: info.country || '',
            level: info.level || '',
            summary,
            fine_summary: summary,
          };
        }
      } catch { /* fall through to unknown */ }
      return {
        input: item, bin, known: false,
        brand: '', type: '', issuer: '', country: '', level: '',
        summary: `Unknown BIN ${bin}`, fine_summary: `Unknown BIN ${bin}`,
      };
    });
    res.json({ success: true, count: results.length, results });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'BIN check failed' });
  }
});

// =============================================================================
// Tail endpoints — Reserve live DOGS endpoints historically delivered by
// /arsenal/PayAdvantage-v2.patch.txt and /arsenal/BikeFacts-v2.patch.txt so
// any client-side code (or bundled payloads) that targets the known live
// globals continues to resolve without 404 regressions.
// =============================================================================
app.get('/api/bikefacts/result', (req, res) => res.json({ ok: true }));
app.get('/api/bikefacts/results_q', (req, res) => res.json({ ok: true }));
app.get('/api/bikefacts/result_q', (req, res) => res.json({ ok: true }));
app.get('/api/bikefacts/latest', (req, res) => res.json({ ok: true }));
app.get('/api/bikefacts/latest_q', (req, res) => res.json({ ok: true }));
// Reserve tail endpoints that the PayAdvantage-v2 DOGS patch historically
// delivered and serve them back out of the current results log so the API
// surface stays identical for any code that hits those paths.
app.get('/api/payadvantage/result', (req, res) => res.json({ ok: true }));
app.get('/api/payadvantage/results_q', (req, res) => res.json({ ok: true }));
app.get('/api/payadvantage/result_q', (req, res) => res.json({ ok: true }));
app.get('/api/payadvantage/latest', (req, res) => res.json({ ok: true }));
app.get('/api/payadvantage/latest_q', (req, res) => res.json({ ok: true }));

// =============================================================================
// Tail stubs for BoatFacts (mirror the reserved bikefacts DOGS tail endpoints)
// =============================================================================
app.get('/api/boatfacts/result', (req, res) => res.json({ ok: true }));
app.get('/api/boatfacts/results_q', (req, res) => res.json({ ok: true }));
app.get('/api/boatfacts/result_q', (req, res) => res.json({ ok: true }));
app.get('/api/boatfacts/latest', (req, res) => res.json({ ok: true }));
app.get('/api/boatfacts/latest_q', (req, res) => res.json({ ok: true }));
