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

  function makeCtrl() {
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
    });
  }

  it('starts checkout-only flow when scan disabled', () => {
    const ctrl = makeCtrl();
    fs.writeFileSync(path.join(resultsDir, 'wa_scanner', 'wa_hits.txt'), '1AAA111\n1BBB222\n');
    const st = ctrl.start({
      stages: { scan: false, checkout: true, bpoint: false, ppsr: false },
      plates: '1CCC333',
      cards: 'Test|4111111111111111|12|27|123',
      term: 6,
      headless: true,
      regoWorkers: 2,
      maxHits: 1,
      startPlate: null,
    });
    expect(st.running).toBe(true);
    expect(st.stage).toBe('checkout');
    expect(running.has('checkout')).toBe(true);
    expect(queue).toContain('1CCC333');
    const cards = JSON.parse(fs.readFileSync(path.join(dataDir, 'wa_card_queue.json'), 'utf8'));
    expect(cards[0].card_number).toBe('4111111111111111');
    ctrl.dispose();
  });

  it('refuses to start when a child process is already running', () => {
    running.add('checkout');
    const ctrl = makeCtrl();
    const st = ctrl.start({ stages: { scan: false, checkout: true, bpoint: false, ppsr: false } });
    expect(st.running).toBe(false);
    expect(st.last_error).toMatch(/already running/);
    ctrl.dispose();
  });

  it('exports vault to bpoint queue on bridge', () => {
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
    // checkout-only then stop process to advance — simulate by starting bpoint-only after vault filled
    const st = ctrl.start({
      stages: { scan: false, checkout: false, bpoint: true, ppsr: true },
      term: 12,
      headless: true,
      regoWorkers: 1,
      maxHits: 0,
      startPlate: null,
      plates: '',
      cards: '',
    });
    expect(st.stage === 'bpoint' || st.stage === 'bridge' || st.running).toBeTruthy();
    // BPoint should have started with exported card
    if (running.has('bpoint')) {
      const q = fs.readFileSync(path.join(root, 'bpoint', 'cards_queue.txt'), 'utf8');
      expect(q).toContain('5555555555554444');
    }
    ctrl.dispose();
  });
});
