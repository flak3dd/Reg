// Shared plumbing for the live browser verification of the UI upgrade.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

export const BASE = 'http://127.0.0.1:3050';
export const OUT = '/tmp/ui-evidence';
fs.mkdirSync(OUT, { recursive: true });

export const results = [];
export function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

export function readPassword() {
  // The dev server runs from rego-ppsr-dashboard-standalone/ and loads that
  // directory's .env; fall back to the repo-root .env for standalone runs.
  for (const f of ['rego-ppsr-dashboard-standalone/.env', '.env']) {
    try {
      const m = fs.readFileSync(f, 'utf8').match(/^LOGIN_PASSWORD=(.*)$/m);
      if (m) return m[1].replace(/^"|"$/g, '');
    } catch { /* file missing — try next */ }
  }
  return '';
}

export async function launch() {
  return chromium.launch();
}

export async function newPage(browser, width = 1440, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return { page, ctx, errors };
}

export async function login(browser) {
  const { page, ctx, errors } = await newPage(browser);
  const password = readPassword();
  await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle' });
  const pwField = await page.$('input[type="password"]') || await page.$('input');
  await pwField.fill(password);
  await Promise.all([
    page.waitForNavigation({ timeout: 15000 }).catch(() => {}),
    pwField.press('Enter'),
  ]);
  await page.waitForTimeout(1500);
  return { page, ctx, errors };
}

// Open an authenticated page at a given viewport, reusing session cookies
// so responsive checks hit the real dashboard rather than the login wall.
export async function authedPage(browser, cookies, width, height, extra = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...extra });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  return { page, ctx };
}

export function summary() {
  const failed = results.filter(r => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
  if (failed.length) {
    console.log('FAILURES:');
    failed.forEach(f => console.log(` - ${f.name} :: ${f.detail}`));
  }
  return failed.length;
}
