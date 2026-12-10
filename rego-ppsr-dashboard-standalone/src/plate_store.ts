/**
 * Central plate number storage: store, organise, and remove plates.
 *
 * Source of truth: data/plate_store.json
 * Live checkout queue mirror: results/wa_scanner/wa_hits.txt (consumed by checkout.ts)
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const dataDir = path.join(rootDir, 'data');
const scannerResultsDir = path.join(rootDir, 'results', 'wa_scanner');

export const plateStoreFile = path.join(dataDir, 'plate_store.json');
export const waHitsFile = path.join(scannerResultsDir, 'wa_hits.txt');

export type PlateStatus =
  | 'queued'
  | 'processing'
  | 'success'
  | 'failed'
  | 'no_payment'
  | 'removed';

export type PlateSource = 'rego' | 'manual' | 'history' | 'retest' | 'import' | 'unknown';

export interface PlateRecord {
  plate: string;
  status: PlateStatus;
  source: PlateSource;
  added_at: string;
  updated_at: string;
  last_outcome?: string;
  attempts: number;
  notes?: string;
}

export interface PlateStore {
  version: 1;
  updated_at: string;
  /** Ordered live checkout queue (plates ready to process). */
  queue: string[];
  /** All known plates keyed by normalised plate id. */
  plates: Record<string, PlateRecord>;
}

const ACTIVE_QUEUE_STATUSES: PlateStatus[] = ['queued', 'processing'];
const EXCLUDE_FROM_AUTO_QUEUE: PlateStatus[] = ['success', 'no_payment', 'removed'];

function nowIso(): string {
  return new Date().toISOString();
}

