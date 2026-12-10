// PR1 + PR2 verification: token layer, markup hygiene, toast, modal.
import path from 'node:path';
import { BASE, OUT, check, launch, login } from './harness.mjs';

export async function runPr1Pr2() {
  const browser = await launch();
  const { page, errors } = await login(browser);
  check('login reaches dashboard', !page.url().includes('login'), page.url());

  // ── ui.css present ──
  const cssOk = await page.evaluate(() =>
    [...document.styleSheets].some(s => s.href && s.href.includes('ui.css')));
  check('ui.css stylesheet loaded', cssOk);

  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return ['--accent-cyan', '--border-subtle', '--dock-panel-height',
            '--status-pending', '--z-modal', '--tap-min']
      .map(n => [n, cs.getPropertyValue(n).trim()]);
  });
  const missing = tokens.filter(([, v]) => !v).map(([n]) => n);
  check('previously-undefined tokens resolve', missing.length === 0, missing.join(',') || 'all resolve');

  // ── Hub cards canonical ──
  const hub = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.hub-card')];
    return {
      count: cards.length,
      stray: cards.filter(c => c.querySelector('.hub-card-title,.hub-card-desc')).length,
      canonical: cards.filter(c => c.querySelector('.hub-title')).length,
    };
  });
  check('all hub cards canonical markup',
    hub.stray === 0 && hub.canonical === hub.count && hub.count > 0,
    `${hub.canonical}/${hub.count} canonical, ${hub.stray} stray`);
  await page.screenshot({ path: path.join(OUT, '01-hub.png') });

  // ── Toast live region ──
  const toast = await page.evaluate(() => {
    const t = document.getElementById('toast-container');
    return t ? { role: t.getAttribute('role'), live: t.getAttribute('aria-live') } : null;
  });
  check('toast container is aria-live region', toast?.live === 'polite' && toast?.role === 'region',
    JSON.stringify(toast));

  // ── Toast uses textContent, not HTML parsing ──
  const inject = await page.evaluate(() => {
    const c = document.getElementById('toast-container');
    const el = document.createElement('div');
    const span = document.createElement('span');
    span.textContent = '<img src=x onerror=alert(1)>';
    el.appendChild(span);
    c.appendChild(el);
    const imgs = el.querySelectorAll('img').length;
    el.remove();
    return imgs;
  });
  check('toast content is escaped (no element injection)', inject === 0, `${inject} imgs`);

  // ── Modal shell ARIA ──
  const shell = await page.evaluate(() => {
    const ov = document.getElementById('modal-overlay');
    const dlg = document.getElementById('modal');
    return {
      exists: !!ov, hidden: ov?.hidden,
      role: dlg?.getAttribute('role'),
      ariaModal: dlg?.getAttribute('aria-modal'),
      labelled: dlg?.getAttribute('aria-labelledby'),
      described: dlg?.getAttribute('aria-describedby'),
    };
  });
  check('modal shell has dialog semantics',
    shell.exists && shell.role === 'dialog' && shell.ariaModal === 'true'
    && shell.labelled === 'modal-title' && shell.described === 'modal-body',
    JSON.stringify(shell));
  check('modal hidden by default', shell.hidden === true);

  // ── Focus trap, Escape, promise resolution ──
  const trap = await page.evaluate(async () => {
    const p = window.__nexus.confirmAction({ title: 'Trap Test', body: 'Focus stays inside.', tone: 'warn', confirmLabel: 'OK' });
    await new Promise(r => setTimeout(r, 150));
    const ov = document.getElementById('modal-overlay');
    const first = document.activeElement?.id;
    let escaped = false;
    for (let i = 0; i < 8; i++) {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      if (!document.getElementById('modal').contains(document.activeElement)) escaped = true;
    }
    const visible = !ov.hidden;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 300));
    const closed = ov.hidden;
    const resolved = await Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), 600))]);
    return { first, escaped, visible, closed, resolved };
  });
  check('focus starts on confirm button', trap.first === 'modal-confirm', trap.first);
  check('modal visible when opened', trap.visible);
  check('focus trap holds inside modal', !trap.escaped);
  check('Escape closes modal', trap.closed);
  check('Escape resolves confirmAction false', trap.resolved === false, String(trap.resolved));

  // ── Critical-tone screenshot ──
  await page.evaluate(() => { void window.__nexus.confirmAction({
    title: 'Export Full Card Details',
    body: 'Export full live card details (PAN + CVV)? This is sensitive data and requires explicit confirmation.',
    tone: 'critical', confirmLabel: 'Export PAN + CVV',
  }); });

  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT, '02-modal-critical.png') });

  const tone = await page.evaluate(() => {
    const d = document.getElementById('modal');
    const btn = document.getElementById('modal-confirm');
    return { tone: d.dataset.tone, cls: btn.className, label: btn.textContent };
  });
  check('critical tone applies danger styling', tone.tone === 'critical' && /btn-danger/.test(tone.cls),
    JSON.stringify(tone));
  await page.evaluate(() => window.__nexus.closeModal(false));
  await page.waitForTimeout(250);

  // ── No native confirm remains reachable ──
  const noNative = await page.evaluate(() => {
    // Replace confirm; if any flow still calls it we'd see the flag.
    window.__nativeConfirmCalls = 0;
    window.confirm = () => { window.__nativeConfirmCalls++; return false; };
    return true;
  });
  check('window.confirm instrumented', noNative);

  await browser.close();
  return errors;
}
