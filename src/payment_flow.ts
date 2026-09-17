/**
 * Full Payment Flow orchestrator
 *
 * Chains every payment-related subsystem into one pipeline:
 *   SCAN (rego finder) → CHECKOUT (WA / BPOINT iframe) → BRIDGE
 *     → BPOINT multi-biller (live vault) → PPSR prep (dead cards) → COMPLETE
 *
 * Classification, screenshots, vault routing, and PPSR dead-card dump stay
 * inside the existing modules (seams / checkout / bpoint). This module only
 * sequences them and exposes unified status for the dashboard.
 */

import fs from 'fs';
import path from 'path';

export type FlowStageId =
  | 'idle'
  | 'scan'
  | 'checkout'
  | 'bridge'
  | 'bpoint'
  | 'ppsr'
  | 'complete'
  | 'error'
  | 'stopped';

export interface PaymentFlowStageFlags {
  scan: boolean;
  checkout: boolean;
  bpoint: boolean;
  ppsr: boolean;
}

export interface PaymentFlowConfig {
  stages: PaymentFlowStageFlags;
  term: 3 | 6 | 12;
  headless: boolean;
  regoWorkers: number;
  /** Stop scan and advance when this many payment-due hits are found (0 = wait for scan exit). */
  maxHits: number;
  /** Optional start plate for rego finder. */
  startPlate: string | null;
  /** Plates to force into checkout queue (newline or comma separated). Empty = use hits / store. */
  plates: string;
  /** Cards for checkout queue (name|number|mm|yy|cvv lines). Empty = use existing card queue. */
  cards: string;
}

export interface FlowHistoryEntry {
  stage: FlowStageId;
  at: string;
  detail: string;
}

export interface PaymentFlowCounts {
  plates_queued: number;
  rego_hits: number;
  checkout_success: number;
  checkout_failed: number;
  vault_cards: number;
  ppsr_dead_cards: number;
  bpoint_results: number;
}

export interface PaymentFlowStatus {
  running: boolean;
  stage: FlowStageId;
  stage_started_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  config: PaymentFlowConfig;
  history: FlowHistoryEntry[];
  counts: PaymentFlowCounts;
  logs: string[];
  last_error: string | null;
  message: string;
}

export interface PaymentFlowDeps {
  rootDir: string;
  dataDir: string;
  resultsDir: string;
  isProcessRunning: (key: string) => boolean;
  startScript: (key: string, cmd: string, args: string[]) => { success: boolean; message?: string };
  stopScript: (key: string) => { success: boolean; message?: string };
  /** Load plates into plate_store queue used by checkout. */
  saveQueue: (plates: string[], source?: 'manual' | 'history' | 'retest' | 'import') => void;
  getQueue: () => string[];
  broadcast?: (msg: unknown) => void;
  now?: () => Date;
}

const DEFAULT_CONFIG: PaymentFlowConfig = {
  stages: { scan: true, checkout: true, bpoint: true, ppsr: true },
  term: 12,
  headless: true,
  regoWorkers: 3,
  maxHits: 3,
  startPlate: null,
  plates: '',
  cards: '',
};

const MAX_LOGS = 200;

function iso(d: Date): string {
  return d.toISOString();
}

function parseCardLines(raw: string): any[] {
  const cards: any[] = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    // name|number|mm|yy|cvv  OR  number|mm|yy|cvv  OR space-separated
    const parts = t.includes('|') ? t.split('|').map((p) => p.trim()) : t.split(/\s+/);
    if (parts.length >= 5) {
      cards.push({
        cardholder_name: parts[0],
        card_number: parts[1].replace(/\s/g, ''),
        mm: parts[2].padStart(2, '0'),
        yy: parts[3].slice(-2),
        cvv: parts[4],
      });
    } else if (parts.length >= 4) {
      cards.push({
        cardholder_name: 'Unknown',
        card_number: parts[0].replace(/\s/g, ''),
        mm: parts[1].padStart(2, '0'),
        yy: parts[2].slice(-2),
        cvv: parts[3],
      });
    }
  }
  return cards;
}

