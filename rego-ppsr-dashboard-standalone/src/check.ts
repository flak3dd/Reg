import type { Page, Browser, BrowserContext } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { launchStealthBrowser } from './browser.js';


// --- Configuration & Paths ---
const NUM_WORKERS = 5;

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const dataDir = path.join(rootDir, 'data');
const resultsDir = path.join(rootDir, 'results', 'wa_scanner');
const hitsDir = path.join(rootDir, 'screenshots/hits');
const debugDir = path.join(rootDir, 'logs/debug');
const progressDir = path.join(rootDir, 'data/progress');
const logFile = path.join(resultsDir, 'wa_hits_log.txt');
const waHitsFile = path.join(resultsDir, 'wa_hits.json');
const waHitsTxt = path.join(resultsDir, 'wa_hits.txt');
const cardsPath = path.join(dataDir, 'cards.txt');
const platesFile = path.join(dataDir, 'plates.txt');
const progressFile = path.join(progressDir, 'wa_current_index.txt');

// Ensure dirs
[resultsDir, hitsDir, debugDir, progressDir].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// --- Helpers ---

export function logger(msg: string, color: 'green' | 'red' | 'none' = 'none') {
  const timestamp = new Date().toISOString().split('T')[1].split('.')[0];
  const formatted = `[${timestamp}] ${msg}`;
  
  // Add color to console output only
  let consoleMsg = formatted;
  if (color === 'green') {
    consoleMsg = `\x1b[32m${formatted}\x1b[0m`;
  } else if (color === 'red') {
    consoleMsg = `\x1b[31m${formatted}\x1b[0m`;
  }
  
  console.log(consoleMsg);
  fs.appendFileSync(logFile, formatted + '\n'); // File gets plain text
}

export async function gotoWithRetry(page: Page, url: string, retries = 3 /*, id: number */) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { 
        waitUntil: 'domcontentloaded', 
        timeout: 45000
      });
      return true;
    } catch (e: any) {
      if (i === retries - 1) throw e;
      try {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
      } catch {}
      await page.waitForTimeout(3000);
    }
  }
}

// --- Plate Source (thread-safe via in-memory lock) ---
export let platesSource: string[] = [];
if (fs.existsSync(platesFile)) {
  platesSource = fs.readFileSync(platesFile, 'utf-8').split('\n').map(l => l.trim()).filter(l => l);
}

export let currentIndex = 0;
if (fs.existsSync(progressFile)) {
  currentIndex = parseInt(fs.readFileSync(progressFile, 'utf8').trim() || '0');
}

export let lock = false;

export function genSequentialPlate() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const suffix = currentIndex % 1000;
  const letterIndex = Math.floor(currentIndex / 1000);

  let n = letterIndex;
  const l3 = letters[n % 26];
  n = Math.floor(n / 26);
  const l2 = letters[n % 26];
  n = Math.floor(n / 26);
  const l1 = letters[n % 26];

  const plate = `1${l1}${l2}${l3}${suffix.toString().padStart(3, '0')}`;
  currentIndex++;
  if (currentIndex % 20 === 0) fs.writeFileSync(progressFile, currentIndex.toString());
  return plate;
}

export async function getNextPlate(): Promise<string | null> {
  while (lock) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  lock = true;
  try {
    if (currentIndex < platesSource.length) {
      const plate = platesSource[currentIndex];
      currentIndex++;
      if (currentIndex % 20 === 0) fs.writeFileSync(progressFile, currentIndex.toString());
      return plate;
    }
    return genSequentialPlate();
  } finally {
    lock = false;
  }
}

export function recordHit(plate: string, details: string) {
  const hitData = {
    plate,
    timestamp: new Date().toISOString(),
    details,
    screenshot: `hit_${plate}.png`,
  };

  let currentHits: any[] = [];
  if (fs.existsSync(waHitsFile)) {
    try { currentHits = JSON.parse(fs.readFileSync(waHitsFile, 'utf8')); } catch {}
  }
  // Dedup: skip if plate already in hits JSON
  if (currentHits.some(h => h.plate === plate)) return;
  currentHits.push(hitData);
  fs.writeFileSync(waHitsFile, JSON.stringify(currentHits, null, 2));
  // Dedup: only append to wa_hits.txt if not already present
  const existing = fs.existsSync(waHitsTxt) ? fs.readFileSync(waHitsTxt, 'utf8').trim().split('\n') : [];
  if (!existing.includes(plate)) {
    fs.appendFileSync(waHitsTxt, plate + '\n');
  }
}

