import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { launchStealthBrowser } from './browser.js';
import { ensureScanDir, parseBPointMd, scanDir, withTimeout, type FieldInfo } from './bpoint_common.js';

export {};

ensureScanDir();


async function scanPage(page: Page, url: string): Promise<{
  inputs: FieldInfo[];
  radios: FieldInfo[];
  selects: FieldInfo[];
  buttons: FieldInfo[];
  iframes: string[];
  hasPaymentSection: boolean;
  hasCardNumber: boolean;
  bodyText: string;
}> {
  // Check for iframes
  const frames = page.frames().filter(f => f !== page.mainFrame());
  const iframes = frames.map(f => f.url());

  // Determine context (main page or iframe with inputs)
  let ctx: any = page;
  for (const frame of frames) {
    try {
      const count = await Promise.race([
        frame.locator('input').count(),
        new Promise<number>((_, r) => setTimeout(() => r(new Error('timeout')), 2000))
      ]);
      if (count > 0) { ctx = frame; break; }
    } catch {}
  }

  // Scan all inputs
  const inputs: FieldInfo[] = [];
  let allInputs: any[] = [];
  try {
    allInputs = await withTimeout(ctx.locator('input').all(), 3000, [] as any[]);
  } catch { allInputs = []; }

  for (let i = 0; i < allInputs.length; i++) {
    try {
      const el = allInputs[i];
      const type = await withTimeout(el.getAttribute('type'), 1000, 'text') || 'text';
      const id = await withTimeout(el.getAttribute('id'), 1000, '') || '';
      const name = await withTimeout(el.getAttribute('name'), 1000, '') || '';
      const placeholder = await withTimeout(el.getAttribute('placeholder'), 1000, '') || '';
      const value = await withTimeout(el.inputValue().catch(() => ''), 1000, '') || '';
      const visible = await withTimeout(el.isVisible({ timeout: 200 }).catch(() => false), 1000, false);
      let label = '';
      try {
        if (id) {
          label = await withTimeout(ctx.locator(`label[for="${id}"]`).innerText().catch(() => ''), 1000, '') || '';
        }
        if (!label) {
          label = await withTimeout(el.locator('xpath=ancestor::label').first().innerText().catch(() => ''), 1000, '') || '';
        }
      } catch {}
      const info: FieldInfo = { tag: 'input', type, id, name, placeholder, value, visible, label: (label || '').trim() };
      if (type === 'radio') {
        try {
          const parentText = await withTimeout(el.locator('xpath=ancestor::div[1]').first().innerText().catch(() => ''), 1000, '') || '';
          info.label = (label || parentText || '').trim().slice(0, 100);
        } catch {}
      }
      inputs.push(info);
    } catch {}
  }

  // Scan selects
  const selects: FieldInfo[] = [];
  let allSelects: any[] = [];
  try {
    allSelects = await withTimeout(ctx.locator('select').all(), 3000, [] as any[]);
  } catch { allSelects = []; }

  for (let i = 0; i < allSelects.length; i++) {
    try {
      const el = allSelects[i];
      const id = await withTimeout(el.getAttribute('id'), 1000, '') || '';
      const name = await withTimeout(el.getAttribute('name'), 1000, '') || '';
      const visible = await withTimeout(el.isVisible({ timeout: 200 }).catch(() => false), 1000, false);
      const options = await withTimeout(el.locator('option').allInnerTexts().catch(() => []), 2000, [] as string[]) || [];
      let label = '';
      try {
        if (id) label = await withTimeout(ctx.locator(`label[for="${id}"]`).innerText().catch(() => ''), 1000, '') || '';
      } catch {}
      selects.push({ tag: 'select', type: 'select', id, name, placeholder: '', value: '', visible, label: (label || '').trim(), options });
    } catch {}
  }

  // Scan buttons
  const buttons: FieldInfo[] = [];
  let allButtons: any[] = [];
  try {
    allButtons = await withTimeout(ctx.locator('button, input[type="submit"], input[type="button"]').all(), 3000, [] as any[]);
  } catch { allButtons = []; }

  for (let i = 0; i < allButtons.length; i++) {
    try {
      const el = allButtons[i];
      const tag = await withTimeout(el.evaluate((e: HTMLElement) => e.tagName.toLowerCase()).catch(() => 'button'), 1000, 'button') || 'button';
      const type = await withTimeout(el.getAttribute('type'), 1000, '') || '';
      const id = await withTimeout(el.getAttribute('id'), 1000, '') || '';
      const name = await withTimeout(el.getAttribute('name'), 1000, '') || '';
      const value = await withTimeout(el.getAttribute('value'), 1000, '') || '';
      const text = await withTimeout(el.innerText().catch(() => value), 1000, value) || value;
      const visible = await withTimeout(el.isVisible({ timeout: 200 }).catch(() => false), 1000, false);
      buttons.push({ tag, type, id, name, placeholder: '', value: (text || '').trim(), visible, label: '' });
    } catch {}
  }

  const hasPaymentSection = await withTimeout(page.locator('#paymentSection').isVisible({ timeout: 500 }).catch(() => false), 1000, false);
  const hasCardNumber = await withTimeout(page.locator('#CardNumber').isVisible({ timeout: 500 }).catch(() => false), 1000, false);
  const bodyText = await withTimeout(page.innerText('body').catch(() => ''), 3000, '') || '';

  const radios = inputs.filter(i => i.type === 'radio');

  return { inputs, radios, selects, buttons, iframes, hasPaymentSection, hasCardNumber, bodyText };
}

