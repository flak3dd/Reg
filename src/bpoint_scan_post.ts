import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { launchStealthBrowser } from './browser.js';
import { ensureScanDir, idSelector, cssAttr, parseBPointMd, scanDir, withTimeout, type FieldInfo } from './bpoint_common.js';

export {};

ensureScanDir();

const headless = process.env.BPOINT_HEADLESS !== 'false';

async function scanPage(page: Page): Promise<{
  inputs: FieldInfo[];
  radios: FieldInfo[];
  selects: FieldInfo[];
  buttons: FieldInfo[];
  hasPaymentSection: boolean;
  hasCardNumber: boolean;
  bodyText: string;
}> {
  const frames = page.frames().filter(f => f !== page.mainFrame());
  let ctx: any = page;
  for (const frame of frames) {
    try {
      const count = await withTimeout(frame.locator('input').count(), 2000, 0);
      if (count > 0) { ctx = frame; break; }
    } catch {}
  }

  const inputs: FieldInfo[] = [];
  let allInputs: any[] = [];
  try { allInputs = await withTimeout(ctx.locator('input').all(), 3000, [] as any[]); } catch { allInputs = []; }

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
        if (id) label = await withTimeout(ctx.locator(`label[for="${id}"]`).innerText().catch(() => ''), 1000, '') || '';
        if (!label) label = await withTimeout(el.locator('xpath=ancestor::label').first().innerText().catch(() => ''), 1000, '') || '';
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

  const selects: FieldInfo[] = [];
  let allSelects: any[] = [];
  try { allSelects = await withTimeout(ctx.locator('select').all(), 3000, [] as any[]); } catch { allSelects = []; }

  for (let i = 0; i < allSelects.length; i++) {
    try {
      const el = allSelects[i];
      const id = await withTimeout(el.getAttribute('id'), 1000, '') || '';
      const name = await withTimeout(el.getAttribute('name'), 1000, '') || '';
      const visible = await withTimeout(el.isVisible({ timeout: 200 }).catch(() => false), 1000, false);
      const options = await withTimeout(el.locator('option').allInnerTexts().catch(() => []), 2000, [] as string[]) || [];
      let label = '';
      try { if (id) label = await withTimeout(ctx.locator(`label[for="${id}"]`).innerText().catch(() => ''), 1000, '') || ''; } catch {}
      selects.push({ tag: 'select', type: 'select', id, name, placeholder: '', value: '', visible, label: (label || '').trim(), options });
    } catch {}
  }

  const buttons: FieldInfo[] = [];
  let allButtons: any[] = [];
  try { allButtons = await withTimeout(ctx.locator('button, input[type="submit"], input[type="button"]').all(), 3000, [] as any[]); } catch { allButtons = []; }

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

  return { inputs, radios, selects, buttons, hasPaymentSection, hasCardNumber, bodyText };
}

function logScan(scan: Awaited<ReturnType<typeof scanPage>>, prefix: string) {
  const vis = scan.inputs.filter(i => i.visible);
  const visRadios = scan.radios.filter(r => r.visible);
  const visSelects = scan.selects.filter(s => s.visible);
  const visButtons = scan.buttons.filter(b => b.visible);
  console.log(`  ${prefix} Inputs: ${vis.length} visible / ${scan.inputs.length} total`);
  vis.forEach(i => {
    const marker = i.id.toLowerCase().includes('card') || i.id.toLowerCase().includes('cvn') || i.id.toLowerCase().includes('expiry') || i.id.toLowerCase().includes('amount') ? ' [*]' : '';
    console.log(`    ${i.type}: #${i.id} name="${i.name}" label="${i.label}"${marker}`);
  });
  if (visRadios.length > 0) {
    console.log(`  ${prefix} Radios: ${visRadios.length}`);
    visRadios.forEach(r => console.log(`    radio: #${r.id} name="${r.name}" value="${r.value}" label="${r.label}"`));
  }
  if (visSelects.length > 0) {
    console.log(`  ${prefix} Selects: ${visSelects.length}`);
    visSelects.forEach(s => console.log(`    select: #${s.id} name="${s.name}" options=[${(s.options || []).slice(0, 3).join(', ')}${(s.options || []).length > 3 ? '...' : ''}]`));
  }
  console.log(`  ${prefix} Buttons: ${visButtons.length}`);
  visButtons.forEach(b => console.log(`    ${b.tag}: #${b.id} text="${b.value}" type="${b.type}"`));
  console.log(`  ${prefix} #paymentSection: ${scan.hasPaymentSection}, #CardNumber: ${scan.hasCardNumber}`);
}

