import { chromium } from 'playwright';
const BASE = 'http://localhost:3999';
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
const fails = [];
const check = (name, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name); if (!ok) fails.push(name); };

await page.goto(`${BASE}/login.html`);
await page.fill('#login-password, input[type=password]', 'autonomai');
await page.click('button[type=submit], .btn-primary');
await page.waitForURL(`${BASE}/index.html`, { timeout: 8000 }).catch(() => {});
await page.goto(`${BASE}/index.html`);
await page.waitForLoadState('domcontentloaded');

// 1) Renamed hub sub + tabs
check('hub sub shows PPSR · WAREGO · PAYADV', (await page.textContent('.hub-card[data-target="mod-batch"] .hub-sub'))?.includes('PPSR · WAREGO · PAYADV'));
await page.click('.hub-card[data-target="mod-batch"]');
await page.waitForSelector('#mod-batch.active');
const strip1 = await page.$$eval('#mod-batch .cardops-tab', els => els.map(e => e.textContent.trim()));
check('tab strip = PPSR / WAREGO / PAYADV', JSON.stringify(strip1) === JSON.stringify(['⚡ PPSR','💳 WAREGO','🎯 PAYADV']));
check('mod-batch title = PPSR Runner', (await page.textContent('#mod-batch .module-title'))?.includes('PPSR'));
await page.click('#mod-batch .cardops-tab[data-coop-tab="mod-checkout"]');
await page.waitForSelector('#mod-checkout.active');
check('mod-checkout title = WAREGO', (await page.textContent('#mod-checkout .module-title'))?.includes('WAREGO'));
await page.click('#mod-checkout .cardops-tab[data-coop-tab="mod-top-checkouts"]');
await page.waitForSelector('#mod-top-checkouts.active');
check('PAYADV module title', (await page.textContent('#mod-top-checkouts .module-title'))?.includes('PAYADV'));
check('PAYADV target card', (await page.textContent('.target-card[data-direct-target="payadvantage"] .target-title'))?.trim() === 'PAYADV');

// 2) AutoDork credentials panel
await page.click('.hub-card[data-target="mod-dork"]');
await page.waitForSelector('#mod-dork.active');
await page.waitForSelector('#target-domain', { state: 'visible', timeout: 8000 });
await page.waitForTimeout(800);
check('credentials panel renders', await page.isVisible('#dork-cred-api-key'));
const cur = await page.textContent('#dork-cred-current');
check('current credentials summary loaded', /current: (Scraping Browser|SERP|no backend)/.test(cur || ''));
console.log('   summary line:', (cur || '').trim());

// Save a test key via the UI
await page.fill('#dork-cred-api-key', 'bd_ui_test_key_4321');
await page.fill('#dork-cred-serp-zone', 'mserp_ui');
await page.click('#dork-cred-save');
await page.waitForTimeout(800);
const summaryAfter = await page.textContent('#dork-cred-current');
check('summary switches to SERP backend after save', (summaryAfter || '').includes('SERP'));
console.log('   after save:', (summaryAfter || '').trim());
const hint = await page.textContent('#api-status-hint');
check('api hint reflects SERP engine', (hint || '').includes('SERP'));
check('inputs cleared after save', (await page.$eval('#dork-cred-api-key', el => el.value)) === '');

check('no JS errors', errors.length === 0);
if (errors.length) console.log(errors.slice(0, 3));
console.log(fails.length === 0 ? 'ALL CHECKS PASSED' : 'FAILURES: ' + fails.join(', '));
await browser.close();
process.exit(fails.length === 0 ? 0 : 1);
