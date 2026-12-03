/**
 * Pay Advantage Card Checker — alternate checkout method (pure REST API, no browser).
 *
 * Uses the Pay Advantage v3 `payment_authorizations` endpoint to check cards:
 *  - Charge mode (default, PAYADVANTAGE_CHECK_AMOUNT=1.00): a real $1 capture —
 *    definitive live/declined determination, same as the BPoint / Direct portals.
 *  - Verify mode (PAYADVANTAGE_CHECK_AMOUNT=0): $0 tokenize + verifyCard —
 *    validates the card with the issuer + CVN at zero cost, but does NOT
 *    detect declines/insufficient funds.
 *
 * Docs: https://docs.payadvantage.com.au/docs/charge-credit-cards-in-sandbox
 * Auth: POST {base}/v3/token { grant_type: "password", username, password }
 * Check: POST {base}/v3/payment_authorizations
 *
 * Env:
 *   PAYADVANTAGE_USERNAME / PAYADVANTAGE_PASSWORD   API credentials (portal → Integrations → API)
 *   PAYADVANTAGE_API_BASE     Override base URL. Default: live unless the username
 *                             starts with "test_" (sandbox heuristic).
 *   PAYADVANTAGE_CHECK_AMOUNT Charge amount in AUD. Default 1.00; 0 = verify-only.
 *   PAYADVANTAGE_ONCHARGE_FEES On-charge merchant fees to the card. Default false.
 *   PAYADVANTAGE_CUSTOMER_EXTERNAL_ID  Customer created for checks. Default REGOOPS-CARDCHECK.
 *   PAYADVANTAGE_CARDS_QUEUE  Card queue path. Default bpoint/cards_queue.txt (shared queue).
 *   PAYADVANTAGE_DELAY_MS     Delay between batch checks. Default 2000.
 *   PAYADVANTAGE_TIMEOUT_MS   Per-request timeout. Default 60000.
 */

import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  extractCardFromLine,
  capCardholderName,
  liveCardVaultFile,
} from './checkout_helpers.js';
import { lookupBin, extractBin } from './bin_lookup.js';

// --- Paths ---
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const dataDir = path.join(rootDir, 'data');
const resultsDir = path.join(rootDir, 'results', 'payadvantage');

const statusFile = path.join(dataDir, 'payadvantage_status.json');
const resultsFile = path.join(resultsDir, 'payadvantage_results.json');

export const PA_TARGET_ID = 'payadvantage';
export const PA_TARGET_NAME = 'PAYADV';

// --- Config ---
export function paApiBase(): string {
  if (process.env.PAYADVANTAGE_API_BASE) {
    return process.env.PAYADVANTAGE_API_BASE.replace(/\/+$/, '');
  }
  // Sandbox credentials carry a test_ prefix — route them at the test API.
  const username = process.env.PAYADVANTAGE_USERNAME || '';
  return username.startsWith('test_')
    ? 'https://api.test.payadvantage.com.au'
    : 'https://api.payadvantage.com.au';
}

export function payAdvantageConfigured(): boolean {
  return Boolean(process.env.PAYADVANTAGE_USERNAME && process.env.PAYADVANTAGE_PASSWORD);
}

export function paCheckAmount(): number {
  const raw = parseFloat(String(process.env.PAYADVANTAGE_CHECK_AMOUNT ?? '1.00'));
  if (!Number.isFinite(raw) || raw < 0) return 1.00;
  return Math.round(raw * 100) / 100;
}

function paTimeoutMs(): number {
  const raw = parseInt(String(process.env.PAYADVANTAGE_TIMEOUT_MS ?? '60000'), 10);
  return Number.isFinite(raw) && raw >= 5000 ? raw : 60000;
}

function paCustomerExternalId(): string {
  return process.env.PAYADVANTAGE_CUSTOMER_EXTERNAL_ID || 'REGOOPS-CARDCHECK';
}

// --- Types ---
export type PaOutcome =
  | 'APPROVED'
  | 'DECLINED'
  | 'UNDETERMINED'
  | 'INVALID_CARD'
  | 'ERROR';

