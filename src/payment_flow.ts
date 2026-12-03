/**
 * Full Payment Flow orchestrator
 *
 * Card-checking pipeline with live/dead routing:
 *   PAYADV (Pay Advantage API check) — live cards are saved to the live list
 *     (vault) in the same step; dead cards are moved to the dead list
 *     (ppsr/input_cards.txt) for the next stage.
 *   → PPSR (dead-card list prep for $2 confirmation searches)
 *   → WAREGO (WA rego checkout running on the live list)
 *   → COMPLETE
 *
 * Classification, screenshots and WA checkout mechanics stay inside the
 * existing modules; this orchestrator sequences them and exposes status.
 */

import fs from 'fs';
import path from 'path';
import { capCardholderName, extractCardsFromText } from './checkout_helpers.js';
import { checkCardWithPayAdvantage } from './payadvantage_checkout.js';

export type FlowStageId =
  | 'idle'
  | 'payadv'
  | 'ppsr'
  | 'warego'
  | 'complete'
  | 'error'
  | 'stopped';

export interface PaymentFlowStageFlags {
  payadv: boolean;
  ppsr: boolean;
  warego: boolean;
}

export interface FlowCard {
  card_number: string;
  mm: string;
  yy: string;
  cvv: string;
  cardholder_name: string;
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
  /** Cards for the card queue (name|number|mm|yy|cvv lines). Empty = use existing queue. */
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
  payadv_approved: number;
  payadv_declined: number;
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
  TSX: string;

  /** Load plates into plate_store queue used by checkout. */
  saveQueue: (plates: string[], source?: 'manual' | 'history' | 'retest' | 'import') => void;
  getQueue: () => string[];
  broadcast?: (msg: unknown) => void;
  now?: () => Date;
  /** Card checker used by the PAYADV stage. Default: Pay Advantage API. */
  checkCard?: (card: FlowCard) => Promise<{ outcome: string; details?: string }>;
  /** Tick interval ms (default 2000; tests use faster loops). */
  tickMs?: number;
}

