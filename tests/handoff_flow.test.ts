import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHandoffFlowController, type HandoffLaneResult } from '../src/handoff_flow.js';

function tmpDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
  const dataDir = path.join(root, 'data');
  const resultsDir = path.join(root, 'results');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'ppsr'), { recursive: true });
  return { root, dataDir, resultsDir };
}

const LIVE = (d = 'live'): HandoffLaneResult => ({ verdict: 'LIVE', detail: d });
const DEAD = (d = 'dead'): HandoffLaneResult => ({ verdict: 'DEAD', detail: d });
const ERR = (d = 'site error'): HandoffLaneResult => ({ verdict: 'ERROR', detail: d });

describe('handoff_flow controller', () => {
  let root: string;
  let dataDir: string;
  let resultsDir: string;

  beforeEach(() => {
    ({ root, dataDir, resultsDir } = tmpDirs());
  });

  function makeCtrl(lanes: {
    ppsr?: HandoffLaneResult | ((card: any) => HandoffLaneResult);
    warego?: HandoffLaneResult | ((card: any) => HandoffLaneResult);
    bikefacts?: HandoffLaneResult | ((card: any) => HandoffLaneResult);
  }) {
    const asFn = (v: any) => (typeof v === 'function' ? v : () => v);
    return createHandoffFlowController({
      rootDir: root,
      dataDir,
      resultsDir,
      PYTHON: 'python3',
      TSX: 'tsx',
      checkPpsrCard: async (card) => asFn(lanes.ppsr)(card),
      checkWaregoCard: async (card) => asFn(lanes.warego)(card),
      checkBikefactsCard: async (card) => asFn(lanes.bikefacts)(card),
      tickMs: 10,
    });
  }

  async function waitFor(predicate: () => boolean, ms = 4000): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  const CARDS = 'John|4564790011995921|03|27|157';

  it('route 1: PPSR live saves straight to BikeFacts live list', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE('ppsr ok') });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.stage).toBe('complete');
    expect(st.counts.bikefacts_live).toBe(1);
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(1);
    expect(lists.counts.warego_live).toBe(0);
    expect(lists.counts.dead).toBe(0);
    expect(lists.bikefacts_live[0].source).toBe('HANDOFF_PPSR');
    expect(st.trails[0].steps.map((s) => s.lane)).toEqual(['ppsr']);
    expect(st.trails[0].destination).toBe('bikefacts_live');
  });

  it('route 1: PPSR dead → BikeFacts live saves to BikeFacts live list', async () => {
    const ctrl = makeCtrl({ ppsr: DEAD('ppsr fail'), bikefacts: LIVE('bf ok') });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.bikefacts_live).toBe(1);
    expect(st.counts.dead).toBe(0);
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(1);
    expect(lists.bikefacts_live[0].source).toBe('HANDOFF_BIKEFACTS');
    expect(st.trails[0].steps.map((s) => s.lane)).toEqual(['ppsr', 'bikefacts']);
    expect(st.trails[0].destination).toBe('bikefacts_live');
  });

  it('route 1: PPSR dead → BikeFacts dead sends to the dead list', async () => {
    const ctrl = makeCtrl({ ppsr: DEAD(), bikefacts: DEAD() });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.dead).toBe(1);
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(0);
    expect(lists.counts.dead).toBe(1);
    const deadFile = fs.readFileSync(path.join(root, 'ppsr', 'input_cards.txt'), 'utf8');
    expect(deadFile).toContain('4564790011995921|03|27|157');
    expect(st.trails[0].destination).toBe('dead');
  });

  it('route 2: PPSR live → WA Rego live saves to WA Rego live list', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE(), warego: LIVE('wa ok') });
    ctrl.start({ route: 'ppsr_warego_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.warego_live).toBe(1);
    const lists = ctrl.getLists();
    expect(lists.counts.warego_live).toBe(1);
    expect(lists.counts.bikefacts_live).toBe(0);
    expect(lists.warego_live[0].source).toBe('HANDOFF_WAREGO');
    expect(st.trails[0].steps.map((s) => s.lane)).toEqual(['ppsr', 'warego']);
    expect(st.trails[0].destination).toBe('warego_live');
  });

  it('route 2: PPSR live → WA Rego dead sends to dead list (no BikeFacts run)', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE(), warego: DEAD() });
    ctrl.start({ route: 'ppsr_warego_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.dead).toBe(1);
    // BikeFacts lane must NOT be consulted on this path
    expect(st.trails[0].steps.map((s) => s.lane)).toEqual(['ppsr', 'warego']);
    expect(st.trails[0].destination).toBe('dead');
  });

  it('route 2: PPSR dead → BikeFacts live saves to BikeFacts live list', async () => {
    const ctrl = makeCtrl({ ppsr: DEAD(), bikefacts: LIVE() });
    ctrl.start({ route: 'ppsr_warego_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.bikefacts_live).toBe(1);
    expect(st.trails[0].steps.map((s) => s.lane)).toEqual(['ppsr', 'bikefacts']);
    expect(st.trails[0].destination).toBe('bikefacts_live');
  });

  it('route 2: PPSR dead → BikeFacts dead sends to dead list', async () => {
    const ctrl = makeCtrl({ ppsr: DEAD(), bikefacts: DEAD() });
    ctrl.start({ route: 'ppsr_warego_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    expect(ctrl.getStatus().counts.dead).toBe(1);
  });

  it('ERROR verdicts are unrouted — never misfiled as live or dead', async () => {
    const ctrl = makeCtrl({ ppsr: ERR('site down') });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.errors).toBe(1);
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(0);
    expect(lists.counts.dead).toBe(0);
    expect(st.trails[0].destination).toBe('unrouted');
  });

  it('mixed batch routes each card down its own path', async () => {
    // 3 cards: first PPSR-live, second PPSR-dead→BF-live, third PPSR-dead→BF-dead
    const ctrl = makeCtrl({
      ppsr: (card: any) => (card.card_number === '4564790011995921' ? LIVE() : DEAD()),
      bikefacts: (card: any) => (card.card_number === '5425233430109903' ? LIVE() : DEAD()),
    });
    ctrl.start({
      route: 'ppsr_bikefacts',
      cards: 'A|4564790011995921|03|27|157\nB|5425233430109903|12|28|123\nC|5555555555554444|01|29|456',
      delayMs: 0,
    });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const st = ctrl.getStatus();
    expect(st.counts.done).toBe(3);
    expect(st.counts.bikefacts_live).toBe(2);
    expect(st.counts.dead).toBe(1);
    expect(st.trails).toHaveLength(3);
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(2);
    expect(lists.counts.dead).toBe(1);
  });

  it('refuses to start with no valid cards', () => {
    const ctrl = makeCtrl({ ppsr: LIVE() });
    const st = ctrl.start({ route: 'ppsr_bikefacts', cards: 'not a card', delayMs: 0 });
    expect(st.running).toBe(false);
    expect(st.last_error).toMatch(/No valid cards/i);
  });

  it('stop mid-run halts before the next card', async () => {
    const ctrl = makeCtrl({
      ppsr: () => {
        setTimeout(() => ctrl.stop(), 5);
        return DEAD();
      },
      bikefacts: LIVE(),
    });
    ctrl.start({
      route: 'ppsr_bikefacts',
      cards: 'A|4564790011995921|03|27|157\nB|5425233430109903|12|28|123',
      delayMs: 50,
    });
    await waitFor(() => !ctrl.getStatus().running, 2000);
    const st = ctrl.getStatus();
    expect(st.stage).toBe('stopped');
    expect(st.counts.done).toBeLessThan(2);
  });

  it('dedupes live-list entries across runs', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE() });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const lists = ctrl.getLists();
    expect(lists.counts.bikefacts_live).toBe(1);
  });

  it('dedupes dead-list entries across runs', async () => {
    const ctrl = makeCtrl({ ppsr: DEAD(), bikefacts: DEAD() });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const deadLines = fs
      .readFileSync(path.join(root, 'ppsr', 'input_cards.txt'), 'utf8')
      .split('\n')
      .filter((l) => l.trim() === '4564790011995921|03|27|157');
    expect(deadLines).toHaveLength(1);
  });

  it('getLists redacts PANs to masked form', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE() });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    const lists = ctrl.getLists();
    expect(JSON.stringify(lists.bikefacts_live)).not.toContain('4564790011995921');
    expect(lists.bikefacts_live[0].card_masked).toMatch(/\*/);
    expect(lists.bikefacts_live[0].card_last4).toBe('5921');
  });

  it('clearList empties a live list', async () => {
    const ctrl = makeCtrl({ ppsr: LIVE() });
    ctrl.start({ route: 'ppsr_bikefacts', cards: CARDS, delayMs: 0 });
    await waitFor(() => ctrl.getStatus().stage === 'complete');
    expect(ctrl.getLists().counts.bikefacts_live).toBe(1);
    expect(ctrl.clearList('bikefacts_live')).toBe(true);
    expect(ctrl.getLists().counts.bikefacts_live).toBe(0);
  });
});