export interface PaCheckResult {
  success: boolean;
  outcome: PaOutcome;
  target: string;
  target_name: string;
  /** Full PAN — Database Logs show it (CVV stripped), like Checkout / BPoint history. */
  card_number: string;
  card_last4: string;
  card_number_masked: string;
  cardholder_name?: string;
  expiry_month?: string;
  expiry_year?: string;
  bin?: string | null;
  bin_info?: any;
  amount: number;
  check_mode: 'charge' | 'verify';
  details: string;
  timestamp: string;
  transaction_date?: string;
  duration: string;
  pa: {
    authorization_code?: string | null;
    payment_code?: string | null;
    payment_status?: string | null;
    fail_code?: string | null;
    fail_reason?: string | null;
    cvn_check?: string | null;
    customer_payment_account?: string | null;
  };
  error?: string;
}

export interface NormalizedPaCard {
  card_number: string;
  expiry_month: string;
  expiry_year: string;
  cvv: string;
  cardholder_name: string;
}

// --- Logging (mirrors bpoint_checkout status-file pattern) ---
function log(msg: string, level: 'info' | 'success' | 'error' | 'warning' | 'debug' = 'info') {
  const ts = new Date().toLocaleTimeString();
  const prefix = { info: 'ℹ', success: '✓', error: '✗', warning: '⚠', debug: '·' }[level];
  const line = `[${ts}] [PAYADVANTAGE] ${prefix} ${msg}`;
  console.log(line);
  if (level === 'debug') return;
  try {
    const status = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : { logs: [] };
    status.logs = (status.logs || []).concat(line).slice(-200);
    status.timestamp = new Date().toISOString();
    safeWrite(statusFile, status);
  } catch {}
}

function safeWrite(filePath: string, data: any) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (e: any) {
    log(`Failed to write ${filePath}: ${e.message}`, 'error');
  }
}

// --- Card normalisation -------------------------------------------------------

/**
 * Accepts a card line (any text format) or an object with alternative key
 * spellings (pan/mm/yy/cvc/holder, card_number/expiry_month/…), and returns
 * the canonical shape used across the checkout modules.
 */
export function normalizePaCard(cardInput: string | Record<string, any> | null | undefined): NormalizedPaCard | null {
  if (!cardInput) return null;

  let pan = '';
  let mm = '';
  let yy = '';
  let cvv = '';
  let holder = '';

  if (typeof cardInput === 'string') {
    const card = extractCardFromLine(cardInput);
    if (card) {
      pan = card.card_number;
      mm = card.expiry_month;
      yy = card.expiry_year;
      cvv = card.cvv;
      holder = card.cardholder_name || '';
    }
  } else {
    const obj: Record<string, any> = cardInput;
    pan = String(obj.card_number ?? obj.pan ?? obj.number ?? obj.cardnumber ?? '').replace(/\D/g, '');
    mm = String(obj.expiry_month ?? obj.mm ?? obj.month ?? '').replace(/\D/g, '');
    yy = String(obj.expiry_year ?? obj.yy ?? obj.year ?? '').replace(/\D/g, '');
    cvv = String(obj.cvv ?? obj.cvc ?? obj.cvn ?? obj.cvv2 ?? '').replace(/\D/g, '');
    holder = String(obj.cardholder_name ?? obj.holder ?? obj.name ?? obj.cardholder ?? '');
  }

  const number = pan.replace(/\D/g, '');
  if (!/^\d{13,19}$/.test(number)) return null;

  if (yy.length === 4) yy = yy.slice(2);
  if (!/^\d{2}$/.test(yy)) return null;

  const month = mm.padStart(2, '0');
  if (!/^(0[1-9]|1[0-2])$/.test(month)) return null;

  return {
    card_number: number,
    expiry_month: month,
    expiry_year: yy,
    cvv,
    cardholder_name: capCardholderName(holder) || 'Card Checker',
  };
}

/** Convert the canonical 2-digit year to the 4-digit year the API requires. */
export function paFourDigitYear(yy: string): number {
  const two = yy.slice(-2);
  return 2000 + parseInt(two, 10);
}