/** Normalise WA plate: trim, upper, strip non-alnum. */
export function normalizePlate(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function emptyStore(): PlateStore {
  return {
    version: 1,
    updated_at: nowIso(),
    queue: [],
    plates: {},
  };
}

function ensureDirs(): void {
  for (const d of [dataDir, scannerResultsDir]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

/** Atomic-ish write. */
function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDirs();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, filePath);
}

/** Sync ordered queue to wa_hits.txt for checkout consumers. */
export function syncHitsFile(queue: string[]): void {
  ensureDirs();
  const text = queue.length ? queue.join('\n') + '\n' : '';
  fs.writeFileSync(waHitsFile, text);
}

function migrateFromLegacyHits(): PlateStore {
  const store = emptyStore();
  const ts = nowIso();

  // Prefer scanner hits file (live queue)
  let lines: string[] = [];
  if (fs.existsSync(waHitsFile)) {
    lines = fs
      .readFileSync(waHitsFile, 'utf8')
      .split('\n')
      .map((l) => normalizePlate(l))
      .filter(Boolean);
  }
  // Also seed from data/wa_hits.txt if present
  const legacyDataHits = path.join(dataDir, 'wa_hits.txt');
  if (fs.existsSync(legacyDataHits)) {
    const extra = fs
      .readFileSync(legacyDataHits, 'utf8')
      .split('\n')
      .map((l) => normalizePlate(l))
      .filter(Boolean);
    for (const p of extra) {
      if (!lines.includes(p)) lines.push(p);
    }
  }

  const seen = new Set<string>();
  for (const plate of lines) {
    if (seen.has(plate)) continue;
    seen.add(plate);
    store.queue.push(plate);
    store.plates[plate] = {
      plate,
      status: 'queued',
      source: 'import',
      added_at: ts,
      updated_at: ts,
      attempts: 0,
    };
  }

  // Import no_payment archive if present
  const noPayCsv = path.join(scannerResultsDir, 'no_payment_required.csv');
  if (fs.existsSync(noPayCsv)) {
    try {
      const rows = fs.readFileSync(noPayCsv, 'utf8').split('\n').filter(Boolean);
      for (const row of rows.slice(-500)) {
        const parts = row.split(',');
        // formats: ts,plate,status  or plate only
        const plate = normalizePlate(parts.length >= 2 ? parts[1] : parts[0]);
        if (!plate) continue;
        if (!store.plates[plate]) {
          store.plates[plate] = {
            plate,
            status: 'no_payment',
            source: 'import',
            added_at: ts,
            updated_at: ts,
            attempts: 0,
            last_outcome: 'No payments currently required',
          };
        } else if (store.plates[plate].status === 'queued') {
          // Keep in history as no_pay but leave queue until organise runs
          store.plates[plate].last_outcome = store.plates[plate].last_outcome || 'Imported no-pay history';
        }
      }
    } catch {}
  }

  return store;
}

/** In-memory cache: re-parse plate_store.json only when mtime changes. */
let storeCache: { mtimeMs: number; store: PlateStore } | null = null;

function rememberStore(store: PlateStore, mtimeMs?: number): PlateStore {
  let mt = mtimeMs;
  if (mt === undefined) {
    try {
      mt = fs.statSync(plateStoreFile).mtimeMs;
    } catch {
      mt = Date.now();
    }
  }
  storeCache = { mtimeMs: mt, store };
  return store;
}

export function loadStore(): PlateStore {
  ensureDirs();
  if (!fs.existsSync(plateStoreFile)) {
    const migrated = migrateFromLegacyHits();
    saveStore(migrated);
    return migrated;
  }
  try {
    const stats = fs.statSync(plateStoreFile);
    if (storeCache && storeCache.mtimeMs === stats.mtimeMs) {
      return storeCache.store;
    }
    const raw = JSON.parse(fs.readFileSync(plateStoreFile, 'utf8'));
    if (!raw || typeof raw !== 'object') return migrateFromLegacyHits();
    const store: PlateStore = {
      version: 1,
      updated_at: raw.updated_at || nowIso(),
      queue: Array.isArray(raw.queue)
        ? raw.queue.map((p: string) => normalizePlate(p)).filter(Boolean)
        : [],
      plates: raw.plates && typeof raw.plates === 'object' ? raw.plates : {},
    };
    // Dedup queue while preserving order
    const seen = new Set<string>();
    store.queue = store.queue.filter((p) => {
      if (seen.has(p)) return false;
      seen.add(p);
      return true;
    });
    // Ensure every queued plate has a record
    for (const p of store.queue) {
      if (!store.plates[p]) {
        store.plates[p] = {
          plate: p,
          status: 'queued',
          source: 'unknown',
          added_at: nowIso(),
          updated_at: nowIso(),
          attempts: 0,
        };
      }
    }
    return rememberStore(store, stats.mtimeMs);
  } catch {
    storeCache = null;
    return migrateFromLegacyHits();
  }
}

export function saveStore(store: PlateStore): void {
  store.updated_at = nowIso();
  store.version = 1;
  // Keep queue clean
  const seen = new Set<string>();
  store.queue = store.queue
    .map((p) => normalizePlate(p))
    .filter((p) => {
      if (!p || seen.has(p)) return false;
      seen.add(p);
      return true;
    });
  writeJsonAtomic(plateStoreFile, store);
  syncHitsFile(store.queue);
  rememberStore(store);
}

/** Current ordered live queue. */
export function getQueue(): string[] {
  return [...loadStore().queue];
}

/** Replace live queue (used by checkout start / load-from-history / retest). */
export function setQueue(
  plates: string[],
  opts: { source?: PlateSource; markQueued?: boolean } = {}
): string[] {
  const store = loadStore();
  const source = opts.source || 'manual';
  const markQueued = opts.markQueued !== false;
  const ts = nowIso();
  const next: string[] = [];
  const seen = new Set<string>();

  for (const raw of plates) {
    const plate = normalizePlate(raw);
    if (!plate || seen.has(plate)) continue;
    seen.add(plate);
    const existing = store.plates[plate];
    // Skip soft-removed plates unless caller re-adds via addPlates
    if (existing?.status === 'removed') continue;

    next.push(plate);
    if (!existing) {
      store.plates[plate] = {
        plate,
        status: 'queued',
        source,
        added_at: ts,
        updated_at: ts,
        attempts: 0,
      };
    } else if (markQueued) {
      existing.status = 'queued';
      existing.updated_at = ts;
      existing.source = source;
    }
  }

  store.queue = next;
  if (markQueued) {
    for (const p of store.queue) {
      if (store.plates[p]) {
        store.plates[p].status = 'queued';
        store.plates[p].updated_at = ts;
      }
    }
  }
  saveStore(store);
  return [...store.queue];
}

/** Append plates to queue (deduped). */
export function addPlates(
  plates: string[],
  opts: { source?: PlateSource; toFront?: boolean } = {}
): { added: string[]; skipped: string[]; queue: string[] } {
  const store = loadStore();
  const source = opts.source || 'manual';
  const ts = nowIso();
  const added: string[] = [];
  const skipped: string[] = [];
  const toAdd: string[] = [];

  const batchSeen = new Set<string>();
  for (const raw of plates) {
    const plate = normalizePlate(raw);
    if (!plate) {
      skipped.push(String(raw || ''));
      continue;
    }
    if (batchSeen.has(plate) || store.queue.includes(plate) || toAdd.includes(plate)) {
      skipped.push(plate);
      continue;
    }
    batchSeen.add(plate);

    const existing = store.plates[plate];
    if (existing && existing.status === 'removed') {
      // Allow re-add after remove
      existing.status = 'queued';
      existing.source = source;
      existing.updated_at = ts;
      existing.notes = undefined;
    } else if (!existing) {
      store.plates[plate] = {
        plate,
        status: 'queued',
        source,
        added_at: ts,
        updated_at: ts,
        attempts: 0,
      };
    } else {
      existing.status = 'queued';
      existing.updated_at = ts;
      existing.source = source;
    }

    toAdd.push(plate);
    added.push(plate);
  }

  if (opts.toFront) {
    store.queue = [...toAdd, ...store.queue];
  } else {
    store.queue.push(...toAdd);
  }
  saveStore(store);
  return { added, skipped, queue: [...store.queue] };
}

/** Remove plate(s) from queue and mark status removed (or hard-delete record). */
export function removePlates(
  plates: string[],
  opts: { hard?: boolean } = {}
): { removed: string[]; not_found: string[]; queue: string[] } {
  const store = loadStore();
  const ts = nowIso();
  const removed: string[] = [];
  const not_found: string[] = [];

  for (const raw of plates) {
    const plate = normalizePlate(raw);
    if (!plate) continue;
    const inQueue = store.queue.includes(plate);
    const hasRecord = !!store.plates[plate];
    if (!inQueue && !hasRecord) {
      not_found.push(plate);
      continue;
    }
    store.queue = store.queue.filter((p) => p !== plate);
    if (opts.hard) {
      delete store.plates[plate];
    } else if (store.plates[plate]) {
      store.plates[plate].status = 'removed';
      store.plates[plate].updated_at = ts;
    } else {
      store.plates[plate] = {
        plate,
        status: 'removed',
        source: 'manual',
        added_at: ts,
        updated_at: ts,
        attempts: 0,
      };
    }
    removed.push(plate);
  }
  saveStore(store);
  return { removed, not_found, queue: [...store.queue] };
}

/** Clear live queue. Optionally purge plate records. */
export function clearQueue(opts: { purgeRecords?: boolean } = {}): { cleared: number } {
  const store = loadStore();
  const n = store.queue.length;
  const ts = nowIso();
  for (const p of store.queue) {
    if (store.plates[p] && store.plates[p].status === 'queued') {
      store.plates[p].status = 'removed';
      store.plates[p].updated_at = ts;
    }
  }
  store.queue = [];
  if (opts.purgeRecords) {
    store.plates = {};
  }
  saveStore(store);
  return { cleared: n };
}

/** Pop next plate from queue for checkout processing. */
export function popNextPlate(): string | null {
  const store = loadStore();
  if (store.queue.length === 0) return null;
  const plate = store.queue.shift()!;
  const ts = nowIso();
  if (store.plates[plate]) {
    store.plates[plate].status = 'processing';
    store.plates[plate].updated_at = ts;
    store.plates[plate].attempts = (store.plates[plate].attempts || 0) + 1;
  } else {
    store.plates[plate] = {
      plate,
      status: 'processing',
      source: 'unknown',
      added_at: ts,
      updated_at: ts,
      attempts: 1,
    };
  }
  saveStore(store);
  return plate;
}

/** Update plate outcome after checkout/rego. Removes from queue if still present. */
export function markPlate(
  plateRaw: string,
  status: PlateStatus,
  outcome?: string
): PlateRecord | null {
  const plate = normalizePlate(plateRaw);
  if (!plate) return null;
  const store = loadStore();
  const ts = nowIso();
  let rec = store.plates[plate];
  if (!rec) {
    rec = {
      plate,
      status,
      source: 'unknown',
      added_at: ts,
      updated_at: ts,
      attempts: 0,
    };
    store.plates[plate] = rec;
  }
  rec.status = status;
  rec.updated_at = ts;
  if (outcome) rec.last_outcome = outcome;

  // Terminal statuses leave the live queue
  if (status !== 'queued' && status !== 'processing') {
    store.queue = store.queue.filter((p) => p !== plate);
  }
  // no_payment archive line
  if (status === 'no_payment') {
    appendNoPaymentCsv(plate);
  }
  saveStore(store);
  return { ...rec };
}

function appendNoPaymentCsv(plate: string): void {
  try {
    ensureDirs();
    const csv = path.join(scannerResultsDir, 'no_payment_required.csv');
    fs.appendFileSync(csv, `${nowIso()},${plate},No Payment Required\n`);
  } catch {}
}

/**
 * Organise store:
 * - Dedup queue
 * - Drop success / no_payment / removed from queue
 * - Optionally drop failed from queue
 * - Sort remaining queue
 */
export function organisePlates(
  opts: {
    dropFailed?: boolean;
    sort?: boolean;
    purgeRemoved?: boolean;
  } = {}
): {
  queue_before: number;
  queue_after: number;
  removed_from_queue: string[];
  by_status: Record<string, number>;
  queue: string[];
} {
  const store = loadStore();
  const before = store.queue.length;
  const removed_from_queue: string[] = [];
  const ts = nowIso();

  const dropStatuses = new Set<PlateStatus>(['success', 'no_payment', 'removed']);
  if (opts.dropFailed) dropStatuses.add('failed');

  const nextQueue: string[] = [];
  const seen = new Set<string>();
  for (const p of store.queue) {
    const plate = normalizePlate(p);
    if (!plate || seen.has(plate)) {
      if (plate) removed_from_queue.push(plate);
      continue;
    }
    seen.add(plate);
    const rec = store.plates[plate];
    if (rec && dropStatuses.has(rec.status)) {
      removed_from_queue.push(plate);
      continue;
    }
    // Ensure queued status for active
    if (!rec) {
      store.plates[plate] = {
        plate,
        status: 'queued',
        source: 'unknown',
        added_at: ts,
        updated_at: ts,
        attempts: 0,
      };
    } else if (ACTIVE_QUEUE_STATUSES.includes(rec.status) || rec.status === 'failed') {
      if (!opts.dropFailed || rec.status !== 'failed') {
        rec.status = 'queued';
        rec.updated_at = ts;
      }
    }
    nextQueue.push(plate);
  }

  if (opts.sort) {
    nextQueue.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  store.queue = nextQueue;

  if (opts.purgeRemoved) {
    for (const [k, v] of Object.entries(store.plates)) {
      if (v.status === 'removed') delete store.plates[k];
    }
  }

  saveStore(store);
  const by_status: Record<string, number> = {};
  for (const r of Object.values(store.plates)) {
    by_status[r.status] = (by_status[r.status] || 0) + 1;
  }
  return {
    queue_before: before,
    queue_after: store.queue.length,
    removed_from_queue,
    by_status,
    queue: [...store.queue],
  };
}

/** List plates with optional filters. */
export function listPlates(opts: {
  status?: PlateStatus | 'all';
  in_queue?: boolean;
  limit?: number;
} = {}): {
  queue: string[];
  plates: PlateRecord[];
  counts: Record<string, number>;
  total: number;
} {
  const store = loadStore();
  let list = Object.values(store.plates);
  if (opts.status && opts.status !== 'all') {
    list = list.filter((p) => p.status === opts.status);
  }
  if (opts.in_queue === true) {
    const qset = new Set(store.queue);
    list = list.filter((p) => qset.has(p.plate));
  } else if (opts.in_queue === false) {
    const qset = new Set(store.queue);
    list = list.filter((p) => !qset.has(p.plate));
  }
  // Queue order first, then updated_at desc
  const qIndex = new Map(store.queue.map((p, i) => [p, i]));
  list.sort((a, b) => {
    const ai = qIndex.has(a.plate) ? qIndex.get(a.plate)! : 999999;
    const bi = qIndex.has(b.plate) ? qIndex.get(b.plate)! : 999999;
    if (ai !== bi) return ai - bi;
    return (b.updated_at || '').localeCompare(a.updated_at || '');
  });
  const limit = opts.limit && opts.limit > 0 ? opts.limit : list.length;
  const counts: Record<string, number> = { queued_live: store.queue.length };
  for (const r of Object.values(store.plates)) {
    counts[r.status] = (counts[r.status] || 0) + 1;
  }
  return {
    queue: [...store.queue],
    plates: list.slice(0, limit),
    counts,
    total: list.length,
  };
}

/** Whether plate should be auto-queued from history/rego (not success/no_pay/removed). */
export function canAutoQueue(plateRaw: string): boolean {
  const plate = normalizePlate(plateRaw);
  if (!plate) return false;
  const store = loadStore();
  const rec = store.plates[plate];
  if (!rec) return true;
  return !EXCLUDE_FROM_AUTO_QUEUE.includes(rec.status);
}

/** Sync external raw queue file into store (if checkout wrote directly). */
export function reconcileFromHitsFile(): string[] {
  if (!fs.existsSync(waHitsFile)) return getQueue();
  const lines = fs
    .readFileSync(waHitsFile, 'utf8')
    .split('\n')
    .map((l) => normalizePlate(l))
    .filter(Boolean);
  // If hits file matches store queue, no-op
  const current = getQueue();
  if (lines.join('\n') === current.join('\n')) return current;
  return setQueue(lines, { source: 'import', markQueued: true });
}