async function main() {
  const allPages = parseBPointMd();
  const pages = allPages; // All pages
  console.log(`Post-submit scanning ${pages.length} BPoint pages...`);

  const { browser, context } = await launchStealthBrowser({ headless });
  const page = await context.newPage();

  const results: any[] = [];

  for (const p of pages) {
    console.log(`\n[${p.id}/${pages.length}] ${p.org} — ${p.url}`);
    try {
      await page.goto(p.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);

      // Pre-submit scan
      const preScan = await scanPage(page);
      logScan(preScan, 'PRE:');

      // Determine page type: /pay/ (has #btnValidateCrn) vs /payments/ (has #Amount, no button)
      const isPaymentsType = preScan.inputs.some(i => i.id === 'Amount' && i.visible);
      const hasValidateBtn = preScan.buttons.some(b => b.id === 'btnValidateCrn' && b.visible);

      if (hasValidateBtn) {
        // /pay/ type: fill CRN fields, click Next, scan post-submit
        // Fill visible text inputs
        for (const inp of preScan.inputs.filter(i => i.visible && i.type === 'text')) {
          try {
            const el = page.locator(idSelector(inp.id));
            await el.fill('1234567890');
            console.log(`    Filled #${inp.id} with test value`);
          } catch {}
        }
        // Select first option in selects
        for (const sel of preScan.selects.filter(s => s.visible)) {
          try {
            const el = page.locator(idSelector(sel.id));
            const opts = sel.options || [];
            if (opts.length > 1) {
              await el.selectOption({ index: 1 });
              console.log(`    Selected option in #${sel.id}`);
            }
          } catch {}
        }

        // Click Next
        console.log(`  Clicking #btnValidateCrn...`);
        try {
          await page.locator('#btnValidateCrn').click({ timeout: 5000 });
        } catch (e: any) {
          console.log(`  Click failed: ${e.message}`);
        }

        // Wait for post-submit content
        await page.waitForTimeout(5000);

        // Post-submit scan
        const postScan = await scanPage(page);
        logScan(postScan, 'POST:');

        // Fill Amount if present
        const amountVisible = postScan.inputs.some(i => i.id === 'Amount' && i.visible);
        if (amountVisible) {
          console.log(`  Filling #Amount with 50.00...`);
          try { await page.locator('#Amount').fill('50.00'); } catch {}
          await page.waitForTimeout(1000);
        }

        // If card type radios appeared, click one and scan again
        const postRadios = postScan.radios.filter(r => r.visible);
        if (postRadios.length > 0) {
          // Click the "Card" radio (value="card" or label contains "Card")
          const cardRadio = postRadios.find(r => r.value === 'card' || r.label.toLowerCase().includes('card'));
          const targetRadio = cardRadio || postRadios[0];
          const selector = targetRadio.id
            ? idSelector(targetRadio.id)
            : `input[type="radio"]${cssAttr('name', targetRadio.name)}${cssAttr('value', targetRadio.value)}`;
          console.log(`  Clicking radio: ${selector} label="${targetRadio.label}"`);
          try {
            await page.locator(selector).click({ timeout: 3000 });
            // Wait for KnockoutJS to re-render card template
            await page.waitForTimeout(5000);
            const afterRadioScan = await scanPage(page);
            logScan(afterRadioScan, 'AFTER-RADIO:');

            // Check if card fields are now visible
            const cardNumVis = afterRadioScan.inputs.some(i => i.id === 'CardNumber' && i.visible);
            if (cardNumVis) {
              console.log(`  Card fields visible after radio click + 5s wait!`);
            } else {
              console.log(`  Card fields NOT visible after radio click — trying to trigger KnockoutJS...`);
              // Try clicking the card logo elements (Visa/MasterCard li elements)
              const visaLi = page.locator('li.cardlogo.visa, li[aria-label="Visa"]');
              const visaLiCount = await withTimeout(visaLi.count(), 2000, 0);
              console.log(`  Visa li elements: ${visaLiCount}`);
              if (visaLiCount > 0) {
                console.log(`  Clicking Visa li...`);
                await visaLi.click({ timeout: 3000 }).catch(() => {});
                await page.waitForTimeout(3000);
                const afterVisaLiScan = await scanPage(page);
                logScan(afterVisaLiScan, 'AFTER-VISA-LI:');
              }
            }
          } catch (e: any) {
            console.log(`  Radio click failed: ${e.message}`);
          }
        }

        // Dump body text snippet for context
        const bodySnippet = postScan.bodyText.slice(0, 500).replace(/\n/g, ' | ');
        console.log(`  POST body: ${bodySnippet}`);

        results.push({
          id: p.id, org: p.org, url: p.url, pageType: 'pay',
          preSubmit: {
            inputs: preScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name, label: i.label })),
            selects: preScan.selects.filter(s => s.visible).map(s => ({ id: s.id, name: s.name, options: s.options })),
            buttons: preScan.buttons.filter(b => b.visible).map(b => ({ id: b.id, text: b.value })),
          },
          postSubmit: {
            inputs: postScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name, label: i.label })),
            radios: postScan.radios.filter(r => r.visible).map(r => ({ id: r.id, name: r.name, value: r.value, label: r.label })),
            selects: postScan.selects.filter(s => s.visible).map(s => ({ id: s.id, name: s.name, options: s.options })),
            buttons: postScan.buttons.filter(b => b.visible).map(b => ({ id: b.id, text: b.value })),
            hasPaymentSection: postScan.hasPaymentSection,
            hasCardNumber: postScan.hasCardNumber,
          },
        });
      } else if (isPaymentsType) {
        // /payments/ type: fill CRN + Amount, look for submit mechanism
        console.log(`  /payments/ type — filling #CRN1 and #Amount...`);
        try { await page.locator('#CRN1').fill('1234567890'); } catch {}
        try { await page.locator('#Amount').fill('50.00'); } catch {}
        // Select first option in selects
        for (const sel of preScan.selects.filter(s => s.visible)) {
          try {
            const el = page.locator(idSelector(sel.id));
            const opts = sel.options || [];
            if (opts.length > 1) {
              await el.selectOption({ index: 1 });
              console.log(`    Selected option in #${sel.id}`);
            }
          } catch {}
        }

        // Look for any submit button or form submit
        const submitBtns = preScan.buttons.filter(b => b.visible);
        if (submitBtns.length > 0) {
          console.log(`  Clicking button: ${idSelector(submitBtns[0].id)} text="${submitBtns[0].value}"`);
          try {
            await page.locator(idSelector(submitBtns[0].id)).click({ timeout: 5000 });
            await page.waitForTimeout(5000);
            const postScan = await scanPage(page);
            logScan(postScan, 'POST:');
            results.push({
              id: p.id, org: p.org, url: p.url, pageType: 'payments',
              preSubmit: {
                inputs: preScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name })),
                selects: preScan.selects.filter(s => s.visible).map(s => ({ id: s.id, options: s.options })),
                buttons: preScan.buttons.filter(b => b.visible).map(b => ({ id: b.id, text: b.value })),
              },
              postSubmit: {
                inputs: postScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name, label: i.label })),
                radios: postScan.radios.filter(r => r.visible).map(r => ({ id: r.id, label: r.label })),
                buttons: postScan.buttons.filter(b => b.visible).map(b => ({ id: b.id, text: b.value })),
                hasPaymentSection: postScan.hasPaymentSection,
                hasCardNumber: postScan.hasCardNumber,
              },
            });
          } catch (e: any) {
            console.log(`  Click failed: ${e.message}`);
            results.push({ id: p.id, org: p.org, url: p.url, pageType: 'payments', error: e.message });
          }
        } else {
          // No visible button — try submitting the form
          console.log(`  No button found — trying form submit...`);
          try {
            await page.evaluate(() => {
              const form = document.querySelector('form');
              if (form) form.submit();
            });
            await page.waitForTimeout(5000);
            const postScan = await scanPage(page);
            logScan(postScan, 'POST:');
            results.push({
              id: p.id, org: p.org, url: p.url, pageType: 'payments',
              preSubmit: {
                inputs: preScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name })),
                selects: preScan.selects.filter(s => s.visible).map(s => ({ id: s.id, options: s.options })),
              },
              postSubmit: {
                inputs: postScan.inputs.filter(i => i.visible).map(i => ({ type: i.type, id: i.id, name: i.name, label: i.label })),
                radios: postScan.radios.filter(r => r.visible).map(r => ({ id: r.id, label: r.label })),
                buttons: postScan.buttons.filter(b => b.visible).map(b => ({ id: b.id, text: b.value })),
                hasPaymentSection: postScan.hasPaymentSection,
                hasCardNumber: postScan.hasCardNumber,
              },
            });
          } catch (e: any) {
            console.log(`  Form submit failed: ${e.message}`);
            results.push({ id: p.id, org: p.org, url: p.url, pageType: 'payments', error: e.message });
          }
        }
      } else {
        console.log(`  Unknown page type — no #btnValidateCrn and no #Amount`);
        results.push({ id: p.id, org: p.org, url: p.url, pageType: 'unknown', error: 'No recognizable form' });
      }
    } catch (e: any) {
      console.log(`  ERROR: ${e.message}`);
      results.push({ id: p.id, org: p.org, url: p.url, error: e.message });
    }
    await page.waitForTimeout(1000);
  }

  const outFile = path.join(scanDir, 'bpoint_scan_post_results.json');
  try {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
    console.log(`\nPost-submit scan results saved to: ${outFile}`);
  } catch (e: any) {
    console.error(`Failed to write results: ${e.message}`);
  }

  await browser.close();
  console.log('Done.');
}

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;
if (isMain) main();
