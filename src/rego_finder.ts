/**
 * WA Rego Plate Finder (TypeScript port of ppsr/rego_finder.py)
 *
 * Scans sequential WA plates on Transport WA account lookup, records hits
 * (payment due) to results/wa_scanner/wa_hits.txt for checkout.ts consumption.
 *
 * CLI:
 *   npx tsx src/rego_finder.ts --start [--plate 1AAA000] [--workers 5]
 *   npx tsx src/rego_finder.ts --start --max-hits 3 --workers 3
 *
 * Env:
 *   REGO_WORKERS, REGO_START_PLATE, REGO_MAX_HITS, REGO_MAX_PLATES, REGO_HEADLESS
 */
import type { Browser, BrowserContext, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { launchStealthBrowser } from './browser.js';
import { addPlates, normalizePlate } from './plate_store.js';

// ── Paths (absolute via import.meta — cwd-independent) ──────────────────────
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const ppsrDir = path.join(rootDir, 'ppsr');
const dataDir = path.join(rootDir, 'data');
const resultsPpsrDir = path.join(rootDir, 'results', 'ppsr');
const scannerResultsDir = path.join(rootDir, 'results', 'wa_scanner');
const hitsCsvFile = path.join(resultsPpsrDir, 'results.csv');
const progressFile = path.join(ppsrDir, 'wa_progress.txt');
const waHitsFile = path.join(scannerResultsDir, 'wa_hits.txt');
const statusFile = path.join(dataDir, 'rego_status.json');
const pendingPaymentFile = path.join(dataDir, 'wa_pending_payment.json');
const logsDir = path.join(rootDir, 'logs');
if (!fs.existsSync(logsDir)) {
  try { fs.mkdirSync(logsDir, { recursive: true }); } catch {}
}
const logFile = path.join(logsDir, 'rego_finder.log');

const DEDUP_WINDOW_MS = 3600 * 1000;
const START_INDEX = 0x1abb011;
const LOOKUP_URL = 'https://online.transport.wa.gov.au/webExternal/accountlookup/';

const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
];
const VIEWPORT_POOL = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
];

const ERROR_INDICATORS = [
  'no records found',
  'no record found',
  'no account',
  'not found',
  'no results',
  'unable to find',
  'does not exist',
  'invalid plate',
  'invalid input',
  'please enter a valid',
  'no matching',
  'could not be found',
  'cannot find any vehicle information',
  'no payments currently required',
  'there are no payments currently required',
  'enter identification details',
];

const POSITIVE_INDICATORS = [
  'your account details',
  'account number',
  'proceed to confirmation',
  'proceed to payment',
  'payment due',
  'amount due',
];

