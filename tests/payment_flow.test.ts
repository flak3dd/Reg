import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createPaymentFlowController } from '../src/payment_flow.js';

function tmpDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-'));
  const dataDir = path.join(root, 'data');
  const resultsDir = path.join(root, 'results');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(resultsDir, 'wa_scanner'), { recursive: true });
  fs.mkdirSync(path.join(resultsDir, 'wa_checkout'), { recursive: true });
  fs.mkdirSync(path.join(resultsDir, 'bpoint'), { recursive: true });
  fs.mkdirSync(path.join(root, 'ppsr'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bpoint'), { recursive: true });
  return { root, dataDir, resultsDir };
}

describe('payment_flow controller', () => {
  let root: string;
  let dataDir: string;
  let resultsDir: string;
  let running: Set<string>;
  let queue: string[];

  beforeEach(() => {
    ({ root, dataDir, resultsDir } = tmpDirs());
    running = new Set();
    queue = [];
  });

  function makeCtrl(opts: { checkCard?: any } = {}) {
    return createPaymentFlowController({
      rootDir: root,
      dataDir,
      resultsDir,
      isProcessRunning: (k) => running.has(k),
      startScript: (key) => {
        if (running.has(key)) return { success: false, message: `${key} is already running` };
        running.add(key);
        return { success: true };
      },
      stopScript: (key) => {
        running.delete(key);
        return { success: true };
      },
      saveQueue: (plates) => {
        queue = [...plates];
      },
      getQueue: () => queue,
      tickMs: 20,
      ...(opts.checkCard ? { checkCard: opts.checkCard } : {}),
    });
  }

  /** Poll getStatus until the stage leaves `from` (or timeout). */
  async function waitForStage(ctrl: any, notStage: string, ms = 3000): Promise<any> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const st = ctrl.getStatus();
      if (st.stage !== notStage) return st;
      await new Promise((r) => setTimeout(r, 15));
    }
    return ctrl.getStatus();
  }

  it('starts warego-only flow when payadv/ppsr disabled', () => {
    const ctrl = makeCtrl();
    fs.writeFileSync(path.join(resultsDir, 'wa_scanner', 'wa_hits.txt'), '1AAA111\n1BBB222\n');
    const st = ctrl.start({
      stages: { payadv: false, ppsr: false, warego: true },
      plates: '1CCC333',
      cards: 'Test|4111111111111111|12|27|123',
      term: 6,
      headless: true,
      regoWorkers: 2,
      maxHits: 1,
      startPlate: null,
    });
    expect(st.running).toBe(true);
    expect(st.stage).toBe('warego');
    expect(running.has('checkout')).toBe(true);
    expect(queue).toContain('1CCC333');
    const cards = JSON.parse(fs.readFileSync(path.join(dataDir, 'wa_card_queue.json'), 'utf8'));
    expect(cards[0].card_number).toBe('4111111111111111');
    ctrl.dispose();
  });

  it('auto-extracts multiple cards from pasted dump text into the queue', () => {
    const ctrl = makeCtrl();
    const st = ctrl.start({
      stages: { payadv: false, ppsr: false, warego: true },
      plates: '1DDD444',
      cards: 'CCNUM: 4639251018743898CVV: 784EXP DATE: 05/28FULL NAME: Scott GuthrieCCNUM: 4639251022740948CVV: 849EXP DATE: 06/29',
      term: 6,
      headless: true,
      regoWorkers: 1,
      maxHits: 1,
      startPlate: null,
    });
    expect(st.running).toBe(true);
    const cards = JSON.parse(fs.readFileSync(path.join(dataDir, 'wa_card_queue.json'), 'utf8'));
    expect(cards).toHaveLength(2);
    expect(cards[0].card_number).toBe('4639251018743898');
    expect(cards[0].mm).toBe('05');
    expect(cards[0].yy).toBe('28');
    expect(cards[0].cvv).toBe('784');
    expect(cards[0].cardholder_name).toBe('Scott Guthrie');
    expect(cards[1].card_number).toBe('4639251022740948');
    expect(cards[1].cvv).toBe('849');
    ctrl.dispose();
  });

  it('refuses to start when a child process is already running', () => {
    running.add('checkout');
    const ctrl = makeCtrl();
    const st = ctrl.start({ stages: { payadv: false, ppsr: false, warego: true } });
    expect(st.running).toBe(false);
    expect(st.last_error).toMatch(/already running/);
    ctrl.dispose();
  });

  it('PAYADV stage routes live cards to the live list and dead cards to the dead list', async () => {
    const checkCard = vi.fn(async (card: any) =>
      card.card_number === '4111111111111111'
        ? { outcome: 'APPROVED', details: 'Payment approved' }
        : { outcome: 'DECLINED', details: 'Declined. [declined]' }
    );
    const ctrl = makeCtrl({ checkCard });
    const st = ctrl.start({
      stages: { payadv: true, ppsr: false, warego: false },
      cards: 'Live Card|4111111111111111|12|27|123\nDead Card|4242424242424242|11|26|456',
    });
    expect(st.running).toBe(true);
    expect(st.stage).toBe('payadv');

    const final = await waitForStage(ctrl, 'payadv');
    expect(final.stage).toBe('complete');
    expect(checkCard).toHaveBeenCalledTimes(2);

    // Live card → live list (vault) with the flow source tag
    const vault = JSON.parse(fs.readFileSync(path.join(dataDir, 'live_card_vault.json'), 'utf8'));
    expect(vault).toHaveLength(1);
    expect(vault[0].card_number).toBe('4111111111111111');
    expect(vault[0].source_plate).toBe('FLOW_PAYADV');

    // Dead card → dead list (ppsr/input_cards.txt) in pan|mm|yy|cvv form
    const dead = fs.readFileSync(path.join(root, 'ppsr', 'input_cards.txt'), 'utf8');
    expect(dead).toContain('4242424242424242|11|26|456');
    expect(dead).not.toContain('4111111111111111');

    // Counts reflect the routing
    expect(final.counts.payadv_approved).toBe(1);
    expect(final.counts.payadv_declined).toBe(1);
    expect(final.counts.vault_cards).toBe(1);
    expect(final.counts.ppsr_dead_cards).toBe(1);
    ctrl.dispose();
  });

  it('PAYADV does not duplicate cards already on the dead list', async () => {
    fs.writeFileSync(path.join(root, 'ppsr', 'input_cards.txt'), '4242424242424242|11|26|456\n');
    const checkCard = vi.fn(async () => ({ outcome: 'DECLINED', details: 'Declined.' }));
    const ctrl = makeCtrl({ checkCard });
    ctrl.start({
      stages: { payadv: true, ppsr: false, warego: false },
      cards: 'Dead Card|4242424242424242|11|26|456',
    });
    const final = await waitForStage(ctrl, 'payadv');
    const dead = fs.readFileSync(path.join(root, 'ppsr', 'input_cards.txt'), 'utf8');
    expect(dead.trim().split('\n')).toHaveLength(1); // deduped
    ctrl.dispose();
  });

  it('WAREGO loads the live list when no explicit cards are configured', () => {
    const ctrl = makeCtrl();
    fs.writeFileSync(
      path.join(dataDir, 'live_card_vault.json'),
      JSON.stringify([
        {
          card_number: '5555555555554444',
          expiry_month: '01',
          expiry_year: '29',
          cvv: '999',
          cardholder_name: 'Vault Card',
        },
      ])
    );
    const st = ctrl.start({
      stages: { payadv: false, ppsr: false, warego: true },
      plates: '1EEE555',
      cards: '',
    });
    expect(st.stage).toBe('warego');
    expect(running.has('checkout')).toBe(true);
    const cards = JSON.parse(fs.readFileSync(path.join(dataDir, 'wa_card_queue.json'), 'utf8'));
    expect(cards).toHaveLength(1);
    expect(cards[0].card_number).toBe('5555555555554444');
    expect(cards[0].mm).toBe('01');
    expect(cards[0].yy).toBe('29');
    ctrl.dispose();
  });

  it('maps legacy checkout/scan/bpoint stage flags onto the new pipeline', () => {
    const ctrl = makeCtrl();
    const st = ctrl.start({
      stages: { scan: true, checkout: true, bpoint: true, ppsr: false } as any,
      plates: '1FFF666',
      cards: '',
    });
    // Legacy checkout → warego; payadv defaults on but has no cards → skipped;
    // the flow lands on warego with the checkout child running.
    expect(st.config.stages.warego).toBe(true);
    expect(st.config.stages.payadv).toBe(true);
    expect(st.stage).toBe('warego');
    expect(running.has('checkout')).toBe(true);
    ctrl.dispose();
  });

  it('stops the flow and aborts the PAYADV job', async () => {
    let calls = 0;
    const checkCard = vi.fn(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 40));
      return { outcome: 'APPROVED', details: 'approved' };
    });
    const ctrl = makeCtrl({ checkCard });
    ctrl.start({
      stages: { payadv: true, ppsr: false, warego: false },
      cards: 'A|4111111111111111|12|27|123\nB|4242424242424242|11|26|456\nC|5555555555554444|01|29|999',
    });
    await new Promise((r) => setTimeout(r, 80));
    const stopped = ctrl.stop();
    expect(stopped.running).toBe(false);
    expect(stopped.stage).toBe('stopped');
    const callsAtStop = calls;
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toBeLessThanOrEqual(callsAtStop + 1); // loop aborted (at most one in-flight check)
    ctrl.dispose();
  });
});