/** Split a cardholder name into API first/last name parts. */
export function paCardholderParts(name: string | undefined): { firstName: string; lastName: string } {
  const clean = (name || '').trim() || 'Card Checker';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: 'Card', lastName: 'Checker' };
  if (parts.length === 1) return { firstName: parts[0], lastName: 'Cardholder' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

// --- Outcome mapping ----------------------------------------------------------

/**
 * The live Pay Advantage API returns PascalCase keys (Status, Payment,
 * CvnCheckResponse, …) while the published OpenAPI schema documents camelCase.
 * Normalise both to camelCase so downstream logic is shape-stable.
 */
export function normalizePaAuthBody(body: any): any {
  if (!body || typeof body !== 'object') return body;
  const payment = body.payment ?? body.Payment ?? null;
  const cpa = body.customerPaymentAccount ?? body.CustomerPaymentAccount ?? null;
  const out: Record<string, any> = {
    code: body.code ?? body.Code ?? null,
    status: body.status ?? body.Status ?? null,
    amountAuthorized: body.amountAuthorized ?? body.AmountAuthorized ?? null,
    cvnCheckResponse: body.cvnCheckResponse ?? body.CvnCheckResponse ?? null,
    failCode: body.failCode ?? body.FailCode ?? null,
    failReason: body.failReason ?? body.FailReason ?? null,
    messages: body.messages ?? body.Messages ?? undefined,
    errorCode: body.errorCode ?? body.ErrorCode ?? undefined,
    payment: payment
      ? {
          code: payment.code ?? payment.Code ?? null,
          status: payment.status ?? payment.Status ?? null,
          failCode: payment.failCode ?? payment.FailCode ?? null,
          failReason: payment.failReason ?? payment.FailReason ?? null,
        }
      : null,
    customerPaymentAccount: cpa ? { code: cpa.code ?? cpa.Code ?? null } : null,
  };
  return out;
}

/**
 * Map a Pay Advantage payment authorization response to our standard checkout
 * outcome. Pure function — unit tested.
 *
 *  - 201 + status "success" (+ payment succeeded or no payment for $0) → APPROVED
 *  - 201 + status "failure" / payment "failed"                      → DECLINED
 *  - 201 + payment "undetermined" (after polling)                   → UNDETERMINED
 *  - 400 (request_error, e.g. invalid card number)                  → INVALID_CARD
 *  - 401                                                            → re-auth handled upstream
 *  - anything else                                                  → ERROR
 */
export function mapPaAuthorizationToOutcome(
  rawBody: any,
  httpStatus: number,
  mode: 'charge' | 'verify'
): { outcome: PaOutcome; details: string } {
  const body = normalizePaAuthBody(rawBody);
  if (httpStatus === 201 || httpStatus === 200) {
    const status = String(body.status ?? '').toLowerCase();
    const paymentStatus = String(body.payment?.status ?? '').toLowerCase();
    const failReason = body.failReason || body.payment?.failReason || null;
    const failCode = body.failCode || body.payment?.failCode || null;

    if (paymentStatus === 'undetermined' || status === 'undetermined') {
      return { outcome: 'UNDETERMINED', details: 'Undetermined — issuer response pending, do not re-charge until resolved.' };
    }
    if (status === 'success' && paymentStatus !== 'failed') {
      const cvn = body.cvnCheckResponse ? ` (CVN ${body.cvnCheckResponse})` : '';
      const details = mode === 'verify'
        ? `Card verified with issuer & tokenized${cvn}`
        : `Payment approved — $${Number(body.amountAuthorized ?? 0).toFixed(2)} captured${cvn}`;
      return { outcome: 'APPROVED', details };
    }
    if (status === 'failure' || paymentStatus === 'failed') {
      const reason = failReason || 'Declined by issuer.';
      return { outcome: 'DECLINED', details: `${reason}${failCode ? ` [${failCode}]` : ''}` };
    }
    return { outcome: 'ERROR', details: `Unexpected authorization status "${body.status ?? 'unknown'}".` };
  }

  const messages: string[] = Array.isArray(body.messages) ? body.messages : [];
  if (httpStatus === 400 || httpStatus === 422) {
    const detail = messages.length ? messages.join(' ') : 'Invalid request.';
    return { outcome: 'INVALID_CARD', details: detail };
  }
  if (httpStatus === 404) {
    return { outcome: 'ERROR', details: messages.join(' ') || 'Not found.' };
  }

  return {
    outcome: 'ERROR',
    details: `Pay Advantage API error (HTTP ${httpStatus})${messages.length ? `: ${messages.join(' ')}` : ''}`,
  };
}

// --- API client ----------------------------------------------------------------

let cachedToken: { token: string; expiresAt: number } | null = null;
let cachedCustomerCode: string | null = null;

async function paFetch(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), paTimeoutMs());
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