// ── Ensure dirs ─────────────────────────────────────────────────────────────
for (const d of [resultsPpsrDir, scannerResultsDir, dataDir, ppsrDir]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

// ── CLI helpers ─────────────────────────────────────────────────────────────
function parseArg(flag: string): string {
  const prefixed = process.argv.find(a => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.split('=').slice(1).join('=');
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('-')) {
    return process.argv[idx + 1];
  }
  return '';
}

function parseIntArg(flag: string, fallback: number): number {
  const raw = parseArg(flag);
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// ── State ───────────────────────────────────────────────────────────────────
export interface WorkerStatus {
  plate: string;
  status: string;
  progress: number;
  checked: number;
}

export interface RegoFinderState {
  isRunning: boolean;
  hitsCount: number;
  currentDelay: number;
  numWorkers: number;
  platesChecked: number;
  currentPlate: string;
  startTime: number | null;
  workers: Record<number, WorkerStatus>;
  latencyHistory: number[];
  dedupSet: Map<string, number>;
  stopRequested: boolean;
}

export const state: RegoFinderState = {
  isRunning: false,
  hitsCount: 0,
  currentDelay: 3.0,
  numWorkers: 5,
  platesChecked: 0,
  currentPlate: 'N/A',
  startTime: null,
  workers: {},
  latencyHistory: [],
  dedupSet: new Map(),
  stopRequested: false,
};

// ── Logging ─────────────────────────────────────────────────────────────────
const MAX_LOG_SIZE = 5 * 1024 * 1024;
function rotateLogIfNeeded() {
  try {
    if (fs.existsSync(logFile)) {
      const size = fs.statSync(logFile).size;
      if (size >= MAX_LOG_SIZE) {
        const backup2 = `${logFile}.2`;
        const backup1 = `${logFile}.1`;
        if (fs.existsSync(backup1)) fs.renameSync(backup1, backup2);
        fs.renameSync(logFile, backup1);
      }
    }
  } catch {}
}

function log(msg: string, level: 'info' | 'error' | 'hit' = 'info') {
  const line = `${new Date().toISOString()} - ${level.toUpperCase()} - ${msg}`;
  rotateLogIfNeeded();
  try { fs.appendFileSync(logFile, line + '\n'); } catch {}
  if (level === 'hit') {
    console.log(`\x1b[32m[REGO] ${msg}\x1b[0m`);
  } else if (level === 'error') {
    console.error(`\x1b[31m[REGO] ${msg}\x1b[0m`);
  } else {
    console.log(`[REGO] ${msg}`);
  }
}

// ── Plate manager (matches Python PlateManager) ─────────────────────────────
export function plateToIndex(plate: string): number {
  const p = plate.toUpperCase().trim();
  if (!p.startsWith('1') || p.length !== 7) {
    throw new Error('Invalid plate format. Must be 1AAA000 format.');
  }
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const c1 = p[1], c2 = p[2], c3 = p[3];
  const digits = p.slice(4);
  const n = letters.indexOf(c1) * 676 + letters.indexOf(c2) * 26 + letters.indexOf(c3);
  if (letters.indexOf(c1) < 0 || letters.indexOf(c2) < 0 || letters.indexOf(c3) < 0) {
    throw new Error('Invalid plate letters.');
  }
  return n * 1000 + parseInt(digits, 10);
}

export function indexToPlate(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const n = Math.floor(index / 1000);
  const suffix = index % 1000;
  const l1 = letters[Math.floor(n / 676) % 26];
  const l2 = letters[Math.floor(n / 26) % 26];
  const l3 = letters[n % 26];
  return `1${l1}${l2}${l3}${suffix.toString().padStart(3, '0')}`;
}

class PlateManager {
  private index: number;
  private lock: Promise<void> = Promise.resolve();

  constructor() {
    if (fs.existsSync(progressFile)) {
      const raw = fs.readFileSync(progressFile, 'utf8').trim();
      const n = parseInt(raw, 10);
      this.index = Number.isFinite(n) ? n : START_INDEX;
    } else {
      this.index = START_INDEX;
      fs.writeFileSync(progressFile, String(this.index));
    }
  }

  get currentIndex(): number {
    return this.index;
  }

  async getNext(): Promise<string> {
    let release!: () => void;
    const prev = this.lock;
    this.lock = new Promise<void>(r => { release = r; });
    await prev;
    try {
      this.index += 1;
      fs.writeFileSync(progressFile, String(this.index));
      return indexToPlate(this.index);
    } finally {
      release();
    }
  }
}

// ── Semaphore ───────────────────────────────────────────────────────────────
class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private max: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>(resolve => this.waiters.push(resolve));
    this.active++;
  }
  release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }
}

// ── Pending queue / status ──────────────────────────────────────────────────
function cleanupDedupSet() {
  const now = Date.now();
  for (const [p, ts] of state.dedupSet) {
    if (now - ts > DEDUP_WINDOW_MS) state.dedupSet.delete(p);
  }
}