const DEFAULT_CONFIG: PaymentFlowConfig = {
  stages: { payadv: true, ppsr: true, warego: true },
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

/** Map legacy stage flags (scan/checkout/bpoint) onto the new pipeline. */
function normalizeStages(raw: any): PaymentFlowStageFlags {
  const r = raw || {};
  return {
    payadv: r.payadv ?? true,
    ppsr: r.ppsr ?? true,
    warego: r.warego ?? r.checkout ?? true,
  };
}

function parseCardLines(raw: string): FlowCard[] {
  // Auto-extract name|number|mm|yy|cvv from any pasted text: labeled dumps,
  // PANs glued to order IDs, pipe/comma/space/tab formats, multiple cards per line.
  return extractCardsFromText(String(raw || '')).map((c) => ({
    cardholder_name: c.cardholder_name,
    card_number: c.card_number,
    mm: c.expiry_month,
    yy: c.expiry_year,
    cvv: c.cvv,
  }));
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

  /** Card checker used by the PAYADV stage (default: Pay Advantage API). */
  const checkCard: (card: FlowCard) => Promise<{ outcome: string; details?: string }> =
    deps.checkCard ??
    (async (card) => {
      const res = await checkCardWithPayAdvantage(
        `${card.cardholder_name}|${card.card_number}|${card.mm}|${card.yy}|${card.cvv}`
      );
      return { outcome: res.outcome, details: res.details };
    });

  /** Live tally of the in-process PAYADV job (drives stage progress messages). */
  let payadvJob = { active: false, done: 0, total: 0, approved: 0, declined: 0, errors: 0 };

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
        stages: normalizeStages(saved.config?.stages),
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
        payadv_approved: 0,
        payadv_declined: 0,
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
      // PAYADV tallies are runtime job counters — carried across refreshes.
      payadv_approved: state.counts.payadv_approved,
      payadv_declined: state.counts.payadv_declined,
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
      cardholder_name: capCardholderName(c.cardholder_name || c.holderName || c.name || 'Unknown'),
    }));
    fs.writeFileSync(cardQueueFile, JSON.stringify(mapped, null, 2));
  }

  // ─── Live / dead list routing ────────────────────────────────────────────

  /** Append a live card to the live list (vault). Returns true when added. */
  function appendToVault(card: FlowCard): boolean {
    const vault = safeJsonRead<any[]>(vaultFile, []);
    if (vault.some((c) => c.card_number === card.card_number)) return false;
    vault.push({
      card_number: card.card_number,
      card_last4: card.card_number.slice(-4),
      expiry_month: String(card.mm).padStart(2, '0'),
      expiry_year: String(card.yy).slice(-2),
      cvv: card.cvv || '',
      cardholder_name: capCardholderName(card.cardholder_name || 'Cardholder'),
      source_plate: 'FLOW_PAYADV',
      verified_at: iso(now()),
      details: 'Payment flow PAYADV check — live',
    });
    try {
      if (!fs.existsSync(deps.dataDir)) fs.mkdirSync(deps.dataDir, { recursive: true });
      fs.writeFileSync(vaultFile, JSON.stringify(vault, null, 2));
    } catch {}
    return true;
  }

  /** Append a dead card to the dead list (ppsr/input_cards.txt). Returns true when added. */
  function appendToDeadList(card: FlowCard): boolean {
    const line = `${card.card_number}|${String(card.mm).padStart(2, '0')}|${String(card.yy).slice(-2)}|${card.cvv || ''}`;
    let existing: string[] = [];
    try {
      existing = fs.existsSync(ppsrCardsFile)
        ? fs.readFileSync(ppsrCardsFile, 'utf8').split('\n').filter(Boolean)
        : [];
    } catch {}
    if (existing.some((l) => l.trim() === line)) return false;
    try {
      fs.appendFileSync(ppsrCardsFile, line + '\n');
    } catch {}
    return true;
  }

  /** Cards for the PAYADV stage: explicit config → WA card queue → shared BPoint queue. */
  function collectPayadvCards(): { cards: FlowCard[]; source: string } {
    const fromConfig = parseCardLines(state.config.cards);
    if (fromConfig.length > 0) return { cards: fromConfig, source: 'config' };
    const waQueue = safeJsonRead<any[]>(cardQueueFile, []);
    if (Array.isArray(waQueue) && waQueue.length > 0) {
      const cards = waQueue
        .filter((c) => c && c.card_number)
        .map((c) => ({
          card_number: String(c.card_number),
          mm: String(c.mm || ''),
          yy: String(c.yy || ''),
          cvv: String(c.cvv || ''),
          cardholder_name: String(c.cardholder_name || 'Cardholder'),
        }));
      if (cards.length > 0) return { cards, source: 'WA card queue' };
    }
    try {
      if (fs.existsSync(bpointQueueFile)) {
        const shared = parseCardLines(fs.readFileSync(bpointQueueFile, 'utf8'));
        if (shared.length > 0) return { cards: shared, source: 'shared cards queue' };
      }
    } catch {}
    return { cards: [], source: 'none' };
  }

  /**
   * PAYADV stage — in-process job. Checks each card; live → live list,
   * dead → dead list. The tick loop advances once the job completes.
   */
  async function runPayadvStage(cards: FlowCard[]): Promise<void> {
    payadvJob = { active: true, done: 0, total: cards.length, approved: 0, declined: 0, errors: 0 };
    try {
      for (const card of cards) {
        if (!state.running) break; // stopped mid-stage
        try {
          const res = await checkCard(card);
          if (res.outcome === 'APPROVED') {
            payadvJob.approved++;
            state.counts.payadv_approved = payadvJob.approved;
            appendToVault(card);
            log(`PAYADV: card ****${card.card_number.slice(-4)} LIVE → saved to live list`);
          } else if (res.outcome === 'DECLINED') {
            payadvJob.declined++;
            state.counts.payadv_declined = payadvJob.declined;
            appendToDeadList(card);
            log(`PAYADV: card ****${card.card_number.slice(-4)} DEAD → moved to dead list`);
          } else {
            payadvJob.errors++;
            log(`PAYADV: card ****${card.card_number.slice(-4)} ${res.outcome} (${res.details || 'no details'}) — not routed`);
          }
        } catch (e: any) {
          payadvJob.errors++;
          log(`PAYADV: card ****${card.card_number.slice(-4)} check failed: ${e?.message || e}`);
        }
        payadvJob.done++;
        state.message =
          `PAYADV ${payadvJob.done}/${payadvJob.total} — live ${payadvJob.approved} · dead ${payadvJob.declined}` +
          (payadvJob.errors ? ` · errors ${payadvJob.errors}` : '');
        persist();
      }
      log(
        `PAYADV stage complete — ${payadvJob.approved} live → live list, ${payadvJob.declined} dead → dead list` +
          (payadvJob.errors ? `, ${payadvJob.errors} error(s) unrouted` : '')
      );
    } finally {
      payadvJob.active = false;
    }
  }

  function runPpsrPrep(): void {
    const n = countLines(ppsrCardsFile);
    log(`PPSR dead-card list has ${n} card(s) ready in ppsr/input_cards.txt`);
    // Soft stage: prepare only. Batch PPSR is interactive; mark ready.
    state.message = n > 0
      ? `PPSR dead list ready (${n} card(s)). Open Batch Runner to process.`
      : 'PPSR dead list empty — no dead cards routed from PAYADV.';
  }

  /** WAREGO stage — WA rego checkout. Cards: config.cards, else the live list. */
  function startWarego(): boolean {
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
    if (cards.length > 0) {
      writeCheckoutCards(cards);
    } else {
      // Run WAREGO on the live list the PAYADV stage populated.
      const vault = safeJsonRead<any[]>(vaultFile, []);
      const liveCards = (Array.isArray(vault) ? vault : [])
        .filter((c) => c && c.card_number)
        .map((c) => ({
          card_number: String(c.card_number),
          mm: String(c.expiry_month ?? c.mm ?? ''),
          yy: String(c.expiry_year ?? c.yy ?? ''),
          cvv: String(c.cvv || ''),
          cardholder_name: String(c.cardholder_name || 'Cardholder'),
        }));
      if (liveCards.length > 0) {
        writeCheckoutCards(liveCards);
        log(`WAREGO: loaded ${liveCards.length} live-list card(s) into the checkout queue`);
      } else {
        log('WAREGO: no explicit cards and live list is empty — checkout will use its existing queue');
      }
    }

    const r = deps.startScript('checkout', deps.TSX, ['src/checkout.ts']);
    if (!r.success) {
      state.last_error = r.message || 'Failed to start WA rego checkout';
      return false;
    }
    return true;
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
    const order: FlowStageId[] = ['payadv', 'ppsr', 'warego', 'complete'];
    const flags = state.config.stages;
    const enabled: Record<string, boolean> = {
      payadv: flags.payadv,
      ppsr: flags.ppsr,
      warego: flags.warego,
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
          `Pipeline complete — live list ${state.counts.vault_cards}, dead list ${state.counts.ppsr_dead_cards}, checkout ok ${state.counts.checkout_success}`
        );
        return;
      }
      if (!enabled[next]) continue;

      if (next === 'payadv') {
        enterStage('payadv', 'Checking cards via Pay Advantage (live → live list, dead → dead list)');
        const { cards, source } = collectPayadvCards();
        log(`PAYADV card source: ${source} (${cards.length} card(s))`);
        if (cards.length === 0) {
          log('No cards to check — skipping PAYADV stage');
          continue;
        }
        void runPayadvStage(cards); // async; the tick loop advances when done
        return;
      }
      if (next === 'ppsr') {
        enterStage('ppsr', 'Preparing PPSR dead-card list');
        runPpsrPrep();
        refreshCounts();
        persist();
        // Auto-complete after prep — fall through to WAREGO in the same advance
        continue;
      }
      if (next === 'warego') {
        enterStage('warego', 'Starting WA rego checkout on the live list');
        if (!startWarego()) {
          finish('error', state.last_error || 'WAREGO failed to start');
          return;
        }
        return;
      }
    }

    refreshCounts();
    finish('complete', 'No further stages enabled');
  }

  function tick() {
    if (!state.running) return;
    try {
      refreshCounts();

      if (state.stage === 'payadv') {
        if (!payadvJob.active) {
          // Job finished — hand off to the next stage (PPSR → WAREGO).
          advanceFrom('payadv');
        } else {
          state.message =
            `PAYADV ${payadvJob.done}/${payadvJob.total} — live ${payadvJob.approved} · dead ${payadvJob.declined}` +
            (payadvJob.errors ? ` · errors ${payadvJob.errors}` : '');
          persist();
        }
        return;
      }

      if (state.stage === 'ppsr') {
        advanceFrom('ppsr');
        return;
      }

      if (state.stage === 'warego') {
        const running = deps.isProcessRunning('checkout');
        if (!running) {
          log(
            `WAREGO finished — success=${state.counts.checkout_success} failed=${state.counts.checkout_failed} live list=${state.counts.vault_cards}`
          );
          advanceFrom('warego');
        } else {
          state.message = `WAREGO running… queue=${state.counts.plates_queued}`;
          persist();
        }
        return;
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
    for (const key of ['rego_finder', 'checkout', 'bpoint', 'payadvantage'] as const) {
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
      stages: normalizeStages({ ...DEFAULT_CONFIG.stages, ...(partial?.stages || {}) }),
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
        payadv_approved: 0,
        payadv_declined: 0,
      },
      logs: [],
      last_error: null,
      message: 'Starting full payment flow…',
    };

    if (!cfg.stages.payadv && !cfg.stages.ppsr && !cfg.stages.warego) {
      state.running = false;
      state.last_error = 'Enable at least one stage';
      state.message = state.last_error;
      persist();
      return getPublicStatus();
    }

    log(
      `Start: payadv=${cfg.stages.payadv} ppsr=${cfg.stages.ppsr} warego=${cfg.stages.warego} term=${cfg.term} maxHits=${cfg.maxHits}`
    );
    persist();

    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, deps.tickMs ?? 2000);

    // Kick first stage
    advanceFrom('idle');
    return getPublicStatus();
  }

  function stop(): PaymentFlowStatus {
    if (!state.running && state.stage !== 'payadv' && state.stage !== 'warego') {
      state.message = 'Flow is not running';
      return getPublicStatus();
    }
    log('Stop requested — killing child stages');
    state.running = false; // aborts the in-process PAYADV job loop
    for (const key of ['rego_finder', 'checkout', 'bpoint', 'payadvantage']) {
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
      stages: normalizeStages(disk.stages),
    };
  }

  function setConfig(partial: Partial<PaymentFlowConfig>): PaymentFlowConfig {
    const next = {
      ...getConfig(),
      ...partial,
      stages: normalizeStages({ ...getConfig().stages, ...(partial.stages || {}) }),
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
