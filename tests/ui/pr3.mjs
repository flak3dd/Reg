// PR3 verification: unified tabs, per-module nav, and the poll-leak fix.
import path from 'node:path';
import { BASE, OUT, check, launch, login } from './harness.mjs';

const MODULES = [
  ['mod-batch', 'PPSR/Batch'],
  ['mod-checkout', 'Checkout'],
  ['mod-top-checkouts', 'PAYADV'],
  ['mod-bikefacts', 'BikeFacts'],
  ['mod-boatfacts', 'BoatFacts'],
  ['mod-rego', 'Rego'],
  ['mod-logs', 'Logs'],
  ['mod-syslogs', 'Syslogs'],
];

export async function runPr3() {
  const browser = await launch();
  const { page, errors } = await login(browser);

  // ── Tab system unified ──
  const tabs = await page.evaluate(() => {
    const strips = [...document.querySelectorAll('.tab-strip')];
    const items = [...document.querySelectorAll('.tab-item')];
    return {
      strips: strips.length,
      legacy: document.querySelectorAll('.cardops-tab, .cardops-tabs').length,
      items: items.length,
      tablist: strips.filter(s => s.getAttribute('role') === 'tablist').length,
      selected: items.filter(i => i.hasAttribute('aria-selected')).length,
      controls: items.filter(i => i.getAttribute('aria-controls')).length,
    };
  });
  check('three tab strips, zero legacy markup', tabs.strips === 3 && tabs.legacy === 0, JSON.stringify(tabs));
  check('tab strips expose role=tablist', tabs.tablist === 3);
  check('all tab items have aria-selected', tabs.selected === tabs.items, `${tabs.selected}/${tabs.items}`);
  check('all tab items have aria-controls', tabs.controls === tabs.items, `${tabs.controls}/${tabs.items}`);

  // ── Per-module activation, dock state, strip sync ──
  for (const [id, label] of MODULES) {
    const nav = await page.evaluate((target) => {
      window.__nexus.navigateTo(target);
      return {
        active: document.querySelector('.module-view.active')?.id,
        hubHidden: document.getElementById('hub-portal').classList.contains('hidden'),
        dockCurrent: document.querySelectorAll('.dock-btn[aria-current="page"]').length,
      };
    }, id);
    check(`view ${label} activates`, nav.active === id, `active=${nav.active}`);
    check(`view ${label} <=1 dock aria-current`, nav.dockCurrent <= 1, String(nav.dockCurrent));

    const sync = await page.evaluate(() => {
      const sigs = [...document.querySelectorAll('.tab-strip')].map(s =>
        [...s.querySelectorAll('.tab-item')].find(b => b.getAttribute('aria-selected') === 'true')?.dataset.coopTab || null);
      return { sigs, agree: new Set(sigs).size === 1 };
    });
    check(`view ${label} tab strips in sync`, sync.agree, JSON.stringify(sync.sigs));
    await page.screenshot({ path: path.join(OUT, `view-${id}.png`) });
  }

  // ── Poll leak: network-level orphan detection ──
  const counts = {};
  page.on('request', r => {
    try {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/')) counts[u.pathname] = (counts[u.pathname] || 0) + 1;
    } catch {}
  });

  await page.evaluate(() => window.__nexus.navigateTo('mod-checkout'));
  await page.waitForTimeout(3500);
  const during = { ...counts };
  Object.keys(counts).forEach(k => delete counts[k]);

  await page.evaluate(() => window.__nexus.navigateTo('home'));
  await page.waitForTimeout(3500);
  const after = { ...counts };

  const leaks = Object.entries(after).filter(([k, v]) =>
    v > 0 && /checkout|handoff|vault|ppsr\/queue/i.test(k));
  check('checkout polling stops after leaving module',
    leaks.length === 0, leaks.length ? JSON.stringify(leaks) : 'no orphan requests');
  check('checkout polling was active while on module',
    Object.keys(during).length > 0, `${Object.keys(during).length} endpoints polled`);

  // Registry-level confirmation of the same fact
  const registryAfterHome = await page.evaluate(() => window.__nexus.pollState());
  const runningAfterHome = Object.entries(registryAfterHome).filter(([, v]) => v.running);
  check('poll registry has no timers running off-module',
    runningAfterHome.length === 0,
    runningAfterHome.length ? JSON.stringify(runningAfterHome) : 'all stopped');
  check('poll registry declared all six loops',
    Object.keys(registryAfterHome).length === 6,
    Object.keys(registryAfterHome).join(','));

  // ── Rego module poll ownership ──
  Object.keys(counts).forEach(k => delete counts[k]);
  await page.evaluate(() => window.__nexus.navigateTo('mod-rego'));
  await page.waitForTimeout(2500);
  const regoDuring = { ...counts };
  Object.keys(counts).forEach(k => delete counts[k]);
  await page.evaluate(() => window.__nexus.navigateTo('mod-logs'));
  await page.waitForTimeout(2500);
  const regoAfter = Object.entries(counts).filter(([k, v]) =>
    v > 0 && /rego\/(status|logs)/i.test(k));
  check('rego polling stops after leaving module',
    regoAfter.length === 0, regoAfter.length ? JSON.stringify(regoAfter) : 'no orphan requests');

  // ── Facts modules share one renderer ──
  const factsRaw = await page.evaluate(() => window.__nexus.factsRenderers());
  const facts = {
    bike: factsRaw.bike === 'function',
    boat: factsRaw.boat === 'function',
    shared: factsRaw.shared === 'function',
    parseShared: factsRaw.parse === 'function',
  };
  check('BikeFacts/BoatFacts share one factory',
    facts.bike && facts.boat && facts.shared && facts.parseShared, JSON.stringify(facts));

  await browser.close();
  return errors;
}