function readPendingQueue(): any[] {
  if (!fs.existsSync(pendingPaymentFile)) return [];
  try {
    const q = JSON.parse(fs.readFileSync(pendingPaymentFile, 'utf8'));
    return Array.isArray(q) ? q : [];
  } catch {
    return [];
  }
}

function addToPendingQueue(plate: string, status: string, extraInfo = ''): boolean {
  cleanupDedupSet();
  if (state.dedupSet.has(plate)) {
    log(`Dedup skip: ${plate} already queued within window`);
    return false;
  }
  state.dedupSet.set(plate, Date.now());
  const queue = readPendingQueue();
  queue.push({
    plate,
    status,
    extra_info: extraInfo,
    timestamp: new Date().toISOString(),
    queued_at: Date.now() / 1000,
  });
  try {
    fs.writeFileSync(pendingPaymentFile, JSON.stringify(queue, null, 2));
  } catch (e: any) {
    log(`Failed to write pending queue: ${e.message}`, 'error');
  }
  log(`Added to pending queue: ${plate} (${status})`);
  return true;
}

function plateAlreadyInHits(plate: string): boolean {
  try {
    if (!fs.existsSync(waHitsFile)) return false;
    const existing = fs.readFileSync(waHitsFile, 'utf8').trim().split('\n').filter(Boolean);
    return existing.includes(plate);
  } catch {
    return false;
  }
}

function recordHit(plate: string) {
  state.hitsCount += 1;
  const plateId = normalizePlate(plate) || plate;
  const csvLine = `${new Date().toISOString()},${plateId},Found\n`;
  fs.appendFileSync(hitsCsvFile, csvLine);
  // Central plate store: dedupe + append to live queue + sync wa_hits.txt
  try {
    const r = addPlates([plateId], { source: 'rego' });
    if (r.skipped.includes(plateId)) {
      log(`HIT deduped in plate store: ${plateId}`);
    }
  } catch (e: any) {
    if (!plateAlreadyInHits(plateId)) {
      fs.appendFileSync(waHitsFile, plateId + '\n');
    }
    log(`plate_store write failed, used legacy hits file: ${e?.message || e}`, 'error');
  }
  addToPendingQueue(plateId, 'Found', 'Payment required - vehicle found');
  log(`HIT: ${plateId} (payment due confirmed)`, 'hit');
}

export function buildStatusDict() {
  const elapsed = state.startTime ? (Date.now() - state.startTime) / 1000 : 0;
  const rate = elapsed > 0 ? state.platesChecked / elapsed : 0;
  const avgLatency =
    state.latencyHistory.length > 0
      ? state.latencyHistory.reduce((a, b) => a + b, 0) / state.latencyHistory.length
      : 0;
  const remaining = Math.max(0, 10000 - state.platesChecked);
  const etaSeconds = rate > 0 ? remaining / rate : 0;
  return {
    is_running: state.isRunning,
    hits_count: state.hitsCount,
    current_delay: state.currentDelay,
    workers: state.workers,
    plates_checked: state.platesChecked,
    current_plate: state.currentPlate,
    elapsed_seconds: Math.round(elapsed * 10) / 10,
    rate_per_min: Math.round(rate * 60 * 10) / 10,
    num_workers: state.numWorkers,
    avg_latency: Math.round(avgLatency * 100) / 100,
    eta_seconds: Math.round(etaSeconds),
    pending_queue_size: state.dedupSet.size,
    timestamp: new Date().toISOString(),
  };
}

function writeStatusFile() {
  try {
    fs.writeFileSync(statusFile, JSON.stringify(buildStatusDict()));
  } catch (e: any) {
    log(`Failed to write status file: ${e.message}`, 'error');
  }
}

