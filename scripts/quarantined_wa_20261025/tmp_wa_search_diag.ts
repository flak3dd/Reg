import { launchStealthBrowser } from '../src/browser.js';
import * as fs from 'fs';

const plate = process.argv[2] || '1BMP799';
const { browser, context } = await launchStealthBrowser({ proxy: false, headless: false });
const page = await context.newPage();
try {
  await page.goto('https://online.transport.wa.gov.au/webExternal/accountlookup/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('input[name="plateTextField"]', { timeout: 15000 });
  await page.fill('input[name="plateTextField"]', plate);
  await page.click('input[type="submit"][value*="Search"]');
  await page.waitForTimeout(9000);
  const url = page.url();
  const body = (await page.innerText('body').catch(() => '')).toLowerCase();
  const hasResults = /registration details|vehicle details/.test(body);
  const hasHint = body.includes('press search to submit');
  const hasNoPay = body.includes('no payments currently required');
  const fbErr = await page.locator('.feedbackPanelERROR').innerText().catch(() => '');
  console.log(JSON.stringify({ plate, url, hasResults, hasHint, hasNoPay, feedbackError: fbErr.trim().slice(0, 200) }, null, 2));
  fs.writeFileSync('/tmp/wa_diag_last.html', await page.content());
} finally {
  await browser.close().catch(() => {});
}
