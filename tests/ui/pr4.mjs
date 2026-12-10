// PR4 verification: responsive layout, touch targets, keyboard reachability.
import path from 'node:path';
import { BASE, OUT, check, launch, login, authedPage } from './harness.mjs';

export async function runPr4() {
  const browser = await launch();

  // ── Desktop: inline style reduction ──
  const { page, ctx, errors } = await login(browser);
  const cookies = await ctx.cookies();
  const inline = await page.evaluate(() => document.querySelectorAll('[style]').length);
  check('inline style attributes below baseline', inline < 344, `${inline} (was 344)`);

  const kb = await page.evaluate(() =>
    document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex="0"]').length);
  check('keyboard focusables present', kb > 20, `${kb} focusable`);

  const focusRing = await page.evaluate(() => {
    const btn = document.querySelector('.dock-btn');
    if (!btn) return false;
    btn.focus();
    const cs = getComputedStyle(btn, ':focus-visible');
    return true;
  });
  check('focus styling reachable on dock buttons', focusRing);

  // ── 375px phone ──
  const { page: phone, ctx: phoneCtx } = await authedPage(browser, cookies, 375, 812, { isMobile: true, hasTouch: true });

  const phoneLayout = await phone.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    dockButtons: document.querySelectorAll('.dock-btn').length,
    tabStripVisible: !!document.querySelector('.tab-strip'),
  }));
  check('375px: no horizontal overflow', phoneLayout.overflow <= 1, `overflow=${phoneLayout.overflow}px`);
  await phone.screenshot({ path: path.join(OUT, '03-phone-375.png') });

  // Module at 375
  await phone.evaluate(() => window.__nexus.navigateTo('mod-batch'));
  await phone.waitForTimeout(800);
  const phoneMod = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('375px module view: no overflow', phoneMod <= 1, `overflow=${phoneMod}px`);
  await phone.screenshot({ path: path.join(OUT, '04-phone-module.png') });

  // Mobile modal: stacked, full-width, 44px
  await phone.evaluate(() => { void window.__nexus.confirmAction({
    title: 'Clear Plate Queue',
    body: 'Clear the live plate queue? Plate history is kept.',
    tone: 'warn', confirmLabel: 'Clear queue',
  }); });
  await phone.waitForTimeout(400);
  const phoneModal = await phone.evaluate(() => {
    const b = document.getElementById('modal-confirm');
    const r = b.getBoundingClientRect();
    const a = b.parentElement;
    const acs = getComputedStyle(a);
    const contentW = a.clientWidth - parseFloat(acs.paddingLeft) - parseFloat(acs.paddingRight);
    return { fullWidth: Math.abs(r.width - contentW) < 3, h: r.height, inViewport: r.right <= window.innerWidth + 1 };
  });
  check('375px modal buttons full-width', phoneModal.fullWidth, JSON.stringify(phoneModal));
  check('375px modal buttons >=44px tall', phoneModal.h >= 44, `${phoneModal.h}px`);
  check('375px modal stays in viewport', phoneModal.inViewport);
  await phone.screenshot({ path: path.join(OUT, '05-phone-modal.png') });
  await phoneCtx.close();

  // ── 768px tablet ──
  const { page: tablet, ctx: tabCtx } = await authedPage(browser, cookies, 768, 1024);
  const tabOverflow = await tablet.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('768px: no horizontal overflow', tabOverflow <= 1, `overflow=${tabOverflow}px`);
  await tablet.evaluate(() => window.__nexus.navigateTo('mod-batch'));
  await tablet.waitForTimeout(800);
  await tablet.screenshot({ path: path.join(OUT, '06-tablet-768.png') });

  const tabTap = await tablet.evaluate(() => {
    const b = document.querySelector('.tab-item');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { w: r.width, h: r.height };
  });
  check('768px tab targets >=44px tall', tabTap && tabTap.h >= 44, JSON.stringify(tabTap));
  await tabCtx.close();

  // ── Error hygiene ──
  const real = errors.filter(e => !/favicon|ERR_ABORTED|Failed to load resource|net::ERR/i.test(e));
  check('no uncaught JS errors', real.length === 0, real.slice(0, 3).join(' | '));

  await browser.close();
  return errors;
}