// ── Hit detection (aligned with rego_finder.py) ─────────────────────────────
async function evaluateLookupResult(page: Page): Promise<{
  isHit: boolean;
  reason: string;
}> {
  const content = (await page.content()).toLowerCase();
  let feedbackText = '';
  try {
    const feedbackEl = page.locator('.feedbackPanelERROR span');
    if ((await feedbackEl.count()) > 0) {
      const texts = await feedbackEl.allInnerTexts();
      feedbackText = texts.join(' ').toLowerCase().trim();
    }
  } catch {}

  let isError = !!feedbackText;
  for (const ind of ERROR_INDICATORS) {
    if (content.includes(ind)) {
      isError = true;
      break;
    }
  }

  const hasPositive = POSITIVE_INDICATORS.some(ind => content.includes(ind));
  let hasProceedButton = false;
  try {
    hasProceedButton =
      (await page.locator(
        'input[type="submit"][value*="Proceed"], input[type="submit"][value*="Continue"], button:has-text("Proceed"), button:has-text("Continue")'
      ).count()) > 0;
  } catch {}

  const isHit = !isError && !feedbackText && (hasPositive || hasProceedButton);
  if (isHit) return { isHit: true, reason: 'payment due confirmed' };
  if (content.includes('no payments currently required') || content.includes('there are no payments currently required')) {
    return { isHit: false, reason: 'active (no payment due)' };
  }
  if (content.includes('cannot find any vehicle information')) {
    return { isHit: false, reason: 'not found' };
  }
  if (isError || feedbackText) {
    return { isHit: false, reason: feedbackText || 'error/invalid' };
  }
  return { isHit: false, reason: 'no payment confirmation' };
}