async function paGetToken(force = false): Promise<string> {
  if (!force && cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }
  if (!payAdvantageConfigured()) {
    throw new Error('Pay Advantage credentials missing. Set PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD.');
  }
  const { status, body } = await paFetch(`${paApiBase()}/v3/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'password',
      username: process.env.PAYADVANTAGE_USERNAME,
      password: process.env.PAYADVANTAGE_PASSWORD,
    }),
  });
  if (status !== 200 || !body?.access_token) {
    const rawMessages = body?.Messages ?? body?.messages;
    const messages = Array.isArray(rawMessages) ? rawMessages.join(' ') : body?.error || '';
    throw new Error(`Pay Advantage auth failed (HTTP ${status})${messages ? `: ${messages}` : ''}`);
  }
  cachedToken = {
    token: body.access_token,
    expiresAt: Date.now() + (Number(body.expires_in) || 1800) * 1000,
  };
  return cachedToken.token;
}

/** Authenticated request — transparently refreshes the token once on a 401. */
async function paApi(
  method: 'GET' | 'POST',
  urlPath: string,
  payload?: any
): Promise<{ status: number; body: any }> {
  const call = async (token: string) =>
    paFetch(`${paApiBase()}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });

  const token = await paGetToken();
  let res = await call(token);
  if (res.status === 401) {
    const fresh = await paGetToken(true);
    res = await call(fresh);
  }
  return res;
}

/**
 * Ensure a dedicated customer exists for card checks. Customers are matched by
 * ExternalID (creating duplicates is possible, so search first), and the code is
 * cached in-process for subsequent checks.
 */
export async function ensurePaCustomer(): Promise<string> {
  if (cachedCustomerCode) return cachedCustomerCode;
  const externalId = paCustomerExternalId();

  const search = await paApi('GET', `/v3/customers?externalid=${encodeURIComponent(externalId)}&per_page=1`);
  // Live API returns { Records: [...] } (PascalCase); schema docs say records.
  const rawRecords = search.body?.Records ?? search.body?.records;
  const records = Array.isArray(rawRecords) ? rawRecords : [];
  const found: string | null = records.length > 0 ? (records[0].code ?? records[0].Code ?? null) : null;
  if (found) {
    cachedCustomerCode = found;
    return found;
  }

  const created = await paApi('POST', '/v3/customers', {
    IsConsumer: true,
    SendDirectDebitErrorEmails: false,
    SendPaymentReceiptEmails: false,
    FirstName: 'Card',
    LastName: 'Checker',
    Email: 'cardcheck@regoops.local',
    ExternalID: externalId,
  });
  const code: string | null = created.body?.code ?? created.body?.Code ?? null;
  if (created.status !== 201 || !code) {
    const rawMessages = created.body?.Messages ?? created.body?.messages;
    const messages = Array.isArray(rawMessages) ? rawMessages.join(' ') : '';
    throw new Error(`Failed to create Pay Advantage customer (HTTP ${created.status})${messages ? `: ${messages}` : ''}`);
  }
  cachedCustomerCode = code;
  return code;
}

/** GET /v3/payments/{code} — used to resolve undetermined authorizations. */
async function paGetPaymentStatus(paymentCode: string): Promise<string | null> {
  const res = await paApi('GET', `/v3/payments/${encodeURIComponent(paymentCode)}`);
  const status = res.body?.status ?? res.body?.Status;
  return typeof status === 'string' ? status.toLowerCase() : null;
}

// --- Core card check -------------------------------------------------------------

export interface PaCheckOptions {
  /** Override the env-configured check amount for this call. */
  amount?: number;
}

