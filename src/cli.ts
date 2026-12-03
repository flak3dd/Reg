/**
 * RegoOps node CLI — first-class commands for the WA Rego / WAREGO checker
 * and the full payment-flow pipeline.
 *
 * Usage:
 *   npx tsx src/cli.ts --help
 *   npx tsx src/cli.ts checkout --plates "1BOG659\n1BOG801" --term 12
 *   npx tsx src/cli.ts scan --start --workers 5
 *   npx tsx src/cli.ts flow:start --cards "Harry Anderson|4631770080000000|12|28|000"
 *   npx tsx src/cli.ts flow:status
 *   npx tsx src/cli.ts flow:stop
 *   npx tsx src/cli.ts stop --checkout
 *   npx tsx src/cli.ts status
 *
 * Environment (same as the dashboard / checkout.ts):
 *   CHECKOUT_TERM, HEADLESS, BPOINT_*, BRIGHTDATA_*, AI_*
 *
 * Legacy shell compatibility:
 *   run_checkout.sh -> npx tsx src/checkout.ts  (unchanged)
 *   run_checkout_sandbox.ts -> isolated superserve microVM (unchanged)
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import {
  getQueue as plateGetQueue,
  setQueue as plateSetQueue,
} from './plate_store.js';
import {
  writeJsonFile,
  extractCardsFromText,
  capCardholderName,
} from './checkout_helpers.js';
import {
  createPaymentFlowController,
  type PaymentFlowController,
} from './payment_flow.js';
import {
  startScript,
  stopScript,
  setBroadcastHook,
  processes,
} from './process_runner.js';
import { pythonExecutable } from './python.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const resultsDir = path.join(rootDir, 'results');
const TSX = path.join(rootDir, 'node_modules', '.bin', 'tsx');

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

function plural(n: number, unit = 'item'): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function print(msg: string): void {
  console.log(msg);
}

function green(msg: string): void {
  console.log(`\x1b[32m${msg}\x1b[0m`);
}

function red(msg: string): void {
  console.log(`\x1b[31m${msg}\x1b[0m`);
}

function yellow(msg: string): void {
  console.log(`\x1b[33m${msg}\x1b[0m`);
}

function section(msg: string): void {
  console.log(`\n\x1b[1m${msg}\x1b[22m`);
}

// Read checkout results JSON tail (live/fail only — mirrors the dashboard UI).
function readCheckoutResultsTail(count = 20): any[] {
  const file = path.join(resultsDir, 'wa_checkout', 'wa_checkout_results.json');
  try {
    if (!fs.existsSync(file)) return [];
    const all = JSON.parse(fs.readFileSync(file, 'utf8')) as any[];
    const liveOrFail = all.filter((r) =>
      ['SUCCESS', 'FAILED', 'SUBMIT_NOT_CONFIRMED'].includes(
        String(r?.status || '').toUpperCase()
      )
    );
    return liveOrFail.slice(-count);
  } catch {
    return [];
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Subcommand: checkout (WAREGO)
// ────────────────────────────────────────────────────────────────────────────

function cmdCheckout(args: any): number {
  section('WA Interactive Checkout (WAREGO)');

  const term = Number(args.term ?? process.env.CHECKOUT_TERM ?? 12) || 12;
  const headlessRaw = String(args.headless ?? process.env.HEADLESS ?? 'true').toLowerCase();
  const headless = !['0', 'false', 'no', 'off'].includes(headlessRaw);
  const platesRaw = typeof args.plates === 'string' ? args.plates : '';
  const cardsRaw = typeof args.cards === 'string' ? args.cards : '';

  // ── Plates ──────────────────────────────────────────────────────────────
  if (platesRaw.trim()) {
    const list = platesRaw
      .split(/[\n,]+/)
      .map((p: string) => p.trim().toUpperCase())
      .filter(Boolean);
    if (list.length === 0) {
      red('No plates parsed from --plates.');
      return 1;
    }
    plateSetQueue(list, { source: 'manual', markQueued: true });
    green(`Plates set: ${plural(list.length)}`);
  } else {
    const queue = plateGetQueue();
    if (queue.length === 0) {
      red('No plates in queue. Pass --plates or queue plates first (plate_store).');
      return 1;
    }
    green(`Using ${plural(queue.length)} plates from existing queue.`);
  }

  // ── Cards ───────────────────────────────────────────────────────────────
  // checkout.ts requires a card queue (wa_card_queue.json) before it runs.
  // Build one from --cards (name|number|mm|yy|cvv lines) or the live vault
  // (live_card_vault.json) — same contract as payment_flow.ts startWarego().
  const cardQueueFile = path.join(dataDir, 'wa_card_queue.json');
  const vaultFile = path.join(dataDir, 'live_card_vault.json');
  let cards: any[] = [];
  if (cardsRaw.trim()) {
    cards = extractCardsFromText(cardsRaw).map((c) => ({
      card_number: String(c.card_number || '').replace(/[\s-]/g, ''),
      mm: String(c.expiry_month || '').padStart(2, '0'),
      yy: String(c.expiry_year || ''),
      cvv: String(c.cvv || ''),
      cardholder_name: capCardholderName(c.cardholder_name || 'Unknown'),
    }));
    if (cards.length === 0) {
      red('No cards parsed from --cards. Expected name|number|mm|yy|cvv lines.');
      return 1;
    }
    green(`Cards loaded: ${plural(cards.length)}`);
  } else if (fs.existsSync(cardQueueFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(cardQueueFile, 'utf8'));
      if (Array.isArray(existing) && existing.length > 0) {
        cards = existing;
        green(`Using ${plural(cards.length)} cards from existing card queue.`);
      }
    } catch {}
  }
  if (cards.length === 0) {
    // Fall back to the live vault (same as flow:start WAREGO stage).
    let vault: any[] = [];
    if (fs.existsSync(vaultFile)) {
      try { vault = JSON.parse(fs.readFileSync(vaultFile, 'utf8')); } catch {}
    }
    cards = (Array.isArray(vault) ? vault : [])
      .filter((c) => c && c.card_number)
      .map((c) => ({
        card_number: String(c.card_number),
        mm: String(c.expiry_month ?? c.mm ?? ''),
        yy: String(c.expiry_year ?? c.yy ?? ''),
        cvv: String(c.cvv || ''),
        cardholder_name: capCardholderName(
          c.cardholder_name || c.holderName || c.name || 'Unknown'
        ),
      }));
    if (cards.length > 0) {
      green(`Cards loaded from live vault: ${plural(cards.length)}`);
    }
  }
  if (cards.length === 0) {
    red(
      'No cards available. Pass --cards "Name|4111111111111111|12|28|000" or add\n' +
        'cards to data/wa_card_queue.json / live_card_vault.json.'
    );
    return 1;
  }

  // ── Persist config files checkout.ts reads (same as dashboard start) ────
  writeJsonFile(path.join(dataDir, 'wa_checkout_term.json'), { term });
  writeJsonFile(path.join(dataDir, 'wa_headless.json'), { headless });
  writeJsonFile(cardQueueFile, cards);
  for (const stale of [
    'wa_pending_payment.json',
    'wa_selected_card.json',
    'wa_retest_mode.json',
  ]) {
    try { fs.unlinkSync(path.join(dataDir, stale)); } catch {}
  }

  // ── Spawn via the shared runner (same key the dashboard uses) ───────────
  const result = startScript('checkout', TSX, ['src/checkout.ts']);
  if (!result.success) {
    red(result.message || 'Failed to start checkout.');
    return 1;
  }
  green(
    `Checkout started (PID ${result.pid}) — ${plural(plateGetQueue().length)} plates queued.`
  );
  console.log('Follow: npx tsx src/cli.ts status   |   Stop: npx tsx src/cli.ts stop');
  return 0;
}

// ────────────────────────────────────────────────────────────────────────────
// Subcommand: stop
// ────────────────────────────────────────────────────────────────────────────

function cmdStop(args: any): number {
  section('Stop Automation');
  const keys: string[] = [];
  if (args.checkout) keys.push('checkout');
  if (args.scan || args.scanner) keys.push('scanner');
  if (args.rego || args['rego-finder']) keys.push('rego_finder');
  if (args.bpoint) keys.push('bpoint');
  if (args.payadvantage) keys.push('payadvantage');
  if (args.all) {
    keys.push('checkout', 'scanner', 'rego_finder', 'bpoint', 'payadvantage');
  }
  if (keys.length === 0) keys.push('checkout'); // default: the WAREGO checker

  for (const key of keys) {
    const r = stopScript(key);
    if (r.success) {
      green(`${key}: stop signalled.`);
    } else {
      yellow(`${key}: ${r.message}`);
    }
  }
  return 0;
}

// ────────────────────────────────────────────────────────────────────────────
// Subcommand: status
// ────────────────────────────────────────────────────────────────────────────

function cmdStatus(): number {
  section('RegoOps Status');
  const checkoutRunning = processes.has('checkout');
  const queue = plateGetQueue();

  print(`Checkout (WAREGO): ${checkoutRunning ? 'RUNNING' : 'idle'}`);
  if (checkoutRunning) {
    const info = processes.get('checkout');
    if (info) {
      const secs = Math.round((Date.now() - info.startTime) / 1000);
      print(`  PID ${info.process.pid}, running ${secs}s`);
    }
  }
  print(`Plate queue: ${plural(queue.length)}`);
  if (queue.length > 0) {
    print(`  Next: ${queue.slice(0, 5).join(', ')}${queue.length > 5 ? ', …' : ''}`);
  }

  const recent = readCheckoutResultsTail(5);
  print(`Recent checkout results (live/fail, last ${recent.length}):`);
  for (const r of recent.slice().reverse()) {
    const st = String(r?.status || '').toUpperCase().padEnd(20);
    const plate = String(r?.plate || '').padEnd(10);
    const l4 = String(r?.card_last4 || r?.card_number || '').slice(-4);
    print(`  ${st} ${plate} ****${l4}`);
  }
  if (recent.length === 0) print('  (none)');

  const otherKeys = [...processes.entries()].filter(([k]) => k !== 'checkout');
  if (otherKeys.length > 0) {
    print('Other processes:');
    for (const [k, v] of otherKeys) {
      print(`  ${k.padEnd(14)} ${v.status}`);
    }
  }
  return 0;
}

// ────────────────────────────────────────────────────────────────────────────
// Subcommands: flow:start / flow:stop / flow:status
// ────────────────────────────────────────────────────────────────────────────

function buildPaymentFlowController(): PaymentFlowController {
  return createPaymentFlowController({
    rootDir,
    dataDir,
    resultsDir,
    TSX,
    isProcessRunning: (key) => processes.has(key),
    startScript,
    stopScript,
    saveQueue: (plates, source) =>
      plateSetQueue(plates, { source: source || 'import', markQueued: true }),
    getQueue: plateGetQueue,
  });
}

function cmdFlowStart(args: any): number {
  section('Full Payment Flow — Start');
  const controller = buildPaymentFlowController();

  const stages = {
    payadv: args.payadv !== false,
    ppsr: args.ppsr !== false,
    warego: args['no-warego'] ? false : args.warego !== false,
  };
  const term = (Number(args.term ?? 12) || 12) as 3 | 6 | 12;
  if (![3, 6, 12].includes(term)) {
    // term=1 is also accepted by checkout_helpers but the flow config allows 3|6|12
    // fall through; checkout_helpers.getSelectedTerm() accepts 1 too.
  }
  const headless =
    args.headless === undefined ? undefined : !['0', 'false', 'no', 'off'].includes(String(args.headless).toLowerCase());
  const cards = typeof args.cards === 'string' ? args.cards : '';
  const plates = typeof args.plates === 'string' ? args.plates : '';
  const startPlate = (args['start-plate'] ?? args.startPlate ?? null) as string | null;

  const status = controller.start({
    stages,
    term,
    headless,
    regoWorkers: Number(args['rego-workers'] ?? args.regoWorkers ?? 3) || 3,
    maxHits: Number(args['max-hits'] ?? args.maxHits ?? 0) || 0,
    startPlate,
    plates,
    cards,
  });

  if (status.last_error && !status.running && status.stage === 'idle') {
    red(`Flow start failed: ${status.last_error}`);
    return 1;
  }

  green(`Flow started — stage: ${status.stage}`);
  print(`  stages: payadv=${stages.payadv} ppsr=${stages.ppsr} warego=${stages.warego}`);
  print(`  term=${term} headless=${headless ?? 'default(true)'}`);
  if (cards) print(`  cards: ${plural(extractCardsFromText(cards).length)}`);
  if (plates) print(`  plates: ${plural(plates.split(/[\n,]+/).filter(Boolean).length)}`);
  console.log('Follow: npx tsx src/cli.ts flow:status   |   Stop: npx tsx src/cli.ts flow:stop');
  return 0;
}

function cmdFlowStop(): number {
  section('Full Payment Flow — Stop');
  const controller = buildPaymentFlowController();
  const status = controller.stop();
  if (status.running) {
    yellow('Flow stopping (children killed async).');
  } else {
    green(`Flow stopped. Stage: ${status.stage}.`);
  }
  return 0;
}

function cmdFlowStatus(): number {
  section('Full Payment Flow — Status');
  const controller = buildPaymentFlowController();
  const status = controller.getStatus();
  print(`Running: ${status.running ? 'yes' : 'no'}`);
  print(`Stage: ${status.stage}`);
  print(`Message: ${status.message || '—'}`);
  const c = status.counts;
  print('Counts:');
  print(`  plates_queued:    ${c.plates_queued}`);
  print(`  rego_hits:        ${c.rego_hits}`);
  print(`  checkout_success: ${c.checkout_success}`);
  print(`  checkout_failed:  ${c.checkout_failed}`);
  print(`  vault_cards:      ${c.vault_cards}`);
  print(`  ppsr_dead_cards:  ${c.ppsr_dead_cards}`);
  print(`  payadv_approved:  ${c.payadv_approved}`);
  print(`  payadv_declined:  ${c.payadv_declined}`);
  if (status.history.length > 0) {
    print('Recent stages:');
    for (const h of status.history.slice(-8)) {
      print(`  ${(h.at || '').slice(11, 19)}  ${h.stage.padEnd(10)} ${h.detail}`);
    }
  }
  return 0;
}

// ────────────────────────────────────────────────────────────────────────────
// Subcommand: scan (WA plate finder — feeds checkout queue via hits)
// ────────────────────────────────────────────────────────────────────────────

function cmdScan(args: any): number {
  section('WA Plate Scanner');
  if (!args.start) {
    console.log('Pass --start to begin scanning (or --help for usage).');
    return 1;
  }
  const workers = Number(args.workers ?? 5) || 5;
  const startPlate = (args.plate ?? args['start-plate'] ?? null) as string | null;
  const maxHits = Number(args['max-hits'] ?? 0) || 0;
  const maxPlates = Number(args['max-plates'] ?? 0) || 0;

  // The TS port (src/rego_finder.ts) supports the same flags as the Python one.
  const result = startScript('rego_finder', 'npx', [
    'tsx',
    'src/rego_finder.ts',
    '--start',
    ...(startPlate ? ['--plate', String(startPlate)] : []),
    '--workers',
    String(workers),
    '--max-hits',
    String(maxHits),
    '--max-plates',
    String(maxPlates),
  ]);
  if (!result.success) {
    red(result.message || 'Failed to start scanner.');
    return 1;
  }
  green(`Scanner started (PID ${result.pid}) — ${workers} workers.`);
  return 0;
}

// ────────────────────────────────────────────────────────────────────────────
// argparse + main
// ────────────────────────────────────────────────────────────────────────────

function parseCli(argv: string[]): any {
  const args: any = { _: [] };
  let i = 0;
  for (i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      args._.push(a);
    } else if (a === '--version' || a === '-v') {
      args._.push(a);
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const nxt = argv[i + 1];
      const val = nxt && !nxt.startsWith('--') && nxt !== '' ? argv[++i] : true;
      args[key] = val;
    } else {
      args._.push(a);
    }
  }
  return args;
}

function main(): number {
  const args = parseCli(process.argv.slice(2));
  const sub = args._[0] ?? '';

  if (args._.includes('--help') || args._.includes('-h')) {
    printHelp();
    return 0;
  }
  if (args._.includes('--version') || args._.includes('-v')) {
    printVersion();
    return 0;
  }

  if (sub === 'checkout') return cmdCheckout(args);
  if (sub === 'stop') return cmdStop(args);
  if (sub === 'status') return cmdStatus();
  if (sub === 'flow:start' || sub === 'flow-start') return cmdFlowStart(args);
  if (sub === 'flow:stop' || sub === 'flow-stop') return cmdFlowStop();
  if (sub === 'flow:status' || sub === 'flow-status') return cmdFlowStatus();
  if (sub === 'scan') return cmdScan(args);

  printHelp();
  return 1;
}

function printHelp() {
  console.log(`
RegoOps CLI — WA Rego / WAREGO checker & payment-flow integration
==================================================================

  npx tsx src/cli.ts checkout --plates "1BOG659\\n1BOG801" --term 12
  npx tsx src/cli.ts checkout --cards "Harry Anderson|4631770080000000|12|28|000"
  npx tsx src/cli.ts stop                        # stop checkout (default)
  npx tsx src/cli.ts stop --checkout             # same
  npx tsx src/cli.ts stop --scan
  npx tsx src/cli.ts status                      # plate queue + recent results
  npx tsx src/cli.ts flow:start --cards "...|...|...|...|..."
  npx tsx src/cli.ts flow:stop
  npx tsx src/cli.ts flow:status
  npx tsx src/cli.ts scan --start --workers 5    # WA rego plate finder

Payments flow stages (flow:start):
  --payadv     Pay Advantage card check  (default: on)
  --ppsr       PPSR dead-card prep       (default: on)
  --warego     WA rego checkout          (default: on)

Checkout options:
  --plates   Newline/comma-separated plates (overrides queue)
  --term     3 | 6 | 12 months            (default: 12)
  --headless true | false                 (default: true)
  --cards    name|number|mm|yy|cvv lines  (or paste full text)

Environment (same as dashboard / checkout.ts):
  CHECKOUT_TERM, HEADLESS, BPOINT_*, BRIGHTDATA_*, AI_*

Legacy shell scripts are unchanged:
  ./run_checkout.sh         -> npx tsx src/checkout.ts
  npx tsx scripts/run_checkout_sandbox.ts  -> isolated microVM
`);
}

function printVersion() {
  let v = '1.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    v = String(pkg.version ?? v);
  } catch {}
  console.log(`rego-cli v${v}  (rego-ppsr-dashboard)`);
}

const exitCode = main();
process.exit(exitCode);