// --- Worker ---
export async function worker(id: number, context: BrowserContext, hitsRef: { count: number }) {
  const page = await context.newPage();
page.on('pageerror', err => {
  // Suppress all page errors
});
page.on('console', msg => {
  // Suppress all console logs
});

  let localAttempts = 0;

  while (hitsRef.count < 50) {
    const plate = await getNextPlate();
    if (!plate) {
      // Removed "no more plates" log - only showing hits
      break;
    }

    localAttempts++;
    // Removed "checking plate" log - only showing hits

    try {
      await gotoWithRetry(page, 'https://online.transport.wa.gov.au/webExternal/accountlookup/');
      await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});

      const plateInput = await page.waitForSelector('input[name="plateTextField"]', { timeout: 10000 });
      await page.fill('input[name="mdlNumberTextField"]', '');
      await plateInput.fill(plate);

      await page.click('button:has-text("Search"), input[type="submit"][value*="Search"]');
      await page.waitForTimeout(5000);

      const pageText = (await page.innerText('body')).toLowerCase();

      // Negative indicators — plate not found or no payment due
      const isMiss = pageText.includes('cannot find') || pageText.includes('invalid') ||
                     pageText.includes('not found') || pageText.includes('no payments currently required') ||
                     pageText.includes('no record') || pageText.includes('does not exist') ||
                     pageText.includes('unable to find') || pageText.includes('no matching') ||
                     pageText.includes('enter identification details');

      // Positive indicators — must see explicit payment due confirmation
      const hasAccountDetails = pageText.includes('your account details') || pageText.includes('account number');
      const hasPaymentDue = pageText.includes('payment due') || pageText.includes('amount due') ||
                           pageText.includes('proceed to confirmation') || pageText.includes('proceed to payment');
      
      // Also check for a Proceed/Continue button which only appears for unpaid regos
      let hasProceedButton = false;
      try {
        hasProceedButton = await page.locator('input[type="submit"][value*="Proceed"], input[type="submit"][value*="Continue"], button:has-text("Proceed"), button:has-text("Continue")').count() > 0;
      } catch {}

      // Valid hit: no miss indicators AND positive payment confirmation
      const isHit = !isMiss && hasAccountDetails && (hasPaymentDue || hasProceedButton);

      if (isHit) {
        hitsRef.count++;
        const details = hasPaymentDue ? 'Payment Due' : 'Account Found (proceed button)';
        logger(`[W${id}][HIT] ${plate} - ${details}!`, "green");
        recordHit(plate, details);
        await page.screenshot({ path: path.join(hitsDir, `hit_${plate}.png`), fullPage: true }).catch(() => {});
      }
      // Removed periodic progress logging - only showing hits
    } catch (e: any) {
      // Removed crash logging - only showing hits
      await page.screenshot({ path: path.join(debugDir, `crash_${plate}.png`) }).catch(() => {});
    }

    // Stagger delay per worker to avoid rate limiting
    await page.waitForTimeout(2000 + Math.random() * 4000);
  }

  await page.close();
  // Removed worker finished log - only showing hits
}

export function resetCheckState() {
  currentIndex = 0;
  lock = false;
}

// --- Main ---
const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;
if (isMain) {
  (async () => {
    const { browser } = await launchStealthBrowser();
    const hitsRef = { count: 0 };

    // Create separate stealth context per worker for true concurrent isolation
    // (shared context would leak cookies/storage across parallel plate scans)
    const contexts = await Promise.all(
      Array.from({ length: NUM_WORKERS }, () => browser.newContext())
    );

    // Launch all workers in parallel, each with dedicated context + page
    const workers = Array.from({ length: NUM_WORKERS }, (_, i) =>
      worker(i + 1, contexts[i], hitsRef)
    );

    await Promise.all(workers);

    // Save final progress
    fs.writeFileSync(progressFile, currentIndex.toString());

    // Clean up
    for (const ctx of contexts) {
      try { await ctx.close(); } catch {}
    }
    await browser.close();
  })();
}