async function main() {
  const pages = parseBPointMd();
  console.log(`Scanning ${pages.length} BPoint pages...`);

  const { browser, context } = await launchStealthBrowser({ headless: false });
  const page = await context.newPage();

  const results: any[] = [];

  for (const p of pages) {
    console.log(`\n[${p.id}/${pages.length}] ${p.org} — ${p.url}`);
    try {
      await page.goto(p.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000); // Let JS render

      const scan = await scanPage(page, p.url);

      const visibleInputs = scan.inputs.filter(i => i.visible);
      const visibleRadios = scan.radios.filter(r => r.visible);
      const visibleSelects = scan.selects.filter(s => s.visible);
      const visibleButtons = scan.buttons.filter(b => b.visible);

      console.log(`  Inputs: ${visibleInputs.length} visible / ${scan.inputs.length} total`);
      visibleInputs.forEach(i => {
        const cardMarker = i.id.toLowerCase().includes('card') || i.id.toLowerCase().includes('cvn') || i.id.toLowerCase().includes('expiry') ? ' [CARD]' : '';
        console.log(`    ${i.type}: #${i.id} name="${i.name}" placeholder="${i.placeholder}" label="${i.label}"${cardMarker}`);
      });

      if (visibleRadios.length > 0) {
        console.log(`  Radios: ${visibleRadios.length}`);
        visibleRadios.forEach(r => console.log(`    radio: #${r.id} name="${r.name}" value="${r.value}" label="${r.label}"`));
      }

      if (visibleSelects.length > 0) {
        console.log(`  Selects: ${visibleSelects.length}`);
        visibleSelects.forEach(s => console.log(`    select: #${s.id} name="${s.name}" label="${s.label}" options=[${(s.options || []).join(', ')}]`));
      }

      console.log(`  Buttons: ${visibleButtons.length}`);
      visibleButtons.forEach(b => console.log(`    ${b.tag}: #${b.id} text="${b.value}" type="${b.type}"`));

      if (scan.iframes.length > 0) console.log(`  Iframes: ${scan.iframes.length} — ${scan.iframes.join(', ')}`);
      console.log(`  #paymentSection: ${scan.hasPaymentSection}, #CardNumber: ${scan.hasCardNumber}`);

      results.push({
        id: p.id,
        org: p.org,
        url: p.url,
        fields: p.fields,
        visibleInputs: visibleInputs.map(i => ({ type: i.type, id: i.id, name: i.name, label: i.label, placeholder: i.placeholder })),
        visibleRadios: visibleRadios.map(r => ({ id: r.id, name: r.name, value: r.value, label: r.label })),
        visibleSelects: visibleSelects.map(s => ({ id: s.id, name: s.name, label: s.label, options: s.options })),
        visibleButtons: visibleButtons.map(b => ({ tag: b.tag, id: b.id, text: b.value, type: b.type })),
        iframes: scan.iframes,
        hasPaymentSection: scan.hasPaymentSection,
        hasCardNumber: scan.hasCardNumber,
      });
    } catch (e: any) {
      console.log(`  ERROR: ${e.message}`);
      results.push({ id: p.id, org: p.org, url: p.url, error: e.message });
    }
    await page.waitForTimeout(1000);
  }

  const outFile = path.join(scanDir, 'bpoint_scan_results.json');
  fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`\nScan results saved to: ${outFile}`);

  await browser.close();
  console.log('Done.');
}

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;
if (isMain) main();