export async function checkCardWithPayAdvantage(
  cardInput: string | Record<string, any>,
  opts: PaCheckOptions = {}
): Promise<PaCheckResult> {
  const startedAt = Date.now();
  const amount = Math.max(0, Math.round((opts.amount ?? paCheckAmount()) * 100) / 100);
  const mode: 'charge' | 'verify' = amount > 0 ? 'charge' : 'verify';

  const card = normalizePaCard(cardInput);
  if (!card) {
    return {
      success: false,
      outcome: 'ERROR',
      target: PA_TARGET_ID,
      target_name: PA_TARGET_NAME,
      card_number: '',
      card_last4: '',
      card_number_masked: '',
      amount,
      check_mode: mode,
      details: 'Invalid card format — could not extract card number, expiry, or holder.',
      timestamp: new Date().toISOString(),
      duration: '0s',
      pa: {},
      error: 'Invalid card format',
    };
  }

  const last4 = card.card_number.slice(-4);
  const bin = extractBin(card.card_number);
  let binInfo: any = null;
  try { binInfo = bin ? lookupBin(bin) : null; } catch {}

  const finish = (outcome: PaOutcome, details: string, pa: PaCheckResult['pa'], error?: string): PaCheckResult => ({
    success: outcome === 'APPROVED',
    outcome,
    target: PA_TARGET_ID,
    target_name: PA_TARGET_NAME,
    card_number: card.card_number,
    card_last4: last4,
    card_number_masked: `•••• ${last4}`,
    cardholder_name: card.cardholder_name,
    expiry_month: card.expiry_month,
    expiry_year: card.expiry_year,
    bin,
    bin_info: binInfo,
    amount,
    check_mode: mode,
    details,
    timestamp: new Date().toISOString(),
    transaction_date: new Date().toISOString(),
    duration: `${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    pa,
    ...(error ? { error } : {}),
  });

  if (!payAdvantageConfigured()) {
    return finish(
      'ERROR',
      'Pay Advantage credentials missing — set PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD.',
      {},
      'Pay Advantage not configured'
    );
  }

  try {
    const customerCode = await ensurePaCustomer();
    const { firstName, lastName } = paCardholderParts(card.cardholder_name);

    const payload: Record<string, any> = {
      customer: { code: customerCode },
      creditCard: {
        cardNumber: card.card_number,
        expiryMonth: parseInt(card.expiry_month, 10),
        expiryYear: paFourDigitYear(card.expiry_year),
        cardholder: { firstName, lastName },
      },
      amount,
      externalID: `PACHECK-${last4}-${Date.now().toString(36)}`.slice(0, 50),
      onchargeFees: /^(1|true|yes)$/i.test(String(process.env.PAYADVANTAGE_ONCHARGE_FEES ?? 'false')),
      verifyCard: true,
      cvn: /^\d{3,4}$/.test(card.cvv) ? card.cvv : null,
    };
    if (mode === 'charge') {
      payload.performCapture = true;
      payload.description = 'Card check';
    }

    const res = await paApi('POST', '/v3/payment_authorizations', payload);
    const body = normalizePaAuthBody(res.body);

    // Undetermined payments must not be re-charged — poll the payment instead.
    let mapped = mapPaAuthorizationToOutcome(body, res.status, mode);
    if (mapped.outcome === 'UNDETERMINED' && body?.payment?.code) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await new Promise(r => setTimeout(r, 5000));
        const paymentStatus = await paGetPaymentStatus(body.payment.code);
        if (paymentStatus && paymentStatus !== 'undetermined') {
          body.payment.status = paymentStatus;
          mapped = mapPaAuthorizationToOutcome(body, res.status, mode);
          break;
        }
      }
    }

    const pa: PaCheckResult['pa'] = {
      authorization_code: body?.code ?? null,
      payment_code: body?.payment?.code ?? null,
      payment_status: body?.payment?.status ?? null,
      fail_code: body?.failCode ?? body?.payment?.failCode ?? null,
      fail_reason: body?.failReason ?? body?.payment?.failReason ?? null,
      cvn_check: body?.cvnCheckResponse ?? null,
      customer_payment_account: body?.customerPaymentAccount?.code ?? null,
    };

    if (mapped.outcome === 'APPROVED') {
      recordLiveCard(card);
    }
    return finish(mapped.outcome, mapped.details, pa);
  } catch (err: any) {
    const message = err?.name === 'AbortError'
      ? `Pay Advantage timeout after ${paTimeoutMs() / 1000}s`
      : err?.message || 'Unknown Pay Advantage error';
    return finish('ERROR', message, {}, message);
  }
}

// --- Vault -------------------------------------------------------------------------

/** Dead list (ppsr/input_cards.txt) — pan|mm|yy|cvv lines, shared with PPSR. */
const deadListFile = path.join(rootDir, 'ppsr', 'input_cards.txt');

/** Append a dead card to the dead list (deduped). Mirrors checkout.ts routing. */
export function appendDeadCard(card: NormalizedPaCard): boolean {
  const line = `${card.card_number}|${card.expiry_month}|${card.expiry_year}|${card.cvv}`;
  try {
    let existing: string[] = [];
    if (fs.existsSync(deadListFile)) {
      existing = fs.readFileSync(deadListFile, 'utf8').split('\n').filter(Boolean);
    }
    if (existing.some(l => l.trim() === line)) return false;
    const dir = path.dirname(deadListFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(deadListFile, line + '\n');
    log(`Card ****${card.card_number.slice(-4)} moved to dead list (ppsr)`, 'warning');
    return true;
  } catch (err: any) {
    log(`Failed to write dead list: ${err.message}`, 'error');
    return false;
  }
}

/** Append an approved card to the shared live card vault (data/live_card_vault.json). */
export function recordLiveCard(card: NormalizedPaCard) {
  try {
    if (card.card_number.length < 13) return;

    let vault: any[] = [];
    if (fs.existsSync(liveCardVaultFile)) {
      try {
        vault = JSON.parse(fs.readFileSync(liveCardVaultFile, 'utf8'));
      } catch {}
    }
    if (vault.some((c: any) => c.card_number === card.card_number)) return;

    vault.push({
      card_number: card.card_number,
      card_last4: card.card_number.slice(-4),
      expiry_month: card.expiry_month,
      expiry_year: card.expiry_year,
      cvv: card.cvv || '',
      cardholder_name: card.cardholder_name || 'Cardholder',
      source_plate: 'PAYADVANTAGE',
      verified_at: new Date().toISOString(),
      details: 'Pay Advantage API card check',
    });
    fs.writeFileSync(liveCardVaultFile, JSON.stringify(vault, null, 2));
    log(`Card ****${card.card_number.slice(-4)} saved to live card vault (payadvantage)`, 'success');
  } catch (err: any) {
    log(`Failed to write live card vault: ${err.message}`, 'error');
  }
}

// --- Batch worker --------------------------------------------------------------------

function loadPaCardQueue(): NormalizedPaCard[] {
  const queuePath = process.env.PAYADVANTAGE_CARDS_QUEUE
    ? path.resolve(process.env.PAYADVANTAGE_CARDS_QUEUE)
    : path.join(rootDir, 'bpoint', 'cards_queue.txt');
  if (!fs.existsSync(queuePath)) {
    return [];
  }
  const pool: NormalizedPaCard[] = [];
  for (const line of fs.readFileSync(queuePath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const normalized = normalizePaCard(trimmed);
    if (normalized) pool.push(normalized);
  }
  log(`Loaded ${pool.length} cards from queue ${queuePath}`, 'info');
  return pool;
}

async function runPaWorker() {
  log('═══════════════════════════════════════════════════════════', 'info');
  log('PAY ADVANTAGE CARD CHECK — ALTERNATE CHECKOUT (API)', 'info');
  log(`Base: ${paApiBase()} | Amount: $${paCheckAmount().toFixed(2)} (${paCheckAmount() > 0 ? 'charge' : 'verify-only'})`, 'info');
  log('═══════════════════════════════════════════════════════════', 'info');

  if (!payAdvantageConfigured()) {
    log('No Pay Advantage credentials. Set PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD.', 'error');
    process.exit(1);
  }

  const cards = loadPaCardQueue();
  if (cards.length === 0) {
    log('No cards in queue. Load cards via the Cards Queue or set PAYADVANTAGE_CARDS_QUEUE.', 'error');
    process.exit(1);
  }

  [dataDir, resultsDir].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });

  // Verify credentials before writing "running" state.
  try {
    await paGetToken(true);
    log('Authenticated with Pay Advantage API', 'success');
    await ensurePaCustomer();
    log('Card-check customer ready', 'success');
  } catch (e: any) {
    log(`Auth failed: ${e.message}`, 'error');
    safeWrite(statusFile, {
      is_running: false,
      total: 0,
      completed: 0,
      approved: 0,
      declined: 0,
      current: null,
      results: [],
      logs: [`${new Date().toLocaleTimeString()} [PAYADVANTAGE] ✗ Auth failed: ${e.message}`],
      timestamp: new Date().toISOString(),
    });
    process.exit(1);
  }

  const existingStatus = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : { logs: [] };
  const results: PaCheckResult[] = [];
  safeWrite(statusFile, {
    is_running: true,
    total: cards.length,
    completed: 0,
    approved: 0,
    declined: 0,
    current: null,
    results: [],
    logs: existingStatus.logs || [],
    timestamp: new Date().toISOString(),
  });

  // A dashboard Stop (or Ctrl-C) sends SIGINT: mark the run stopped first so a
  // crash does not leave `is_running: true` behind in the status file.
  let shuttingDown = false;
  const markStopped = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      log(`Run interrupted (${signal}) — marking status stopped`, 'warning');
      const snapshot = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : {};
      snapshot.is_running = false;
      snapshot.current = null;
      snapshot.timestamp = new Date().toISOString();
      safeWrite(statusFile, snapshot);
    } catch {}
  };
  process.once('SIGINT', () => { markStopped('SIGINT'); process.exit(130); });
  process.once('SIGTERM', () => { markStopped('SIGTERM'); process.exit(143); });

  const delayMs = (() => {
    const raw = parseInt(String(process.env.PAYADVANTAGE_DELAY_MS ?? '2000'), 10);
    return Number.isFinite(raw) && raw >= 0 ? raw : 2000;
  })();

  let approved = 0;
  let declined = 0;

  for (let i = 0; i < cards.length; i++) {
    if (shuttingDown) break;
    const card = cards[i];
    try {
      const status = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : {};
      status.current = {
        index: i + 1,
        total: cards.length,
        card: `•••• ${card.card_number.slice(-4)}`,
        expiry: `${card.expiry_month}/${card.expiry_year}`,
      };
      safeWrite(statusFile, status);
    } catch {}

    log(`Checking card •••• ${card.card_number.slice(-4)} (${card.expiry_month}/${card.expiry_year}) — ${i + 1}/${cards.length}`, 'info');

    const result = await checkCardWithPayAdvantage(card);
    results.push(result);

    if (result.outcome === 'APPROVED') approved++;
    else if (result.outcome === 'DECLINED') {
      declined++;
      // Dead card → dead list (same routing as the full payment flow).
      appendDeadCard(card);
    }

    const level =
      result.outcome === 'APPROVED' ? 'success' :
      result.outcome === 'DECLINED' ? 'warning' : 'error';
    log(`Card •••• ${result.card_last4}: ${result.outcome} — ${result.details}`, level);

    try {
      const status = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : {};
      status.completed = results.length;
      status.approved = approved;
      status.declined = declined;
      status.results = results;
      status.current = null;
      status.timestamp = new Date().toISOString();
      safeWrite(statusFile, status);
    } catch {}
    safeWrite(resultsFile, results);

    if (i < cards.length - 1 && delayMs > 0) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  let finalLogs: any[] = [];
  try {
    finalLogs = JSON.parse(fs.readFileSync(statusFile, 'utf-8')).logs || [];
  } catch {}
  safeWrite(statusFile, {
    is_running: false,
    total: cards.length,
    completed: results.length,
    approved,
    declined,
    current: null,
    results,
    logs: finalLogs,
    timestamp: new Date().toISOString(),
  });
  safeWrite(resultsFile, results);

  log('═══════════════════════════════════════════════════════════', 'info');
  log(`PAY ADVANTAGE CHECK COMPLETE — ${results.length} checked, ${approved} approved, ${declined} declined`, 'info');
  log(`Results saved to: ${resultsFile}`, 'info');
  log(`Status file: ${statusFile}`, 'info');
}

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;

if (isMain) {
  runPaWorker().catch(err => {
    log(`Worker crashed: ${err?.message || err}`, 'error');
    process.exit(1);
  });
}