function parsePlates(raw: string): string[] {
  return String(raw || '')
    .split(/[\n,]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
}

function safeJsonRead<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function countLines(file: string): number {
  try {
    if (!fs.existsSync(file)) return 0;
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#')).length;
  } catch {
    return 0;
  }
}

export function createPaymentFlowController(deps: PaymentFlowDeps) {
  const statusFile = path.join(deps.dataDir, 'payment_flow_status.json');
  const configFile = path.join(deps.dataDir, 'payment_flow_config.json');
  const termFile = path.join(deps.dataDir, 'wa_checkout_term.json');
  const headlessFile = path.join(deps.dataDir, 'wa_headless.json');
  const cardQueueFile = path.join(deps.dataDir, 'wa_card_queue.json');
  const vaultFile = path.join(deps.dataDir, 'live_card_vault.json');
  const ppsrCardsFile = path.join(deps.rootDir, 'ppsr', 'input_cards.txt');
  const checkoutResultsFile = path.join(deps.resultsDir, 'wa_checkout', 'wa_checkout_results.json');
  const bpointResultsFile = path.join(deps.resultsDir, 'bpoint', 'bpoint_results.json');
  const bpointQueueFile = path.join(deps.rootDir, 'bpoint', 'cards_queue.txt');
  const regoStatusFile = path.join(deps.dataDir, 'rego_status.json');
  const waHitsTxt = path.join(deps.resultsDir, 'wa_scanner', 'wa_hits.txt');

  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let state: PaymentFlowStatus = loadStatus();

  function now(): Date {
    return deps.now ? deps.now() : new Date();
  }

  function loadStatus(): PaymentFlowStatus {
    const saved = safeJsonRead<Partial<PaymentFlowStatus>>(statusFile, {});
    const terminal =
      saved.stage === 'complete' || saved.stage === 'error' || saved.stage === 'stopped'
        ? (saved.stage as FlowStageId)
        : 'idle';
    return {
      running: false, // never resume as running after process restart
      stage: terminal,
      stage_started_at: saved.stage_started_at ?? null,
      started_at: saved.started_at ?? null,
      finished_at: saved.finished_at ?? null,
      config: {
        ...DEFAULT_CONFIG,
        ...(saved.config || {}),
        stages: { ...DEFAULT_CONFIG.stages, ...(saved.config?.stages || {}) },
      },
      history: Array.isArray(saved.history) ? saved.history.slice(-50) : [],
      counts: {
        plates_queued: 0,
        rego_hits: 0,
        checkout_success: 0,
        checkout_failed: 0,
        vault_cards: 0,
        ppsr_dead_cards: 0,
        bpoint_results: 0,
        ...(saved.counts || {}),
      },
      logs: Array.isArray(saved.logs) ? saved.logs.slice(-MAX_LOGS) : [],
      last_error: saved.last_error ?? null,
      message: saved.message || 'Idle',
    };
  }

  function persist() {
    try {
      if (!fs.existsSync(deps.dataDir)) fs.mkdirSync(deps.dataDir, { recursive: true });
      fs.writeFileSync(statusFile, JSON.stringify(state, null, 2));
      fs.writeFileSync(configFile, JSON.stringify(state.config, null, 2));
    } catch {}
    deps.broadcast?.({ type: 'payment_flow', status: getPublicStatus() });
  }

  function log(msg: string) {
    const line = `[${now().toISOString().slice(11, 19)}] ${msg}`;
    state.logs.push(line);
    if (state.logs.length > MAX_LOGS) state.logs.splice(0, state.logs.length - MAX_LOGS);
    console.log(`[payment-flow] ${msg}`);
  }

  function enterStage(stage: FlowStageId, detail: string) {
    state.stage = stage;
    state.stage_started_at = iso(now());
    state.message = detail;
    state.history.push({ stage, at: state.stage_started_at, detail });
    if (state.history.length > 50) state.history.splice(0, state.history.length - 50);
    log(`STAGE → ${stage}: ${detail}`);
    persist();
  }

  function refreshCounts() {
    const vault = safeJsonRead<any[]>(vaultFile, []);
    const checkoutResults = safeJsonRead<any[]>(checkoutResultsFile, []);
    const bpointResults = safeJsonRead<any[]>(bpointResultsFile, []);
    const rego = safeJsonRead<any>(regoStatusFile, {});
    let success = 0;
    let failed = 0;
    for (const r of checkoutResults) {
      const s = String(r?.status || '').toUpperCase();
      if (s === 'SUCCESS') success++;
      else if (s === 'FAILED' || s === 'SUBMIT_NOT_CONFIRMED') failed++;
    }
    state.counts = {
      plates_queued: deps.getQueue().length,
      rego_hits: Number(rego.hits_count || 0) || countLines(waHitsTxt),
      checkout_success: success,
      checkout_failed: failed,
      vault_cards: Array.isArray(vault) ? vault.length : 0,
      ppsr_dead_cards: countLines(ppsrCardsFile),
      bpoint_results: Array.isArray(bpointResults) ? bpointResults.length : 0,
    };
  }

  function writeCheckoutCards(cards: any[]) {
    const mapped = cards.map((c) => ({
      card_number: c.card_number || c.number,
      mm: c.mm || c.expiry_month,
      yy: c.yy || c.expiry_year,
      cvv: c.cvv || c.csc || '',
      cardholder_name: c.cardholder_name || c.holderName || c.name || 'Unknown',
    }));
    fs.writeFileSync(cardQueueFile, JSON.stringify(mapped, null, 2));
  }

  function exportVaultToBpoint(): number {
    const vault = safeJsonRead<any[]>(vaultFile, []);
    if (!Array.isArray(vault) || vault.length === 0) return 0;
    const lines = ['# BPoint Cards Queue (from live vault via payment-flow)', '# Format: name|number|mm|yy|cvv'];
    for (const c of vault) {
      const num = String(c.card_number || '').replace(/\s/g, '');
      if (num.length < 13) continue;
      const holder = String(c.cardholder_name || 'Unknown').replace(/\|/g, '/');
      const mm = String(c.expiry_month || c.mm || '').padStart(2, '0');
      const yy = String(c.expiry_year || c.yy || '').slice(-2);
      const cvv = String(c.cvv || '');
      lines.push(`${holder}|${num}|${mm}|${yy}|${cvv}`);
    }
    const dir = path.dirname(bpointQueueFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(bpointQueueFile, lines.join('\n') + '\n');
    return lines.length - 2;
  }

  function startScan(): boolean {
    // rego_finder.py supports --start, --plate, --workers (maxHits enforced by orchestrator tick)
    const args = ['ppsr/rego_finder.py', '--start', '--workers', String(state.config.regoWorkers || 3)];
    if (state.config.startPlate) args.push('--plate', String(state.config.startPlate));
    const r = deps.startScript('rego_finder', 'python3', args);
    if (!r.success) {
      state.last_error = r.message || 'Failed to start scan';
      return false;
    }
    return true;
  }

  function startCheckout(): boolean {
    fs.writeFileSync(termFile, JSON.stringify({ term: state.config.term }));
    fs.writeFileSync(headlessFile, JSON.stringify({ headless: !!state.config.headless }));

    const forced = parsePlates(state.config.plates);
    if (forced.length > 0) {
      deps.saveQueue(forced, 'import');
    } else {
      // Prefer existing queue; else load from wa_hits.txt
      if (deps.getQueue().length === 0 && fs.existsSync(waHitsTxt)) {
        const hits = fs
          .readFileSync(waHitsTxt, 'utf8')
          .split(/\r?\n/)
          .map((p) => p.trim().toUpperCase())
          .filter(Boolean);
        if (hits.length) deps.saveQueue(hits, 'import');
      }
    }

    const cards = parseCardLines(state.config.cards);
    if (cards.length > 0) writeCheckoutCards(cards);

    const r = deps.startScript('checkout', 'npx', ['tsx', 'src/checkout.ts']);
    if (!r.success) {
      state.last_error = r.message || 'Failed to start checkout';
      return false;
    }
    return true;
  }

  function startBpoint(): boolean {
    const n = exportVaultToBpoint();
    log(`Exported ${n} live vault card(s) to BPoint queue`);
    if (n <= 0) {
      log('No live vault cards — skipping BPoint stage');
      return false;
    }
    const r = deps.startScript('bpoint', 'npx', ['tsx', 'src/bpoint_checkout.ts']);
    if (!r.success) {
      state.last_error = r.message || 'Failed to start BPoint';
      return false;
    }
    return true;
  }

  function runPpsrPrep(): void {
    const n = countLines(ppsrCardsFile);
    log(`PPSR dead-card queue has ${n} card(s) ready in ppsr/input_cards.txt`);
    // Soft stage: prepare only. Batch PPSR is interactive; mark ready.
    state.message = n > 0
      ? `PPSR queue ready (${n} dead cards). Open Batch Runner to process.`
      : 'PPSR queue empty — no dead cards routed from checkout.';
  }

  function finish(stage: 'complete' | 'error' | 'stopped', detail: string) {
    state.running = false;
    state.stage = stage;
    state.finished_at = iso(now());
    state.message = detail;
    state.history.push({ stage, at: state.finished_at, detail });
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    refreshCounts();
    log(`FLOW END → ${stage}: ${detail}`);
    persist();
  }

  function advanceFrom(current: FlowStageId) {
    const order: FlowStageId[] = ['scan', 'checkout', 'bridge', 'bpoint', 'ppsr', 'complete'];
    const flags = state.config.stages;
    const enabled: Record<string, boolean> = {
      scan: flags.scan,
      checkout: flags.checkout,
      bridge: flags.checkout || flags.bpoint, // bridge always if either side needs card handoff
      bpoint: flags.bpoint,
      ppsr: flags.ppsr,
      complete: true,
    };

    let idx = order.indexOf(current);
    if (idx < 0) idx = -1;

    for (let i = idx + 1; i < order.length; i++) {
      const next = order[i];
      if (next === 'complete') {
        refreshCounts();
        finish(
          'complete',
          `Pipeline complete — vault ${state.counts.vault_cards}, dead ${state.counts.ppsr_dead_cards}, checkout ok ${state.counts.checkout_success}`
        );
        return;
      }
      if (!enabled[next]) continue;

      if (next === 'scan') {
        enterStage('scan', 'Starting plate scan (payment-due finder)');
        if (!startScan()) {
          finish('error', state.last_error || 'Scan failed to start');
          return;
        }
        return;
      }
      if (next === 'checkout') {
        enterStage('checkout', 'Starting WA interactive checkout');
        if (!startCheckout()) {
          finish('error', state.last_error || 'Checkout failed to start');
          return;
        }
        return;
      }
      if (next === 'bridge') {
        enterStage('bridge', 'Bridging live vault → BPoint / dead cards → PPSR');
        const n = exportVaultToBpoint();
        log(`Bridge: ${n} live card(s) → BPoint queue; ${countLines(ppsrCardsFile)} dead → PPSR`);
        refreshCounts();
        // Immediate micro-stage — tick will advance next loop
        return;
      }
      if (next === 'bpoint') {
        enterStage('bpoint', 'Starting BPoint multi-biller verification on live vault');
        if (!startBpoint()) {
          // No cards is soft-skip
          if ((state.last_error || '').includes('Failed')) {
            finish('error', state.last_error || 'BPoint failed');
            return;
          }
          // skip to next
          continue;
        }
        return;
      }
      if (next === 'ppsr') {
        enterStage('ppsr', 'Preparing PPSR dead-card queue');
        runPpsrPrep();
        refreshCounts();
        persist();
        // Auto-complete after prep
        continue;
      }
    }

    refreshCounts();
    finish('complete', 'No further stages enabled');
  }

  function tick() {
    if (!state.running) return;
    try {
      refreshCounts();

      if (state.stage === 'scan') {
        const running = deps.isProcessRunning('rego_finder');
        const hits = state.counts.rego_hits;
        const maxHits = state.config.maxHits;
        if (maxHits > 0 && hits >= maxHits && running) {
          log(`maxHits (${maxHits}) reached with ${hits} hits — stopping scan`);
          deps.stopScript('rego_finder');
          // wait for next tick for process exit
          persist();
          return;
        }
        if (!running) {
          // Guard against a stale rego_status.json: if the finder crashed hard (e.g.
          // TargetClosedError) its `finally` may not have written is_running=false, leaving
          // the dashboard showing a zombie "scanning" state. The in-memory process Map is
          // authoritative here, so clear the stale JSON before advancing.
          try {
            const regoStatus = safeJsonRead<any>(regoStatusFile, {});
            const ts = regoStatus?.timestamp ? Date.parse(regoStatus.timestamp) : 0;
            const stale = regoStatus?.is_running === true && ts > 0 && now().getTime() - ts > 30000;
            if (stale) {
              log(`rego_status.json is stale (last update ${regoStatus.timestamp}) — clearing zombie scan flag`);
              fs.writeFileSync(regoStatusFile, JSON.stringify({ ...regoStatus, is_running: false, stage: 'idle' }, null, 2));
            }
          } catch {}
          log(`Scan finished with ${hits} hit(s)`);
          advanceFrom('scan');
        } else {
          state.message = `Scanning… hits=${hits}` + (maxHits > 0 ? `/${maxHits}` : '');
          persist();
        }
        return;
      }

      if (state.stage === 'checkout') {
        const running = deps.isProcessRunning('checkout');
        if (!running) {
          log(
            `Checkout finished — success=${state.counts.checkout_success} failed=${state.counts.checkout_failed} vault=${state.counts.vault_cards}`
          );
          advanceFrom('checkout');
        } else {
          state.message = `Checkout running… queue=${state.counts.plates_queued}`;
          persist();
        }
        return;
      }

      if (state.stage === 'bridge') {
        // One-tick bridge already ran export in advanceFrom; move on
        advanceFrom('bridge');
        return;
      }

      if (state.stage === 'bpoint') {
        const running = deps.isProcessRunning('bpoint');
        if (!running) {
          log(`BPoint finished — results=${state.counts.bpoint_results}`);
          advanceFrom('bpoint');
        } else {
          state.message = `BPoint running… results=${state.counts.bpoint_results}`;
          persist();
        }
        return;
      }

      if (state.stage === 'ppsr') {
        advanceFrom('ppsr');
      }
    } catch (e: any) {
      const err = e?.message || String(e);
      state.last_error = err;
      finish('error', err);
    }
  }

  function start(partial?: Partial<PaymentFlowConfig>): PaymentFlowStatus {
    if (state.running) {
      return getPublicStatus();
    }

    // Conflict if a manual child is already running
    for (const key of ['rego_finder', 'checkout', 'bpoint'] as const) {
      if (deps.isProcessRunning(key)) {
        state.last_error = `${key} is already running — stop it before starting Full Flow`;
        state.message = state.last_error;
        persist();
        return getPublicStatus();
      }
    }

    const cfg: PaymentFlowConfig = {
      ...DEFAULT_CONFIG,
      ...partial,
      stages: { ...DEFAULT_CONFIG.stages, ...(partial?.stages || {}) },
    };
    // Coerce term
    if (![3, 6, 12].includes(Number(cfg.term))) cfg.term = 12;
    cfg.term = Number(cfg.term) as 3 | 6 | 12;

    state = {
      running: true,
      stage: 'idle',
      stage_started_at: null,
      started_at: iso(now()),
      finished_at: null,
      config: cfg,
      history: [],
      counts: {
        plates_queued: 0,
        rego_hits: 0,
        checkout_success: 0,
        checkout_failed: 0,
        vault_cards: 0,
        ppsr_dead_cards: 0,
        bpoint_results: 0,
      },
      logs: [],
      last_error: null,
      message: 'Starting full payment flow…',
    };

    if (!cfg.stages.scan && !cfg.stages.checkout && !cfg.stages.bpoint && !cfg.stages.ppsr) {
      state.running = false;
      state.last_error = 'Enable at least one stage';
      state.message = state.last_error;
      persist();
      return getPublicStatus();
    }

    log(
      `Start: scan=${cfg.stages.scan} checkout=${cfg.stages.checkout} bpoint=${cfg.stages.bpoint} ppsr=${cfg.stages.ppsr} term=${cfg.term} maxHits=${cfg.maxHits}`
    );
    persist();

    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, 2000);

    // Kick first stage
    advanceFrom('idle');
    return getPublicStatus();
  }

  function stop(): PaymentFlowStatus {
    if (!state.running && state.stage !== 'scan' && state.stage !== 'checkout' && state.stage !== 'bpoint') {
      state.message = 'Flow is not running';
      return getPublicStatus();
    }
    log('Stop requested — killing child stages');
    for (const key of ['rego_finder', 'checkout', 'bpoint']) {
      if (deps.isProcessRunning(key)) deps.stopScript(key);
    }
    finish('stopped', 'Stopped by user');
    return getPublicStatus();
  }

  function getPublicStatus(): PaymentFlowStatus {
    refreshCounts();
    return {
      ...state,
      logs: state.logs.slice(-80),
      history: state.history.slice(-30),
    };
  }

  function getConfig(): PaymentFlowConfig {
    const disk = safeJsonRead<Partial<PaymentFlowConfig>>(configFile, {});
    return {
      ...DEFAULT_CONFIG,
      ...disk,
      stages: { ...DEFAULT_CONFIG.stages, ...(disk.stages || {}) },
    };
  }

  function setConfig(partial: Partial<PaymentFlowConfig>): PaymentFlowConfig {
    const next = {
      ...getConfig(),
      ...partial,
      stages: { ...getConfig().stages, ...(partial.stages || {}) },
    };
    if (![3, 6, 12].includes(Number(next.term))) next.term = 12;
    next.term = Number(next.term) as 3 | 6 | 12;
    state.config = next;
    try {
      fs.writeFileSync(configFile, JSON.stringify(next, null, 2));
    } catch {}
    return next;
  }

  /** For tests / graceful shutdown */
  function dispose() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  return {
    start,
    stop,
    getStatus: getPublicStatus,
    getConfig,
    setConfig,
    dispose,
    DEFAULT_CONFIG,
  };
}

export type PaymentFlowController = ReturnType<typeof createPaymentFlowController>;