// ── Worker ──────────────────────────────────────────────────────────────────
async function runWorker(
  workerId: number,
  browser: Browser,
  manager: PlateManager,
  semaphore: Semaphore,
  limits: { maxHits: number; maxPlates: number }
) {
  while (state.isRunning && !state.stopRequested) {
    if (limits.maxHits > 0 && state.hitsCount >= limits.maxHits) {
      state.stopRequested = true;
      break;
    }
    if (limits.maxPlates > 0 && state.platesChecked >= limits.maxPlates) {
      state.stopRequested = true;
      break;
    }

    const plate = await manager.getNext();
    state.platesChecked += 1;
    const checked = state.platesChecked;
    state.currentPlate = plate;
    state.workers[workerId] = {
      plate,
      status: 'Checking...',
      progress: 0,
      checked,
    };

    await semaphore.acquire();
    if (!state.isRunning || state.stopRequested) {
      semaphore.release();
      break;
    }

    let context: BrowserContext | null = null;
    const tStart = Date.now();
    try {
      const ua = UA_POOL[workerId % UA_POOL.length];
      const vp = VIEWPORT_POOL[workerId % VIEWPORT_POOL.length];
      context = await browser.newContext({
        userAgent: ua,
        viewport: vp,
        locale: 'en-AU',
        timezoneId: 'Australia/Sydney',
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();

      await page.goto(LOOKUP_URL, { waitUntil: 'domcontentloaded', timeout: 25000 });
      const pageLatency = (Date.now() - tStart) / 1000;
      state.latencyHistory.push(pageLatency);
      if (state.latencyHistory.length > 50) {
        state.latencyHistory = state.latencyHistory.slice(-50);
      }

      const avgLatency =
        state.latencyHistory.reduce((a, b) => a + b, 0) / state.latencyHistory.length;
      if (avgLatency > 10.0) {
        state.currentDelay = Math.min(8.0, state.currentDelay + 0.3);
      } else if (avgLatency < 3.0) {
        state.currentDelay = Math.max(1.5, state.currentDelay - 0.05);
      }

      const plateInput = page.locator('input[name="plateTextField"]');
      await plateInput.waitFor({ state: 'visible', timeout: 10000 });
      await plateInput.fill(plate);

      let searchBtn = page.locator('input[type="submit"][value="Search"]');
      if ((await searchBtn.count()) === 0) {
        searchBtn = page.locator('input[name="lookupButton"]');
      }
      if ((await searchBtn.count()) === 0) {
        throw new Error('Search button not found on page.');
      }
      await searchBtn.first().click({ timeout: 5000 });
      await page.waitForTimeout(3000);
      try {
        await page.waitForLoadState('networkidle', { timeout: 5000 });
      } catch {}

      const result = await evaluateLookupResult(page);
      if (result.isHit) {
        if (plateAlreadyInHits(plate)) {
          log(`HIT deduped: ${plate} already in wa_hits.txt`);
          state.workers[workerId].status = 'Deduped';
        } else {
          state.workers[workerId].status = 'HIT!';
          recordHit(plate);
          state.currentDelay = Math.max(1.5, state.currentDelay - 0.1);
        }
      } else {
        state.workers[workerId].status = 'Checked';
        // Only log non-hit at debug density — avoid flooding; sample every 25
        if (checked % 25 === 0) {
          log(`W${workerId} ${plate}: ${result.reason} (checked=${checked})`);
        }
      }
    } catch (e: any) {
      const errStr = String(e?.message || e).toLowerCase();
      if (
        state.stopRequested &&
        (errStr.includes('closed') || errStr.includes('aborted') || errStr.includes('target'))
      ) {
        state.workers[workerId] = { ...state.workers[workerId], status: 'Stopped' };
      } else {
        log(`Worker ${workerId} failed on ${plate}: ${e?.message || e}`, 'error');
        state.workers[workerId] = {
          plate,
          status: 'Error',
          progress: 0,
          checked,
        };
        state.currentDelay = Math.min(10.0, state.currentDelay + 0.5);
        await new Promise(r => setTimeout(r, 5000));
      }
    } finally {
      if (context) {
        try { await context.close(); } catch {}
      }
      semaphore.release();
    }

    await new Promise(r => setTimeout(r, state.currentDelay * 1000));
  }

  if (state.workers[workerId]) {
    state.workers[workerId].status = 'Stopped';
  }
}

// ── Public API ──────────────────────────────────────────────────────────────
export interface FinderOptions {
  startPlate?: string;
  numWorkers?: number;
  maxHits?: number;
  maxPlates?: number;
  headless?: boolean;
}

export async function runRegoFinder(options: FinderOptions = {}): Promise<{
  platesChecked: number;
  hitsCount: number;
}> {
  if (state.isRunning) {
    throw new Error('Rego finder is already running');
  }

  const numWorkers = options.numWorkers ?? state.numWorkers;
  const maxHits = options.maxHits ?? 0;
  const maxPlates = options.maxPlates ?? 0;
  const headless = options.headless !== false;

  if (options.startPlate) {
    const newIndex = plateToIndex(options.startPlate);
    // Subtract 1 because PlateManager adds 1 on getNext (matches Python)
    fs.writeFileSync(progressFile, String(Math.max(0, newIndex - 1)));
  }

  state.numWorkers = numWorkers;
  state.isRunning = true;
  state.stopRequested = false;
  state.hitsCount = 0;
  state.platesChecked = 0;
  state.currentDelay = 3.0;
  state.startTime = Date.now();
  state.latencyHistory = [];
  state.workers = {};
  for (let i = 0; i < numWorkers; i++) {
    state.workers[i] = { plate: 'N/A', status: 'Idle', progress: 0, checked: 0 };
  }

  const manager = new PlateManager();
  const semaphore = new Semaphore(Math.min(5, numWorkers));

  log(
    `Starting with ${numWorkers} workers, start plate index: ${manager.currentIndex}` +
      (maxHits ? `, max-hits=${maxHits}` : '') +
      (maxPlates ? `, max-plates=${maxPlates}` : '')
  );
  writeStatusFile();

  const { browser } = await launchStealthBrowser({ proxy: false, headless });

  const onSignal = () => {
    log('Stop signal received, shutting down workers...');
    state.stopRequested = true;
    state.isRunning = false;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const statusInterval = setInterval(() => {
    if (!state.isRunning) return;
    writeStatusFile();
    const elapsed = state.startTime ? (Date.now() - state.startTime) / 1000 : 0;
    const rate = elapsed > 0 ? state.platesChecked / elapsed : 0;
    console.log(
      `[REGO] Checked: ${state.platesChecked} | Hits: ${state.hitsCount} | Rate: ${(rate * 60).toFixed(1)}/min | Delay: ${state.currentDelay.toFixed(1)}s | Current: ${state.currentPlate}`
    );
    if (maxHits > 0 && state.hitsCount >= maxHits) state.stopRequested = true;
    if (maxPlates > 0 && state.platesChecked >= maxPlates) state.stopRequested = true;
  }, 1000);

  try {
    const tasks = Array.from({ length: numWorkers }, (_, i) =>
      runWorker(i, browser, manager, semaphore, { maxHits, maxPlates })
    );
    await Promise.all(tasks);
  } finally {
    clearInterval(statusInterval);
    try { await browser.close(); } catch {}
    state.isRunning = false;
    writeStatusFile();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    log(`Stopped. Total checked: ${state.platesChecked}, Total hits: ${state.hitsCount}`);
  }

  return { platesChecked: state.platesChecked, hitsCount: state.hitsCount };
}

export function stopRegoFinder() {
  state.stopRequested = true;
  state.isRunning = false;
}

export function getWaHitsCount(): number {
  if (!fs.existsSync(waHitsFile)) return 0;
  return fs.readFileSync(waHitsFile, 'utf8').trim().split('\n').filter(l => l.trim()).length;
}

// ── Main ────────────────────────────────────────────────────────────────────
const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;

if (isMain) {
  const wantsStart =
    process.argv.includes('--start') ||
    process.argv.includes('--plate') ||
    process.argv.includes('--workers') ||
    process.argv.includes('--max-hits') ||
    process.argv.includes('--max-plates') ||
    !!process.env.REGO_START;

  if (!wantsStart && process.argv.includes('--help')) {
    console.log(`WA Rego Plate Finder

Usage:
  npx tsx src/rego_finder.ts --start [--plate 1AAA000] [--workers 5]
  npx tsx src/rego_finder.ts --start --max-hits 3 --max-plates 500

Options:
  --start              Start scanning
  --plate 1AAA000      Starting plate (1LLLNNN)
  --workers N          Concurrent workers (default 5)
  --max-hits N         Stop after N hits (0 = unlimited)
  --max-plates N       Stop after N plates checked (0 = unlimited)

Env:
  REGO_WORKERS, REGO_START_PLATE, REGO_MAX_HITS, REGO_MAX_PLATES, REGO_HEADLESS
`);
    process.exit(0);
  }

  if (!wantsStart) {
    console.log('Pass --start (or --help). Example: npx tsx src/rego_finder.ts --start --workers 5');
    process.exit(1);
  }

  const startPlate =
    parseArg('--plate') || process.env.REGO_START_PLATE || undefined;
  const numWorkers = parseIntArg(
    '--workers',
    parseInt(process.env.REGO_WORKERS || '5', 10) || 5
  );
  const maxHits = parseIntArg(
    '--max-hits',
    parseInt(process.env.REGO_MAX_HITS || '0', 10) || 0
  );
  const maxPlates = parseIntArg(
    '--max-plates',
    parseInt(process.env.REGO_MAX_PLATES || '0', 10) || 0
  );
  const headless = process.env.REGO_HEADLESS !== 'false';

  runRegoFinder({ startPlate, numWorkers, maxHits, maxPlates, headless })
    .then(r => {
      console.log(`[REGO] Done. checked=${r.platesChecked} hits=${r.hitsCount}`);
      process.exit(0);
    })
    .catch(e => {
      console.error(`[REGO] Fatal: ${e?.message || e}`);
      process.exit(1);
    });
}
