import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import * as fs from 'fs';
import * as path from 'path';
import { validateBPointURL } from './bpoint_common.js';
// @ts-ignore
chromium.use(StealthPlugin());

function parseArgs() {
  const urlArg = process.argv.find(a => a.startsWith('--url='));
  const outArg = process.argv.find(a => a.startsWith('--out='));
  const url = urlArg ? urlArg.split('=').slice(1).join('=') : process.env.BPOINT_DUMP_URL || 'https://bpoint.com.au/pay/tricare';
  const outFile = outArg ? outArg.split('=').slice(1).join('=') : process.env.BPOINT_DUMP_OUT || '/tmp/bpoint_dump.html';
  const headless = process.env.BPOINT_HEADLESS !== 'false';
  return { url, outFile, headless };
}

(async () => {
  const { url, outFile, headless } = parseArgs();
  const validatedUrl = validateBPointURL(url);
  const browser = await chromium.launch({ headless });
  const page = await browser.newPage();
  await page.goto(validatedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);
  const html = await page.content();
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html);

  const inputs = await page.locator('input, select, textarea').all();
  console.log(`Total fields on main page: ${inputs.length}`);
  for (let i = 0; i < inputs.length; i++) {
    const tag = await inputs[i].evaluate(e => e.tagName);
    const name = await inputs[i].getAttribute('name') || '';
    const id = await inputs[i].getAttribute('id') || '';
    const type = await inputs[i].getAttribute('type') || '';
    const placeholder = await inputs[i].getAttribute('placeholder') || '';
    const visible = await inputs[i].isVisible().catch(() => false);
    console.log(`  [${i}] <${tag} name="${name}" id="${id}" type="${type}" placeholder="${placeholder}" visible=${visible}>`);
  }

  const frames = page.frames();
  console.log(`\nFrames: ${frames.length}`);
  for (const f of frames) {
    if (f === page.mainFrame()) continue;
    console.log(`  Frame URL: ${f.url()}`);
    const frameInputs = await f.locator('input, select').count();
    console.log(`  Frame inputs: ${frameInputs}`);
  }

  await browser.close();
})();
