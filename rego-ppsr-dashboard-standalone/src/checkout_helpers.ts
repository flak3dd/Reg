/**
 * Shared card-logging helpers for unit testing without loading Playwright/browser stack.
 * Provides file-system-backed vault and dead-list operations used by multiple checkout lanes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

/** Minimal page shape used by helpers (real Playwright Page is compatible). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PageLike = any;

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
export const dataDir = path.join(rootDir, 'data');
export const scannerResultsDir = path.join(rootDir, 'results', 'wa_scanner');
export const checkoutResultsDir = path.join(rootDir, 'results', 'wa_checkout');
export const screenshotsDir = path.join(rootDir, 'screenshots', 'wa_checkout');
export const logFile = path.join(checkoutResultsDir, 'wa_checkout_log.txt');
export const waHitsFile = path.join(scannerResultsDir, 'wa_hits.txt');
export const waCheckoutResultsFile = path.join(checkoutResultsDir, 'wa_checkout_results.json');
export const pendingPaymentFile = path.join(dataDir, 'wa_pending_payment.json');
export const selectedCardFile = path.join(dataDir, 'wa_selected_card.json');
export const cardQueueFile = path.join(dataDir, 'wa_card_queue.json');
export const termConfigFile = path.join(dataDir, 'wa_checkout_term.json');
export const liveCardVaultFile = path.join(dataDir, 'live_card_vault.json');
export const ppsrCardsFile = path.join(rootDir, 'ppsr', 'input_cards.txt');
/** Written by /api/checkout/retest — skip no-pay plates until payment found, then stop. */
export const retestModeFile = path.join(dataDir, 'wa_retest_mode.json');

/**
 * Canonical path to the shared PPSR dead-card list (ppsr/input_cards.txt).
 * Exported so checkout modules and tests can reference the same absolute path without
 * re-resolving `path.join(rootDir, 'ppsr', 'input_cards.txt')` independently.
 */
export const ppsrDeadListFile = path.join(rootDir, 'ppsr', 'input_cards.txt');

/** Last 4 digits of a PAN (digits only). */
export function cardLast4(pan: string | undefined | null): string {
  const digits = String(pan ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : digits;
}

/** Masked PAN for browser display (never full number). */
export function maskPan(pan: string | undefined | null): string {
  const l4 = cardLast4(pan);
  return l4 ? `****${l4}` : '';
}

/** Strip CVV/CSC from a card-like object. By default also mask PAN to last4.
 *  Pass `{ keepPan: true }` for Database Logs so the full card number is shown. */
export function redactCardForClient(card: any, opts?: { keepPan?: boolean }): any {
  if (card == null || typeof card !== 'object') return card;
  const out: any = { ...card };
  const rawNum = out.card_number ?? out.number ?? out.pan ?? '';
  const l4 = out.card_last4 || cardLast4(rawNum);
  if (!opts?.keepPan) {
    if ('card_number' in out) out.card_number = l4 ? `****${l4}` : '';
    if ('number' in out) out.number = l4 ? `****${l4}` : '';
    if ('pan' in out) out.pan = l4 ? `****${l4}` : '';
  }
  if (l4) out.card_last4 = l4;
  // Never expose CVV/CSC/CVC to the browser
  if ('cvv' in out) out.cvv = '';
  if ('csc' in out) out.csc = '';
  if ('cvc' in out) out.cvc = '';
  if ('card_cvv' in out) out.card_cvv = '';
  if ('security_code' in out) out.security_code = '';
  return out;
}

/** Redact PANs and CVV-like secrets from free-form log / JSON text. */
export function redactSecretsInText(msg: string): string {
  let s = String(msg ?? '');
  // Pipe-format card lines: number|mm|yy|cvv
  s = s.replace(/\b(\d{13,19})\|(\d{1,2})\|(\d{2,4})\|(\d{3,4})\b/g, (_m, pan, mm, yy) => {
    return `${maskPan(pan)}|${mm}|${yy}|***`;
  });
  // Long digit runs that look like PANs
  s = s.replace(/\b\d[\d -]{11,22}\d\b/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length < 13 || d.length > 19) return m;
    return maskPan(d);
  });
  s = s.replace(/\b(cvv|csc|cvc|cvn|card_cvv)\s*[:=]\s*\d{3,4}\b/gi, '$1=***');
  return s;
}

export const RANDOM_FIRST_NAMES = [
  'James', 'Oliver', 'William', 'Jack', 'Noah', 'Thomas', 'Lucas', 'Liam', 'Alexander', 'Ethan',
  'Henry', 'Max', 'Charlie', 'Samuel', 'Benjamin', 'Daniel', 'Matthew', 'Harry', 'Mason', 'Leo',
  'Charlotte', 'Olivia', 'Amelia', 'Isla', 'Mia', 'Ava', 'Grace', 'Chloe', 'Willow', 'Sophie',
  'Emily', 'Ella', 'Harper', 'Zoe', 'Ruby', 'Evie', 'Sarah', 'Emma', 'Jessica', 'Georgia',
  'David', 'John', 'Michael', 'Robert', 'Daniel', 'Christopher', 'Ryan', 'Nathan', 'Caleb', 'Isaac'
];

export const RANDOM_LAST_NAMES = [
  'Smith', 'Jones', 'Williams', 'Brown', 'Wilson', 'Taylor', 'Johnson', 'White', 'Martin', 'Anderson',
  'Thompson', 'Nguyen', 'Thomas', 'Walker', 'Harris', 'Lee', 'Ryan', 'Robinson', 'Kelly', 'King',
  'Davis', 'Wright', 'Evans', 'Clark', 'Roberts', 'Hall', 'Campbell', 'Edwards', 'Turner', 'Phillips',
  'Miller', 'Watson', 'Cooper', 'Peterson', 'Collins', 'Hughes', 'Bennett', 'Carter', 'Stewart', 'Morgan'
];

export function generateRandomName(): string {
  const first = RANDOM_FIRST_NAMES[Math.floor(Math.random() * RANDOM_FIRST_NAMES.length)];
  const last = RANDOM_LAST_NAMES[Math.floor(Math.random() * RANDOM_LAST_NAMES.length)];
  return `${first} ${last}`;
}

export function formatCardToPipe(card: ExtractedCard | { cardholder_name?: string; card_number?: string; expiry_month?: string; expiry_year?: string; cvv?: string }): string {
  const name = card.cardholder_name && card.cardholder_name !== 'Valued Customer' && card.cardholder_name !== 'Unknown'
    ? capCardholderName(card.cardholder_name)
    : generateRandomName();
  const pan = String(card.card_number || '').replace(/[\s-]/g, '');
  const mm = String(card.expiry_month || '12').padStart(2, '0');
  const yy = String(card.expiry_year || '27').slice(-2);
  const cvv = String(card.cvv || '');
  return `${name}|${pan}|${mm}|${yy}|${cvv}`;
}

export interface ExtractedCard {
  cardholder_name: string;
  card_number: string;
  expiry_month: string;
  expiry_year: string;
  cvv: string;
}

/** Restrict a cardholder name to a maximum of two words (First Last). */
export function capCardholderName(name: string | null | undefined): string {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).join(' ');
}

/** Luhn checksum validation for a digits-only PAN. */
export function luhnValid(pan: string): boolean {
  const digits = String(pan ?? '').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/**
 * Known card issuer patterns for type detection.
 */
interface CardTypePattern {
  type: string;
  patterns: RegExp[];
  lengths: number[];
}

const CARD_TYPE_PATTERNS: CardTypePattern[] = [
  { type: 'Visa', patterns: [/^4/], lengths: [13, 16, 19] },
  { type: 'MasterCard', patterns: [/^5[1-5]/, /^2[2-7]/], lengths: [16, 19] },
  { type: 'AmericanExpress', patterns: [/^3[47]/], lengths: [15] },
  { type: 'Discover', patterns: [/^6(?:011|5)/, /^622(?:12[6-9]|1[3-9][0-9]|[2-8][0-9]{2}|9[0-1][0-9]|92[0-5])/], lengths: [16, 19] },
  { type: 'DinersClub', patterns: [/^3(?:0[0-5]|[68])/], lengths: [14, 16, 19] },
  { type: 'JCB', patterns: [/^35(?:2[89]|[3-8])/], lengths: [16, 19] },
  { type: 'UnionPay', patterns: [/^62/], lengths: [16, 17, 18, 19] },
  { type: 'Maestro', patterns: [/^(?:5[06-8]|6[37])/], lengths: [12, 13, 14, 15, 16, 17, 18, 19] },
];

/**
 * Detect card type from PAN using issuer patterns.
 */
export function detectCardType(pan: string): string | null {
  const digits = pan.replace(/\s/g, '');
  for (const cardType of CARD_TYPE_PATTERNS) {
    for (const pattern of cardType.patterns) {
      if (pattern.test(digits)) {
        if (cardType.lengths.includes(digits.length)) {
          return cardType.type;
        }
      }
    }
  }
  return null;
}

/**
 * Comprehensive card validation with type detection and Luhn check.
 */
export interface CardValidationResult {
  valid: boolean;
  cardType: string | null;
  luhnValid: boolean;
  plausibleIssuer: boolean;
  lengthValid: boolean;
  digitsOnly: boolean;
  errors: string[];
  suggestions: string[];
}

export function validateCardNumber(pan: string): CardValidationResult {
  const digits = pan.replace(/\s/g, '');
  const errors: string[] = [];
  const suggestions: string[] = [];

  // Check for non-digit characters (excluding spaces)
  const hasInvalidChars = /[^\d\s]/.test(pan);
  if (hasInvalidChars) {
    errors.push('Card number contains invalid characters');
  }

  // Check length
  const length = digits.length;
  const lengthValid = length >= 12 && length <= 19;
  if (!lengthValid) {
    errors.push(`Card number length must be 12-19 digits (got ${length})`);
  }

  // Check if digits only (after removing spaces)
  const digitsOnly = /^\d+$/.test(digits);
  if (!digitsOnly && length > 0) {
    errors.push('Card number should contain only digits');
  }

  // Detect card type
  const cardType = detectCardType(pan);

  // Luhn check
  const luhnValidResult = luhnValid(pan);

  // Plausible issuer check
  const plausibleIssuer = plausibleIin(pan);

  // Type-specific validation
  if (cardType === 'AmericanExpress' && length !== 15) {
    errors.push('American Express cards should have 15 digits');
  }

  if (!luhnValidResult && length >= 12) {
    errors.push('Card number fails Luhn algorithm check');
    suggestions.push('Check for typos in the card number');
    suggestions.push('Try re-entering the card number');
  }

  const valid = errors.length === 0 && luhnValidResult;

  return {
    valid,
    cardType,
    luhnValid: luhnValidResult,
    plausibleIssuer,
    lengthValid,
    digitsOnly,
    errors,
    suggestions,
  };
}

export function getSupportedCardTypes(): { type: string; patterns: string[]; lengths: number[] }[] {
  return CARD_TYPE_PATTERNS.map(t => ({
    type: t.type,
    patterns: t.patterns.map(p => p.toString()),
    lengths: t.lengths,
  }));
}



/** Plausible issuer prefix (Visa 4, Mastercard 51-55 / 2-series, Amex 34/37, Discover/UnionPay 6). */
function plausibleIin(pan: string): boolean {
  if (!/^\d{13,19}$/.test(pan)) return false;
  const n = pan.charCodeAt(0) - 48;
  const n2 = pan.charCodeAt(1) - 48;
  if (n === 4) return true;
  if (n === 2) return true;
  if (n === 5 && n2 >= 1 && n2 <= 5) return true;
  if (n === 3 && (n2 === 4 || n2 === 7)) return true;
  if (n === 6) return true;
  return false;
}

/**
 * A digit run longer than 19 digits means foreign digits are glued to the PAN
 * (e.g. "External Order ID: 12140682" + "4363952101206451" → "121406824363952101206451").
 * The PAN is the run suffix that scores best on issuer prefix, Luhn and common length.
 */
function bestGluedSuffix(run: string): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (let len = 13; len <= 19 && len <= run.length; len++) {
    const cand = run.slice(run.length - len);
    let score = 0;
    if (plausibleIin(cand)) score += 25;
    if (luhnValid(cand)) score += 20;
    if (len === 16) score += 30;
    else if (len === 15 && (cand.startsWith('34') || cand.startsWith('37'))) score += 20;
    else if (len === 19) score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  if (best && (plausibleIin(best) || luhnValid(best))) return best;
  return null;
}

interface PanCandidate {
  pan: string;
  start: number;
  end: number;
}

/**
 * Locate every card number candidate in a line:
 *  - cleanly delimited PANs (13-19 digits, optionally spaced/hyphenated), and
 *  - PANs glued inside longer digit runs (order IDs etc.) via suffix scoring.
 */
function findPanCandidates(raw: string): PanCandidate[] {
  const out: PanCandidate[] = [];
  const formatted = /(?:^|[^\d])(\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}|\d{13,19})(?:[^\d]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = formatted.exec(raw)) !== null) {
    const prefixLen = m[0].startsWith(m[1]) ? 0 : 1;
    const start = m.index + prefixLen;
    const pan = m[1].replace(/[\s-]/g, '');
    // A clean delimiter alone is not proof of a card: phone numbers,
    // reference IDs and dates are also 13-19 digit runs. Require a
    // plausible issuer prefix or a Luhn pass so dump lines with a
    // phone/IP don't mint phantom cards in the queue.
    if (!plausibleIin(pan) && !luhnValid(pan)) continue;
    out.push({ pan, start, end: start + m[1].length });
  }
  const runs = /\d+/g;
  let r: RegExpExecArray | null;
  while ((r = runs.exec(raw)) !== null) {
    const digits = r[0];
    if (digits.length < 20) continue; // 13-19 digit runs are already matched above
    const suffix = bestGluedSuffix(digits);
    if (suffix) {
      out.push({ pan: suffix, start: r.index + digits.length - suffix.length, end: r.index + digits.length });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

interface ExtractedFields {
  expiryMonth: string;
  expiryYear: string;
  cvv: string;
  cardholderName: string;
}

/** Noise words that must never become part of a cardholder name. */
const NAME_NOISE_WORD_RE = /^(cvv|cvc|csc|cvn|ccnum|exp|expiry|expires|date|card|num|number|pan|visa|mastercard|amex|order|bin|bank|brand|country|address|zip|postal|phone|email|check|results|unknown|city|state|dob|live|external|code|holder|name)$/i;

/** Score how much a cleaned text segment looks like a person's name (0 = not a name). */
function personNameScore(segment: string): number {
  const words = segment.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return 0;
  let score = 0;
  for (const w of words) {
    if (!/^[A-Za-z'’.\-]+$/.test(w)) return 0; // digits / @ / emoji etc.
    if (NAME_NOISE_WORD_RE.test(w)) return 0;
    if (/^[A-Z][a-z'’.\-]+$/.test(w)) score += 3; // Titlecase
    else if (/^[A-Z]{2,}$/.test(w)) score -= 1; // ALLCAPS
    else score += 1; // lowercase
  }
  return score;
}

/**
 * Trim a labeled-name value: cut label words glued onto the surname
 * ("Scott GuthriePHONE" → "Scott Guthrie") and drop noise label words.
 */
function cleanLabeledName(value: string): string {
  const out: string[] = [];
  for (const w of value.split(/\s+/).filter(Boolean)) {
    if (NAME_NOISE_WORD_RE.test(w)) continue; // PHONE, EMAIL, CITY …
    const m = w.match(/^(.+?[a-z])([A-Z]{3,})$/); // "GuthriePHONE" → "Guthrie" + "PHONE"
    out.push(m ? m[1] : w);
  }
  // Names are restricted to a maximum of two words.
  return capCardholderName(out.join(' ').trim());
}

/**
 * Extract expiry / CVV / cardholder name from the text surrounding an
 * already-located PAN. The PAN itself must already be spliced out of `context`.
 */
function extractFields(context: string): ExtractedFields {
  let remaining = context;

  // 2. Extract Expiry — labeled first (EXP DATE: 09/27, EXP: 09|27, EXP: 0927, VALID THRU 09/27), then generic
  let expiryMonth = '';
  let expiryYear = '';

  const labeledExpiry = remaining.match(/(?:exp(?:iry)?\s*date|exp(?:iry|ires)?|valid\s*(?:thru|until))\s*[:=\-]?\s*(\d{1,2})\s*[\/\-|]\s*(\d{2,4})(?!\d)/i)
    || remaining.match(/(?:exp(?:iry)?\s*date|exp(?:iry|ires)?|valid\s*(?:thru|until))\s*[:=\-]?\s*(\d{2})(\d{2})\b/i);
  if (labeledExpiry) {
    const lm = parseInt(labeledExpiry[1], 10);
    if (lm >= 1 && lm <= 12) {
      expiryMonth = String(lm).padStart(2, '0');
      expiryYear = labeledExpiry[2].slice(-2);
      remaining = remaining.replace(labeledExpiry[0], ' ');
    }
  }
  if (!expiryMonth) {
    // Match slash/dash/pipe format: MM/YY, MM/YYYY, MM-YY, MM-YYYY, MM|YY
    const slashExpiry = remaining.match(/(?:^|[^\d])(0[1-9]|1[0-2])[\/\-\|](20\d{2}|\d{2})(?:[^\d]|$)/);
    if (slashExpiry) {
      expiryMonth = slashExpiry[1].padStart(2, '0');
      expiryYear = slashExpiry[2].slice(-2);
      remaining = remaining.replace(slashExpiry[0], ' ');
    } else {
      // Look for 4-digit or 2-digit year (e.g. 2024..2049 or 24..49)
      const yearMatch = remaining.match(/(?:^|[^\d])(20[2-4]\d|[2-4]\d)(?:[^\d]|$)/);
      if (yearMatch) {
        expiryYear = yearMatch[1].slice(-2);
        remaining = remaining.replace(yearMatch[0], ' ');
      }

      // Look for month 01-12 or 1-12
      const monthMatch = remaining.match(/(?:^|[^\d])(0[1-9]|1[0-2]|[1-9])(?:[^\d]|$)/);
      if (monthMatch) {
        expiryMonth = monthMatch[1].padStart(2, '0');
        remaining = remaining.replace(monthMatch[0], ' ');
      }
    }
  }

  // 3. Extract CVV — labeled first (CVV: 508 / CSC=429), then positional (3 or 4 digits)
  let cvv = '';
  const labeledCvv = remaining.match(/\b(?:cvv|cvc|csc|cvn|security\s*code|verification\s*code)\s*[:=\-]?\s*(\d{3,4})\b/i);
  if (labeledCvv) {
    cvv = labeledCvv[1];
    remaining = remaining.replace(labeledCvv[0], ' ');
  } else {
    const cvvMatch = remaining.match(/(?:^|[^\d])(\d{3,4})(?:[^\d]|$)/);
    if (cvvMatch) {
      cvv = cvvMatch[1];
      remaining = remaining.replace(cvvMatch[0], ' ');
    }
  }

  // 3. Cardholder name — labeled value first (FULL NAME: Scott Guthrie), then the
  //    best person-like pipe/semicolon segment (|Ojas Khosla|), then short residue.
  let cardholderName = '';

  const labeledName = remaining.match(/(?:full\s*name|card\s*holder(?:\s*name)?|cardholder(?:\s*name)?|holder|name)\s*[:=]\s*([A-Za-z][A-Za-z'’.\-]*(?:\s+[A-Z][a-z'’.\-]+){0,3})/i);
  if (labeledName) {
    cardholderName = cleanLabeledName(labeledName[1]);
  }

  if (!cardholderName) {
    let bestName = '';
    let bestScore = 0;
    for (const seg of remaining.split(/[|;]+/)) {
      const segTrim = seg.trim();
      if (!segTrim) continue;
      const labelMatch = segTrim.match(/^([a-z][a-z\s]*?)\s*:\s*(.*)$/i);
      let candidate = segTrim;
      if (labelMatch) {
        if (/^(name|cardholder|card\s*holder|holder|full\s*name)$/i.test(labelMatch[1].trim()) && labelMatch[2].trim()) {
          candidate = labelMatch[2].trim();
        } else {
          continue; // labeled noise segment (Order/BIN/Bank/Brand/Zip/...)
        }
      }
      const cleaned = candidate
        .replace(/[,\/\\()\[\]\t:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const score = personNameScore(cleaned);
      if (score > bestScore) {
        bestScore = score;
        bestName = cleaned;
      }
    }
    if (bestScore >= 5) cardholderName = bestName;
  }

  if (!cardholderName) {
    // Residue fallback: keep only short (≤4 word) alphabetic leftovers
    const nameParts: string[] = [];
    for (const seg of remaining.split(/[|;]+/)) {
      const segTrim = seg.trim();
      if (!segTrim) continue;
      const labelMatch = segTrim.match(/^([a-z][a-z\s]*?)\s*:\s*(.*)$/i);
      if (labelMatch) {
        const label = labelMatch[1].trim().toLowerCase();
        if (/^(name|cardholder|card\s*holder|holder)$/.test(label) && labelMatch[2].trim()) {
          nameParts.push(labelMatch[2].trim());
        }
        continue;
      }
      nameParts.push(segTrim);
    }
    const cleaned = nameParts
      .join(' ')
      .replace(/[,\/\\()\[\]\t:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (/[a-zA-Z]{2,}/.test(cleaned)) {
      const words = cleaned
        .split(/\s+/)
        .filter(w => !/^(cvv|cvc|csc|cvn|ccnum|exp|expiry|expires|date|card|num|number|pan|visa|mastercard|amex|order|bin|bank|brand|country|address|zip|postal|phone|email)$/i.test(w) && /[a-zA-Z]/.test(w));
      if (words.length > 0 && words.length <= 4) {
        cardholderName = words.join(' ');
      }
    }
  }

  return { expiryMonth, expiryYear, cvv, cardholderName };
}

function finalizeCard(pan: string, f: ExtractedFields): ExtractedCard {
  // Cardholder names are restricted to a maximum of two words.
  let cardholderName = capCardholderName(f.cardholderName);
  if (!cardholderName || cardholderName === 'Valued Customer' || cardholderName === 'Unknown') {
    cardholderName = generateRandomName();
  }
  return {
    cardholder_name: cardholderName,
    card_number: pan,
    expiry_month: f.expiryMonth || '12',
    expiry_year: f.expiryYear || '27',
    cvv: f.cvv || '',
  };
}

/**
 * Extract every card on a single line. A line can hold multiple cards
 * (e.g. "CCNUM: 4639…CVV: 784EXP DATE: 05/28…CCNUM: 4639…CVV: 849…"), so each
 * PAN reads its expiry/CVV/name from the text after it, up to the next PAN.
 */
function extractCardsFromLine(raw: string): ExtractedCard[] {
  const candidates = findPanCandidates(raw);
  const cards: ExtractedCard[] = [];
  for (let k = 0; k < candidates.length; k++) {
    const { pan, start, end } = candidates[k];
    let fields: ExtractedFields;
    if (candidates.length === 1) {
      // Prefer the text after the PAN (dump lines put dates, phones
      // and order numbers before it, which pollute the CVV/expiry
      // picks), then fall back to the whole line with the PAN
      // spliced out for anything still missing.
      const after = raw.slice(end);
      fields = extractFields(after);
      if (!fields.expiryMonth || !fields.cvv || !fields.cardholderName) {
        const whole = extractFields(raw.slice(0, start) + ' ' + raw.slice(end));
        fields = {
          expiryMonth: fields.expiryMonth || whole.expiryMonth,
          expiryYear: fields.expiryYear || whole.expiryYear,
          cvv: fields.cvv || whole.cvv,
          cardholderName: fields.cardholderName || whole.cardholderName,
        };
      }
    } else {
      const after = raw.slice(end, k + 1 < candidates.length ? candidates[k + 1].start : raw.length);
      fields = extractFields(after);
      if (!fields.expiryMonth && !fields.cvv) {
        // Nothing after the PAN — try the text between the previous PAN and this one
        const before = raw.slice(k > 0 ? candidates[k - 1].end : 0, start);
        const fb = extractFields(before);
        fields = {
          expiryMonth: fields.expiryMonth || fb.expiryMonth,
          expiryYear: fields.expiryYear || fb.expiryYear,
          cvv: fields.cvv || fb.cvv,
          cardholderName: fields.cardholderName || fb.cardholderName,
        };
      }
    }
    cards.push(finalizeCard(pan, fields));
  }
  return cards;
}

/**
 * Robust extractor that automatically parses payment card credentials
 * from arbitrary line formats (pipe, comma, space, colon, slash, tab,
 * labeled dumps, digit runs glued to order IDs, multiple cards per line, etc.).
 * Automatically assigns a random First + Last name if name is omitted.
 */
export function extractCardFromLine(line: string | null | undefined): ExtractedCard | null {
  if (!line || typeof line !== 'string') return null;
  const raw = line.trim();
  if (!raw || raw.startsWith('#')) return null;
  const cards = extractCardsFromLine(raw);
  return cards.length > 0 ? cards[0] : null;
}

/** Extract multiple cards from multiline text (deduped by number|mm|yy|cvv) */
export function extractCardsFromText(text: string | null | undefined): ExtractedCard[] {
  if (!text || typeof text !== 'string') return [];
  const cards: ExtractedCard[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const raw = line.trim();
    if (!raw || raw.startsWith('#')) continue;
    for (const card of extractCardsFromLine(raw)) {
      const key = `${card.card_number}|${card.expiry_month}|${card.expiry_year}|${card.cvv}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cards.push(card);
    }
  }
  return cards;
}

/** Extract plate numbers from multiline or delimited text */
export function extractPlatesFromText(text: string | null | undefined): string[] {
  if (!text || typeof text !== 'string') return [];
  const matches = text.toUpperCase().match(/\b([1-9][A-Z]{3}\d{3}|[A-Z]{1,3}\d{1,4}|\d{1,4}[A-Z]{1,3}|[1-9][A-Z]{2}\d{3}|[A-Z0-9]{2,9})\b/g) || [];
  const filtered = matches.filter(p => {
    if (!/\d/.test(p) || !/[A-Z]/.test(p)) return false;
    if (/^(WA|EXP|DATE|STATUS|PLATE|PLATES|FOUND|NOTFOUND|ERROR|TRUE|FALSE)$/i.test(p)) return false;
    return p.length >= 2 && p.length <= 9;
  });
  return [...new Set(filtered)];
}


export function isRetestMode(): boolean {
  try {
    if (!fs.existsSync(retestModeFile)) return false;
    const j = JSON.parse(fs.readFileSync(retestModeFile, 'utf-8'));
    return j.enabled === true || j.active === true;
  } catch {
    return false;
  }
}

export function clearRetestMode(): void {
  try {
    if (fs.existsSync(retestModeFile)) fs.unlinkSync(retestModeFile);
  } catch {}
}

/**
 * Fast mode for Numbers Check / single-plate runs.
 * Set CHECKOUT_FAST=1 or CHECK_FAST=1 (or data/wa_check_fast.json {"fast":true}).
 * Cuts fixed sleeps and skips non-essential screenshots.
 */
export function isFastMode(): boolean {
  const env = (process.env.CHECKOUT_FAST || process.env.CHECK_FAST || '').toLowerCase();
  if (env === '1' || env === 'true' || env === 'yes' || env === 'on') return true;
  if (env === '0' || env === 'false' || env === 'no' || env === 'off') return false;
  try {
    const p = path.join(dataDir, 'wa_check_fast.json');
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf-8'));
      return j.fast === true || j.enabled === true;
    }
  } catch {}
  return false;
}

/** Scale a delay: full ms in normal mode, ~factor in fast mode (min floor). */
export function pace(ms: number, fastFactor = 0.25, floor = 80): number {
  if (!isFastMode()) return ms;
  return Math.max(floor, Math.round(ms * fastFactor));
}

export async function pause(page: PageLike | null, ms: number): Promise<void> {
  const t = pace(ms);
  if (t <= 0) return;
  if (page && typeof page.waitForTimeout === 'function') {
    await page.waitForTimeout(t);
  } else {
    await new Promise((r) => setTimeout(r, t));
  }
}

/** Read the user's preferred term (3, 6, or 12). Default 12. */
export function getSelectedTerm(): number {
  try {
    if (fs.existsSync(termConfigFile)) {
      const { term } = JSON.parse(fs.readFileSync(termConfigFile, 'utf-8'));
      if ([1, 3, 6, 12].includes(term)) return term;
    }
  } catch {}
  return 12;
}

type LogLevel = 'info' | 'success' | 'warning' | 'error' | 'debug' | 'section';

interface LogOptions {
  indent?: number;
  timestamp?: boolean;
}

/** Atomic compact JSON write (no pretty-print — keeps multi-MB result files small). */
export function writeJsonFile(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, filePath);
}

/**
 * Append a live card to the shared live card vault (data/live_card_vault.json).
 * Deduped on `card_number`. Returns true when a new entry was added, false when the
 * card was already present or the PAN is too short to be usable (<13 digits).
 */
export function appendLiveCardToVault(entry: {
  card_number: string;
  expiry_month?: string;
  expiry_year?: string;
  cvv?: string;
  cardholder_name?: string;
  source_plate?: string;
  details?: string;
}): boolean {
  const num = String(entry.card_number || '').replace(/\D/g, '');
  if (num.length < 13) return false;
  let vault: any[] = [];
  try {
    if (fs.existsSync(liveCardVaultFile)) {
      const parsed = JSON.parse(fs.readFileSync(liveCardVaultFile, 'utf8'));
      if (Array.isArray(parsed)) vault = parsed;
    }
  } catch {}
  if (vault.some((c: any) => c.card_number === num)) return false;
  vault.push({
    card_number: num,
    card_last4: num.slice(-4),
    expiry_month: String(entry.expiry_month ?? ''),
    expiry_year: String(entry.expiry_year ?? ''),
    cvv: entry.cvv || '',
    cardholder_name: capCardholderName(entry.cardholder_name || 'Cardholder'),
    source_plate: entry.source_plate || 'UNKNOWN',
    verified_at: new Date().toISOString(),
    details: entry.details || '',
  });
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(liveCardVaultFile, JSON.stringify(vault, null, 2));
  } catch {
    return false;
  }
  return true;
}

/**
 * Append a dead card to the shared PPSR dead list (ppsr/input_cards.txt) as a
 * `pan|mm|yy|cvv` pipe line. Deduped on the full trimmed line. Returns true when a
 * new line was appended, false when the card was already present.
 */
export function appendDeadCardToPpsrList(card: {
  card_number: string;
  expiry_month: string;
  expiry_year: string;
  cvv?: string;
}): boolean {
  const num = String(card.card_number || '').replace(/\s/g, '');
  if (!num) return false;
  const line = `${num}|${card.expiry_month}|${card.expiry_year}|${card.cvv || ''}`;
  let existing: string[] = [];
  try {
    if (fs.existsSync(ppsrDeadListFile)) {
      existing = fs.readFileSync(ppsrDeadListFile, 'utf8').split('\n').filter(Boolean);
    }
  } catch {}
  if (existing.some((l) => l.trim() === line)) return false;
  try {
    const dir = path.dirname(ppsrDeadListFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(ppsrDeadListFile, line + '\n');
  } catch {
    return false;
  }
  return true;
}


const LOG_ROTATE_BYTES = 2_500_000;
const LOG_KEEP_BYTES = 1_000_000;

function rotateLogIfHuge(filePath: string): void {
  try {
    const st = fs.statSync(filePath);
    if (st.size <= LOG_ROTATE_BYTES) return;
    const keep = Math.min(LOG_KEEP_BYTES, st.size);
    const buf = Buffer.alloc(keep);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, keep, st.size - keep);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    const cut = text.indexOf('\n');
    fs.writeFileSync(filePath, cut >= 0 ? text.slice(cut + 1) : text);
  } catch {
    // rotation is best-effort
  }
}

export function logger(msg: string, level: LogLevel = 'info', options: LogOptions = {}) {
  const { indent = 0, timestamp = true } = options;
  const timeStr = timestamp ? new Date().toISOString().split('T')[1].split('.')[0] : '';
  const indentStr = '  '.repeat(indent);
  
  // Add level-specific symbols
  let symbol = '';
  let colorCode = '';
  const resetCode = '\x1b[0m';
  
  switch (level) {
    case 'success':
      symbol = '✓';
      colorCode = '\x1b[32m'; // Green
      break;
    case 'error':
      symbol = '✗';
      colorCode = '\x1b[31m'; // Red
      break;
    case 'warning':
      symbol = '⚠';
      colorCode = '\x1b[33m'; // Yellow
      break;
    case 'debug':
      symbol = '🔍';
      colorCode = '\x1b[36m'; // Cyan
      break;
    case 'section':
      symbol = '═';
      colorCode = '\x1b[35m'; // Magenta
      break;
    default:
      symbol = '→';
      colorCode = '\x1b[0m'; // Default
  }
  
  const formatted = timestamp 
    ? `[${timeStr}] ${indentStr}${symbol} ${msg}`
    : `${indentStr}${symbol} ${msg}`;
  
  console.log(level === 'info' ? formatted : `${colorCode}${formatted}${resetCode}`);
  fs.appendFileSync(logFile, formatted + '\n'); // Full unredacted output
  rotateLogIfHuge(logFile);
}

/** Wait for navigation to settle without using unreliable 'networkidle' */
export async function waitForPageReady(page: PageLike, timeout = 10000) {
  try {
    const t = isFastMode() ? Math.min(timeout, 8000) : timeout;
    await page.waitForLoadState('load', { timeout: t });
    await page.waitForTimeout(pace(800, 0.25, 80)); // Give JS time to render
  } catch {}
}

/** Safely grab the current page HTML. Returns '' when the page is mid-nothing or
 * the navigation is still in flight (Playwright throws when you call `.content()`
 * while the page is actively changing). */
export async function getPageText(page: PageLike): Promise<string> {
  try {
    // 'load' means DOM + resources loaded; if we're already past that, content() is safe.
    // If navigation is still in flight, this will throw — we catch and return empty.
    await page.waitForLoadState('load', { timeout: 100 }).catch(() => {});
    return await page.content().catch(() => '');
  } catch {
    return '';
  }
}

/**
 * Outcome of a WA account-lookup plate search.
 *  - 'results'    : the lookup rendered vehicle/account details (Proceed is available)
 *  - 'no_payment' : explicit "no payments currently required for vehicle X" feedback
 *  - 'form'       : still/again the bare search form (the submit did not take effect)
 */
export type SearchOutcome = 'results' | 'no_payment' | 'form';

/**
 * Classify the account-lookup body text after a plate search submit.
 *
 * The bare form's "Press Search to submit your request" hint is DEFAULT text on the
 * empty form, so it must never be read as "no payment due" — it is present exactly
 * when the search silently failed (page re-rendered as the bare form).
 */
export function classifySearchPage(bodyText: string, plate: string): SearchOutcome {
  const text = String(bodyText || '').toLowerCase();
  const plateLower = String(plate || '').toLowerCase();

  if (text.includes('no payments currently required') || text.includes('no payment required for vehicle')) {
    return 'no_payment';
  }
  if (text.includes('payment due before') || text.includes('account type') || text.includes('amount due')) {
    return 'results';
  }
  // Plate echoed somewhere other than the (still present) search form = results rendered.
  if (plateLower && text.includes(plateLower) && !text.includes('press search to submit')) {
    return 'results';
  }
  return 'form';
}

/**
 * Wait for the plate search to actually produce a result.
 *
 * Returns as soon as the page leaves the bare-search-form state, or 'form' if the
 * submit never took effect within `timeout` ms (caller should retry the search).
 */
export async function waitForSearchOutcome(
  page: PageLike,
  plate: string,
  timeout = 12000
): Promise<SearchOutcome> {
  const maxWait = isFastMode() ? Math.min(timeout, 10000) : timeout;
  const startTime = Date.now();
  let outcome: SearchOutcome = 'form';

  while (Date.now() - startTime < maxWait) {
    let bodyText = '';
    try {
      bodyText = (await page.innerText('body')) || '';
    } catch {}
    outcome = classifySearchPage(bodyText, plate);
    if (outcome !== 'form') return outcome;
    await page.waitForTimeout(pace(400, 0.2, 100));
  }

  return outcome;
}

/** Check if page is still usable */
export async function isPageUsable(page: PageLike): Promise<boolean> {
  try {
    await page.evaluate(() => document.readyState);
    return true;
  } catch {
    return false;
  }
}

/** Simple timer for performance tracking */
export class StepTimer {
  private startTime: number;
  private stepName: string;

  constructor(stepName: string) {
    this.stepName = stepName;
    this.startTime = Date.now();
  }

  end(): string {
    const elapsed = Date.now() - this.startTime;
    const seconds = (elapsed / 1000).toFixed(2);
    return `${seconds}s`;
  }

  getElapsed(): number {
    return Date.now() - this.startTime;
  }
}

/** Click the first visible element matching any of the selectors */
export async function clickFirst(page: PageLike, selectors: string[], label: string, timeout = 15000): Promise<boolean> {
  const startTime = Date.now();
  const maxWait = isFastMode() ? Math.min(timeout, 8000) : timeout;
  const poll = pace(1000, 0.25, 120);
  const visTimeout = isFastMode() ? 250 : 500;

  while (Date.now() - startTime < maxWait) {
    for (const sel of selectors) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: visTimeout })) {
          try { await el.click(); }
          catch { await el.click({ force: true }); }
          return true;
        }
      } catch {}
    }
    await page.waitForTimeout(poll);
  }

  // Fallback: try case-insensitive text match
  try {
    const words = label.toLowerCase().split(' ');
    const textLocator = page.locator(`text=/${words.join('.*')}/i`).first();
    if (await textLocator.isVisible({ timeout: isFastMode() ? 1200 : 3000 })) {
      try { await textLocator.click(); }
      catch { await textLocator.click({ force: true }); }
      return true;
    }
  } catch {}

  return false;
}

export function getExpiryMonthYear(card: any): { mm: string; yy: string } {
  let mm = '';
  let yy = '';

  if (card.mm) mm = card.mm;
  else if (card.expiry_month) mm = card.expiry_month;
  else if (card.expiryMonth) mm = card.expiryMonth;
  else if (card.expiry) {
    const parts = String(card.expiry).split(/[^0-9]/).filter(Boolean);
    if (parts.length >= 2) {
      mm = parts[0];
      yy = parts[1].slice(-2);
    }
  }

  if (card.yy) yy = card.yy;
  else if (card.expiry_year) yy = card.expiry_year;
  else if (card.expiryYear) yy = card.expiryYear;
  else if (card.expiry && !yy) {
    const parts = String(card.expiry).split(/[^0-9]/).filter(Boolean);
    if (parts.length >= 2) yy = parts[1].slice(-2);
  }

  // Sanitize: if mm contains extra digits (e.g. "443421 08" from bad data),
  // extract the last 1-2 digit group that looks like a valid month (1-12)
  if (mm) {
    const mmStr = String(mm).trim();
    // If mm has more than 2 chars, try to extract a valid month from it
    if (mmStr.length > 2) {
      // Split on non-digit characters and find the last group that's 1-2 digits and 1-12
      const groups = mmStr.split(/[^0-9]/).filter(Boolean);
      const validMonth = groups.find(g => g.length >= 1 && g.length <= 2 && parseInt(g, 10) >= 1 && parseInt(g, 10) <= 12);
      mm = validMonth || groups[groups.length - 1]?.slice(-2) || '';
    }
    // Also handle case where mm is a long number with no separators
    if (mm.length > 2 && !mm.includes(' ')) {
      mm = mm.slice(-2);
    }
  }

  // Sanitize yy: extract last 2 digits if longer
  if (yy) {
    yy = String(yy).trim();
    if (yy.length > 4) {
      // If yy has extra digits, take last 2
      const groups = yy.split(/[^0-9]/).filter(Boolean);
      yy = groups[groups.length - 1]?.slice(-2) || yy.slice(-2);
    }
  }

  mm = mm ? mm.padStart(2, '0') : '';
  yy = yy ? yy.slice(-2) : '';
  
  // Final validation: mm must be 01-12
  if (mm && (parseInt(mm, 10) < 1 || parseInt(mm, 10) > 12)) {
    mm = '';
  }
  
  return { mm, yy };
}

/**
 * Reveal the BPOINT card section on two-step payment pages.
 *
 * Some BPOINT portals render the card fields (CardNumber/CVN) with `display:none` until
 * the user completes a pre-step: validating the Customer Reference (clicking "NEXT") and/or
 * selecting "Card" as the payment method, and/or ticking an hCaptcha checkbox. This helper
 * performs those reveal actions once, best-effort, so the subsequent field-detection loop in
 * `fillCardDetails` can find visible inputs. Every sub-step is guarded with short timeouts so
 * simple single-step forms (e.g. the WA DoT BPOINT iframe) are unaffected.
 */
async function revealBpointCardForm(page: PageLike): Promise<void> {
  const revealTimeout = isFastMode() ? 1200 : 3000;

  // Helper: iterate over the main page + every child frame (BPOINT form is often in an iframe).
  const contexts: any[] = [page];
  if (typeof page.frames === 'function') {
    for (const f of page.frames()) {
      if (typeof page.mainFrame === 'function' && f === page.mainFrame()) continue;
      contexts.push(f);
    }
  }

  // 1. Click "NEXT" / "Validate CRN" / "Continue" — advances past the reference-validation step
  //    and reveals the card section on two-step BPOINT pages.
  const nextSelectors = [
    '#btnValidateCrn',
    'button:has-text("NEXT")', 'button:has-text("Next")',
    'input[type="submit"][value*="NEXT" i]', 'input[type="submit"][value*="Next" i]',
    'button:has-text("Continue")', 'input[value*="Continue" i]',
  ];
  for (const ctx of contexts) {
    for (const sel of nextSelectors) {
      try {
        const el = ctx.locator(sel).first();
        if (await el.isVisible({ timeout: 400 }).catch(() => false)) {
          const disabled = await el.isDisabled().catch(() => false);
          if (!disabled) {
            await el.click({ timeout: revealTimeout }).catch(() => {});
            logger('Clicked NEXT/Validate to reveal BPOINT card section', 'debug', { indent: 2 });
            // Give the card section time to render before continuing.
            if (typeof page.waitForTimeout === 'function') {
              await page.waitForTimeout(pace(1500, 0.4, 300));
            }
          }
          break;
        }
      } catch {}
    }
  }

  // 2. Select "Card" payment method radio — some BPOINT pages hide the card form until a
  //    payment-method radio (value/label containing "card") is chosen.
  try {
    const radios =
      typeof page.locator === 'function'
        ? await page.locator('input[type="radio"][name="paymentMethod"], input[type="radio"][name*="payment" i]').all().catch(() => [])
        : [];
    for (const radio of radios) {
      try {
        const val = (await radio.getAttribute('value').catch(() => '') || '').toLowerCase();
        const labelText = (await radio.locator('xpath=ancestor::label').first().innerText().catch(() => '') || '').toLowerCase();
        if (val.includes('card') || labelText.includes('card')) {
          if (await radio.isVisible({ timeout: 400 }).catch(() => false)) {
            await radio.click({ timeout: revealTimeout }).catch(() => {});
            logger('Selected Card payment method radio to reveal form', 'debug', { indent: 2 });
            if (typeof page.waitForTimeout === 'function') {
              await page.waitForTimeout(pace(1200, 0.4, 250));
            }
            break;
          }
        }
      } catch {}
    }
  } catch {}

  // 3. Tick hCaptcha checkbox if present — the BPOINT card form may be gated behind a
  //    "I am human" checkbox inside an hCaptcha iframe. Clicking it is best-effort; solving
  //    a visual challenge automatically isn't guaranteed, but many flows proceed once ticked.
  try {
    const frames = typeof page.frames === 'function' ? page.frames() : [];
    for (const fr of frames) {
      const frUrl = typeof fr.url === 'function' ? fr.url() : '';
      if (!frUrl.includes('hcaptcha')) continue;
      try {
        const cb = fr.locator('#checkbox, [role="checkbox"], .check').first();
        if (await cb.isVisible({ timeout: 800 }).catch(() => false)) {
          await cb.click({ timeout: revealTimeout }).catch(() => {});
          logger('Clicked hCaptcha checkbox to reveal BPOINT card form', 'debug', { indent: 2 });
          if (typeof page.waitForTimeout === 'function') {
            await page.waitForTimeout(pace(2000, 0.4, 400));
          }
          break;
        }
      } catch {}
    }
  } catch {}
}

export async function fillCardDetails(page: PageLike, card: any): Promise<{
  formFound: boolean;
  criticalFieldsFilled: boolean;
  filledFields?: { name: boolean; card: boolean; expiry: boolean; cvv: boolean };
}> {
  const { card_number, cvv } = card;
  const { mm, yy } = getExpiryMonthYear(card);
  let cardholderName =
    card.cardholder_name ||
    card.holderName ||
    card.cardholderName ||
    card.name_on_card ||
    card.nameOnCard ||
    card.card_name ||
    card.name ||
    card.fullName ||
    card.full_name ||
    '';
  if (!cardholderName || cardholderName === 'Valued Customer' || cardholderName === 'Unknown') {
    cardholderName = generateRandomName();
  }

  const tryFillInContext = async (
    ctx: any,
    contextName: string,
    selectors: string[],
    value: string,
    label: string,
    opts: { optional?: boolean; timeout?: number } = {}
  ): Promise<boolean> => {
    if (!value && value !== '0') return false;
    const timeout = opts.timeout ?? (isFastMode() ? 250 : 500);
    for (const sel of selectors) {
      try {
        const el = ctx.locator(sel).first();
        if (await el.isVisible({ timeout }).catch(() => false)) {
          const tag = (await el.evaluate((e: any) => e.tagName.toLowerCase()).catch(() => 'input')) || 'input';
          if (tag === 'select') {
            const possibleVals = [value];
            if (value.length === 2 && /^\d{2}$/.test(value)) {
              possibleVals.push(`20${value}`);
            } else if (value.length === 4 && /^20\d{2}$/.test(value)) {
              possibleVals.push(value.slice(2));
            }
            // Add unpadded/padded variations for months
            if (/^\d{1,2}$/.test(value)) {
              const num = parseInt(value, 10);
              possibleVals.push(String(num));
              possibleVals.push(String(num).padStart(2, '0'));
            }

            let selected = false;
            for (const v of possibleVals) {
              try {
                await el.selectOption({ value: v });
                selected = true;
                break;
              } catch {
                try {
                  await el.selectOption({ label: v });
                  selected = true;
                  break;
                } catch {}
              }
            }
            if (!selected) {
              await el.selectOption({ value }).catch(() =>
                el.selectOption({ label: value.padStart(2, '0') })
              );
            }
          } else {
            try {
              await el.fill(value);
            } catch {
              if (typeof el.click === 'function') await el.click({ force: true }).catch(() => {});
              await el.fill(value);
            }
            if (typeof ctx.waitForTimeout === 'function') await ctx.waitForTimeout(100);
          }
          logger(`Filled ${label}: ${value} (selector: ${sel})`, 'debug', { indent: 3 });
          return true;
        }
      } catch (e: any) {
        logger(`Failed to fill ${label} with selector ${sel}: ${e.message}`, 'debug', { indent: 3 });
      }
    }
    if (opts.optional) {
      logger(`Optional field not present on form: ${label}`, 'debug', { indent: 3 });
    } else {
      logger(`Could not fill ${label} with any selector`, 'warning', { indent: 3 });
    }
    return false;
  };

  const tryClickInContext = async (ctx: any, contextName: string, selectors: string[], label: string): Promise<boolean> => {
    const timeout = isFastMode() ? 250 : 500;
    for (const sel of selectors) {
      try {
        const el = ctx.locator(sel).first();
        if (await el.isVisible({ timeout }).catch(() => false)) {
          if (typeof el.click === 'function') {
            try {
              await el.click();
            } catch {
              await el.click({ force: true });
            }
          }
          logger(`Selected ${label} (selector: ${sel})`, 'debug', { indent: 3 });
          return true;
        }
      } catch {}
    }
    return false;
  };

  const tryCheckInContext = async (ctx: any, contextName: string, selectors: string[], label: string): Promise<boolean> => {
    const timeout = isFastMode() ? 250 : 500;
    for (const sel of selectors) {
      try {
        const el = ctx.locator(sel).first();
        if (await el.isVisible({ timeout }).catch(() => false)) {
          let isChecked = false;
          if (typeof el.isChecked === 'function') {
            isChecked = await el.isChecked().catch(() => false);
          }
          if (!isChecked) {
            if (typeof el.check === 'function') {
              try {
                await el.check();
              } catch {
                if (typeof el.click === 'function') await el.click({ force: true });
              }
            } else if (typeof el.click === 'function') {
              await el.click({ force: true });
            }
            logger(`Checked ${label} (selector: ${sel})`, 'debug', { indent: 3 });
            return true;
          }
        }
      } catch {}
    }
    return false;
  };

  // The payment form is inside a BPOINT iframe (www.bpoint.com.au).
  // Broad selectors to find the card number field in any context.
  const cardFieldSelectors = [
    'input[name*="CardNumber" i]', 'input[name*="cardNumber" i]', '#CardNumber', '#cardNumber',
    'input[name*="card" i]', '[name="cardnumber"]', 'input[autocomplete="cc-number"]',
    'input[data-field-name*="card" i]', 'input[placeholder*="card" i]',
    'input[type="tel"]', 'input[type="text"]',  // BPOINT often uses generic input types
  ];

  // Wait for card number field (main page or iframe). Fast mode: ~20 attempts, normal: ~35
  // WA DoT BPOINT iframe can take 10-15s to render after the Wicket payment redirect.
  let formContext: any = null;
  let contextName = 'main';
  const formAttempts = isFastMode() ? 20 : 35;

  logger('Waiting for payment form to appear...', 'debug', { indent: 2 });

  // BPOINT two-step flow: some portals hide the card section behind a "NEXT"/"Validate CRN"
  // step and/or a "Card" payment-method radio, and may gate the form with an hCaptcha checkbox.
  // Reveal the card form once before scanning, so the detection loop can find visible fields.
  // Each sub-step is best-effort with a short timeout — a simple single-step form (WA DoT iframe)
  // skips all of these silently.
  await revealBpointCardForm(page);

  for (let attempt = 0; attempt < formAttempts; attempt++) {
    // Check main page first
    for (const sel of cardFieldSelectors.slice(0, -2)) { // skip generic selectors for main page
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 500 })) {
          formContext = page;
          contextName = 'main';
          break;
        }
      } catch {}
    }
    if (formContext) break;

    // Check all iframes (especially BPOINT)
    const frames = typeof page.frames === 'function' ? page.frames() : [];
    for (const frame of frames) {
      if (typeof page.mainFrame === 'function' && frame === page.mainFrame()) continue;
      const frameUrl = typeof frame.url === 'function' ? frame.url() : '';
      // WA DoT uses a CBA BPOINT iframe — URL may contain bpoint, webapi, or CBA paths
      const isBpoint = frameUrl.includes('bpoint') || frameUrl.includes('/webapi/') || frameUrl.includes('cba.com.au');

      // For BPOINT iframe, try all selectors including generic ones
      const selsToTry = isBpoint ? cardFieldSelectors : cardFieldSelectors.slice(0, -2);
      for (const sel of selsToTry) {
        try {
          const el = frame.locator(sel).first();
          if (await el.isVisible({ timeout: 500 })) {
            formContext = frame;
            contextName = `iframe(${isBpoint ? 'bpoint' : 'other'})`;
            break;
          }
        } catch {}
      }
      if (formContext) break;

      // For BPOINT: also try waiting for any visible input inside the iframe
      // Lower threshold from 5→3 attempts so we don't waste time on fast-mode timeouts
      if (isBpoint && attempt > 3) {
        try {
          const anyInput = frame.locator('input[type="text"], input[type="tel"]').first();
          if (await anyInput.isVisible({ timeout: 600 })) {
            formContext = frame;
            contextName = 'iframe(bpoint-generic)';
            break;
          }
        } catch {}
      }
    }
    if (formContext) break;

    // Mid-scan reveal retry: after ~40% of attempts, retry the reveal sequence
    // in case the iframe loaded late and needs a "NEXT" or "Card" radio click
    if (attempt === Math.floor(formAttempts * 0.4)) {
      await revealBpointCardForm(page);
    }

    if (typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(pace(2000, 0.4, 250));
    }
  }

  if (!formContext) {
    logger('Payment form not found, saving debug information', 'error', { indent: 2 });
    if (typeof page.content === 'function') {
      const html = await page.content().catch(() => '');
      if (html) fs.writeFileSync(path.join(screenshotsDir, `payment_form_missing.html`), html);
    }
    if (typeof page.screenshot === 'function') {
      await page.screenshot({ path: path.join(screenshotsDir, `payment_form_missing.png`) }).catch(() => {});
    }
    return { formFound: false, criticalFieldsFilled: false };
  }

  logger(`Payment form found in ${contextName}`, 'success', { indent: 2 });
  try {
    if (typeof formContext.content === 'function') {
      const iframeHtml = await formContext.content().catch(() => '');
      if (iframeHtml) fs.writeFileSync(path.join(screenshotsDir, `iframe_form_${Date.now()}.html`), iframeHtml);
    }
  } catch (err) {
    logger(`Failed to dump iframe HTML: ${err}`, 'warning', { indent: 2 });
  }

  const fieldCount = typeof formContext.locator === 'function' && typeof formContext.locator('input').count === 'function'
    ? await formContext.locator('input').count().catch(() => 0)
    : 0;
  logger(`Found ${fieldCount} form fields`, 'debug', { indent: 2 });

  // 1. Select Card Type (Visa / MasterCard radio button or dropdown)
  const panClean = String(card_number || '').replace(/\D/g, '');
  const brand = panClean.startsWith('4') ? 'visa' : (panClean.startsWith('5') || panClean.startsWith('2') ? 'mastercard' : 'visa');
  const brandLabel = brand === 'visa' ? 'Visa' : 'MasterCard';

  await tryClickInContext(formContext, contextName, [
    `#paymentSection input[type="radio"][value*="${brand}" i]`,
    `#paymentSection input[type="radio"][id*="${brand}" i]`,
    `#paymentSection label:has-text("${brandLabel}") input[type="radio"]`,
    `#paymentSection label:has-text("${brandLabel}")`,
    `input[type="radio"][value*="${brand}" i]`,
    `input[type="radio"][id*="${brand}" i]`,
    `label:has-text("${brandLabel}") input[type="radio"]`,
    `label:has-text("${brandLabel}")`,
    `input[type="radio"][value*="${brandLabel}" i]`,
    `#paymentSection input[type="radio"]:nth-child(${brand === 'visa' ? 1 : 2})`,
  ], `${brandLabel} Radio`);

  await tryFillInContext(formContext, contextName, [
    'select[name*="cardType" i]', 'select[name*="CardType" i]', '#CardType', '#cardType',
    'select[id*="card" i]', 'select[name*="payment" i]',
  ], brand, 'Card Type Dropdown', { optional: true });

  // 2. Fill Cardholder Name
  let filledName = await tryFillInContext(formContext, contextName,
    ['#cardholdername',
     '#cardHolderName',
     '#CardHolderName',
     '#CardholderName',
     '#nameOnCard',
     '#NameOnCard',
     'input[name*="cardholder" i]', 'input[name*="CardholderName" i]',
     'input[name*="card_holder" i]', 'input[name*="holder" i]',
     'input[name*="nameOnCard" i]', 'input[name*="name_on_card" i]',
     'input[autocomplete="cc-name"]',
     'input[placeholder*="name on card" i]',
     'input[placeholder*="cardholder" i]',
     'input[placeholder*="name" i]'],
    cardholderName, 'Name'
  );

  // 3. Fill Card Number
  let filledCard = await tryFillInContext(formContext, contextName,
    ['#cardnumber',
     '#cardNumber',
     '#CardNumber',
     'input[name*="CardNumber" i]', 'input[name*="cardNumber" i]',
     'input[name*="card_number" i]', 'input[name*="pan" i]',
     '[name="cardnumber"]', 'input[autocomplete="cc-number"]',
     'input[placeholder*="card number" i]',
     'input[placeholder*="card" i]'],
    card_number, 'Card Number'
  );

  // BPOINT positional fallback for Name & Card Number if named selectors missed
  if (contextName.includes('bpoint') && (!filledName || !filledCard)) {
    logger('Using positional fallback for BPOINT fields', 'debug', { indent: 2 });
    try {
      const textInputs = typeof formContext.locator === 'function' && typeof formContext.locator('input').all === 'function'
        ? await formContext.locator('input[type="text"], input[type="tel"]').all().catch(() => [])
        : [];
      if (textInputs.length >= 2) {
        if (!filledName) {
          try { await textInputs[0].fill(cardholderName); } catch { if (typeof textInputs[0].click === 'function') await textInputs[0].click({ force: true }).catch(() => {}); await textInputs[0].fill(cardholderName); }
          if (typeof formContext.waitForTimeout === 'function') await formContext.waitForTimeout(100);
          filledName = true;
          logger('Filled Name (positional)', 'debug', { indent: 3 });
        }
        if (!filledCard) {
          try { await textInputs[1].fill(card_number); } catch { if (typeof textInputs[1].click === 'function') await textInputs[1].click({ force: true }).catch(() => {}); await textInputs[1].fill(card_number); }
          if (typeof formContext.waitForTimeout === 'function') await formContext.waitForTimeout(100);
          filledCard = true;
          logger('Filled Card Number (positional)', 'debug', { indent: 3 });
        }
      }
    } catch (e: any) {
      logger(`Positional fill failed: ${e.message}`, 'warning', { indent: 2 });
    }
  }

  // 4. Fill Expiry Date (Handle both unified MM/YY field and separate Month/Year)
  let filledCombinedExpiry = false;
  if (mm && yy) {
    filledCombinedExpiry = await tryFillInContext(formContext, contextName, [
      'input[autocomplete="cc-exp"]',
      '#expiry',
      '#cardExpiry',
      'input[name="expiry"]',
      'input[name="cardExpiry"]',
      'input[placeholder*="MM/YY" i]',
      'input[placeholder*="MM / YY" i]',
      'input[placeholder*="MM/YYYY" i]',
    ], `${mm}/${yy}`, 'Combined Expiry (MM/YY)', { optional: true });
  }

  let filledMonth = false;
  let filledYear = false;
  if (!filledCombinedExpiry) {
    filledMonth = await tryFillInContext(formContext, contextName,
      ['#expirydatemonth',
       '#expiryDateMonth',
       '#ExpiryMonth',
       'select[name*="expiryMonth" i]', 'select[name*="ExpiryMonth" i]',
       'input[name*="expiryMonth" i]', 'input[name*="expMonth" i]',
       'select[name*="month" i]', 'input[name*="month" i]',
       'input[autocomplete="cc-exp-month"]',
       'input[placeholder*="MM" i]'],
      mm, 'Expiry Month'
    );
    filledYear = await tryFillInContext(formContext, contextName,
      ['#expirydateyear',
       '#expiryDateYear',
       '#ExpiryYear',
       'select[name*="expiryYear" i]', 'select[name*="ExpiryYear" i]',
       'input[name*="expiryYear" i]', 'input[name*="expYear" i]',
       'select[name*="year" i]', 'input[name*="year" i]',
       'input[autocomplete="cc-exp-year"]',
       'input[placeholder*="YY" i]', 'input[placeholder*="YYYY" i]'],
      yy, 'Expiry Year'
    );
  }

  // 5. Fill CVV / CVN / Security Code
  let filledCvv = await tryFillInContext(formContext, contextName,
    ['#cvc',
     '#cvv',
     '#cvn',
     '#CVN',
     '#Cvn',
     '#CVC',
     '#CVV',
     'input[name*="cvn" i]', 'input[name*="cvv" i]', 'input[name*="cvc" i]',
     'input[name*="csc" i]', 'input[name*="securityCode" i]', 'input[name*="security_code" i]',
     'input[autocomplete="cc-csc"]',
     'input[placeholder*="CVV" i]', 'input[placeholder*="CVN" i]', 'input[placeholder*="CVC" i]',
     'input[placeholder*="CSC" i]', 'input[placeholder*="security code" i]'],
    cvv, 'CVV'
  );

  // BPOINT CVN fallback: often the third text input or a specific password/tel field
  if (contextName.includes('bpoint') && !filledCvv) {
    logger('Using positional fallback for CVV', 'debug', { indent: 2 });
    try {
      const textInputs = typeof formContext.locator === 'function' && typeof formContext.locator('input').all === 'function'
        ? await formContext.locator('input[type="text"], input[type="tel"], input[type="password"]').all().catch(() => [])
        : [];
      if (textInputs.length >= 3) {
        try { await textInputs[textInputs.length - 1].fill(cvv); } catch { if (typeof textInputs[textInputs.length - 1].click === 'function') await textInputs[textInputs.length - 1].click({ force: true }).catch(() => {}); await textInputs[textInputs.length - 1].fill(cvv); }
        if (typeof formContext.waitForTimeout === 'function') await formContext.waitForTimeout(100);
        filledCvv = true;
        logger('Filled CVV (positional)', 'debug', { indent: 3 });
      }
    } catch (e: any) {
      logger(`CVV positional fill failed: ${e.message}`, 'warning', { indent: 2 });
    }
  }

  // 6. Fill Contact / Billing Fields if present on the page (optional: checks form context + outer page)
  const fillOptionalField = async (selectors: string[], value: string, label: string): Promise<boolean> => {
    let filled = await tryFillInContext(formContext, contextName, selectors, value, label, { optional: true });
    if (!filled && formContext !== page && typeof page?.locator === 'function') {
      filled = await tryFillInContext(page, 'main', selectors, value, label, { optional: true });
    }
    return filled;
  };

  const emailVal = card.email || 'accounts@paymentops.com.au';
  await fillOptionalField([
    '#EmailAddress', 'input[type="email"]', 'input[name*="email" i]', 'input[id*="email" i]', 'input[placeholder*="email" i]',
  ], emailVal, 'Email Address');

  const phoneVal = card.phone || card.mobile || '0412345678';
  await fillOptionalField([
    '#MobileNumber', '#PhoneNumber', 'input[type="tel"]', 'input[name*="phone" i]', 'input[name*="mobile" i]',
  ], phoneVal, 'Phone Number');

  const zipVal = card.zip || card.postcode || card.zip_code || '6000';
  await fillOptionalField([
    '#Postcode', '#ZipCode', 'input[name*="postcode" i]', 'input[name*="zip" i]', 'input[id*="postcode" i]', 'input[autocomplete="postal-code"]',
  ], zipVal, 'Postcode');

  if (card.address) {
    await fillOptionalField([
      'input[name*="address" i]', 'input[id*="address" i]', 'input[autocomplete="street-address"]',
    ], card.address, 'Address');
  }

  // 7. Check Terms & Conditions / Surcharge Acknowledgement Checkbox
  await tryCheckInContext(formContext, contextName, [
    'input[type="checkbox"][id*="terms" i]',
    'input[type="checkbox"][name*="terms" i]',
    'input[type="checkbox"][id*="agree" i]',
    'input[type="checkbox"][name*="agree" i]',
    'input[type="checkbox"][id*="acknowledge" i]',
    'input[type="checkbox"][name*="acknowledge" i]',
    'input[type="checkbox"][id*="surcharge" i]',
    'input[type="checkbox"][name*="surcharge" i]',
    'input[type="checkbox"][id*="accept" i]',
    'input[type="checkbox"][name*="accept" i]',
    'input[type="checkbox"]',
  ], 'Terms / Surcharge Checkbox');

  // 8. Catch-all sweep: inspect all visible inputs in form context to ensure none are left empty
  try {
    if (typeof formContext.locator === 'function' && typeof formContext.locator('input').all === 'function') {
      const allInputs = await formContext.locator('input, select, textarea').all().catch(() => []);
      for (const inputEl of allInputs) {
        try {
          const visible = typeof inputEl.isVisible === 'function' ? await inputEl.isVisible({ timeout: 200 }).catch(() => false) : false;
          if (!visible) continue;
          const val = typeof inputEl.inputValue === 'function' ? await inputEl.inputValue().catch(() => '') : '';
          if (val !== '') continue; // Already filled

          const type = typeof inputEl.getAttribute === 'function' ? (await inputEl.getAttribute('type').catch(() => '')) || '' : '';
          if (['hidden', 'submit', 'button', 'reset', 'checkbox', 'radio'].includes(type.toLowerCase())) continue;

          const id = typeof inputEl.getAttribute === 'function' ? (await inputEl.getAttribute('id').catch(() => '')) || '' : '';
          const name = typeof inputEl.getAttribute === 'function' ? (await inputEl.getAttribute('name').catch(() => '')) || '' : '';
          const placeholder = typeof inputEl.getAttribute === 'function' ? (await inputEl.getAttribute('placeholder').catch(() => '')) || '' : '';
          const descriptor = (id + ' ' + name + ' ' + placeholder).toLowerCase();

          // Fill empty field by classifying descriptor
          if (descriptor.includes('name') && !descriptor.includes('card')) {
            await inputEl.fill(cardholderName);
            logger(`Sweep filled empty field with Name: ${descriptor}`, 'debug', { indent: 3 });
          } else if (descriptor.includes('email')) {
            await inputEl.fill(emailVal);
            logger(`Sweep filled empty field with Email: ${descriptor}`, 'debug', { indent: 3 });
          } else if (descriptor.includes('phone') || descriptor.includes('mobile') || descriptor.includes('tel')) {
            await inputEl.fill(phoneVal);
            logger(`Sweep filled empty field with Phone: ${descriptor}`, 'debug', { indent: 3 });
          } else if (descriptor.includes('postcode') || descriptor.includes('zip')) {
            await inputEl.fill(zipVal);
            logger(`Sweep filled empty field with Postcode: ${descriptor}`, 'debug', { indent: 3 });
          } else if (descriptor.includes('amount')) {
            await inputEl.fill('1.00');
            logger(`Sweep filled empty field with Amount: ${descriptor}`, 'debug', { indent: 3 });
          }
        } catch {}
      }
    }
  } catch {}

  const expiryFilled = filledCombinedExpiry || (filledMonth && filledYear);
  const criticalFieldsFilled = filledCard && filledCvv && (expiryFilled || filledMonth || filledYear);

  return {
    formFound: true,
    criticalFieldsFilled,
    filledFields: {
      name: filledName,
      card: filledCard,
      expiry: expiryFilled,
      cvv: filledCvv,
    },
  };
}

export async function waitForCardSelection(plate: string): Promise<any> {
  fs.writeFileSync(pendingPaymentFile, JSON.stringify({ plate, timestamp: Date.now() }));
  if (fs.existsSync(selectedCardFile)) fs.unlinkSync(selectedCardFile);

  // Check if card queue exists and has cards
  let cardQueue: any[] = [];
  if (fs.existsSync(cardQueueFile)) {
    try {
      cardQueue = JSON.parse(fs.readFileSync(cardQueueFile, 'utf-8'));
    } catch {}
  }

  if (cardQueue.length > 0) {
    // Auto-select next card from queue
    const nextCard = cardQueue.shift();
    fs.writeFileSync(cardQueueFile, JSON.stringify(cardQueue));
    fs.writeFileSync(selectedCardFile, JSON.stringify(nextCard));
    try { fs.unlinkSync(pendingPaymentFile); } catch {}
    logger(`Auto-selected card from queue: ****${nextCard.card_number.slice(-4)}`, 'success', { indent: 2 });
    return nextCard;
  }

  // No cards in queue — manual intervention is disabled
  try { if (fs.existsSync(pendingPaymentFile)) fs.unlinkSync(pendingPaymentFile); } catch {}
  logger('No cards available in queue — manual intervention is disabled, stopping checkout', 'warning', { indent: 2 });
  throw new Error('NO_CARDS_IN_QUEUE');
}

// --- Shared frame-aware selector helpers (used by checkout_bikefacts.ts) -------
// These mirror the helper trio in bpoint_checkout.ts (tryFillField / tryFillSelect
// / tryClickButton) but are frame-aware: every attempt also probes the page's
// iframes, which ASP.NET payment forms (BikeFacts, BPoint) commonly use.
export type FrameAwareContext = PageLike | { frames(): PageLike[] };

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** Enumerate the given context plus any child frames (Page) — de-duplicated. */
function* contextsWithFrames(ctx: FrameAwareContext): Generator<PageLike> {
  yield ctx as PageLike;
  try {
    const frames = typeof (ctx as any).frames === 'function' ? (ctx as any).frames() : [];
    for (const fr of frames) if (fr && fr !== ctx) yield fr;
  } catch {}
}

/** Fill the first visible selector with `value`; probes iframes when the Page
 *  itself doesn't match. Returns true on success. */
export async function tryFillFieldInPageOrFrames(
  ctx: FrameAwareContext,
  selectors: string[],
  value: string,
  label: string,
  timeout = 4000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const target of contextsWithFrames(ctx)) {
      for (const sel of selectors) {
        try {
          const el = target.locator(sel).first();
          if (await el.isVisible({ timeout: 200 }).catch(() => false)) {
            await el.fill(value, { timeout: 1500 });
            return true;
          }
        } catch {}
      }
    }
    await sleep(300);
  }
  void label; // reserved for future debug logging parity with bpoint helpers
  return false;
}

/** Select an option on the first visible selector; falls back to suffix matching
 *  against the option list (value or label), then probes iframes. */
export async function trySelectOptionInPageOrFrames(
  ctx: FrameAwareContext,
  selectors: string[],
  value: string,
  label: string,
  timeout = 2000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const target of contextsWithFrames(ctx)) {
      for (const sel of selectors) {
        try {
          const el = target.locator(sel).first();
          if (await el.isVisible({ timeout: 200 }).catch(() => false)) {
            try {
              await el.selectOption(value, { timeout: 1200 });
              return true;
            } catch {
              const opts = await el.locator('option').all();
              for (const opt of opts) {
                const txt = (await opt.innerText()).trim();
                const v = (await opt.getAttribute('value') ?? '').trim();
                if (txt === value || v === value || txt.endsWith(value) || v.endsWith(value)) {
                  await el.selectOption({ value: v || undefined, label: txt || undefined });
                  return true;
                }
              }
            }
          }
        } catch {}
      }
    }
    await sleep(200);
  }
  void label;
  return false;
}

/** Check a checkbox on the first visible selector (skips already-checked);
 *  falls back to a plain click, then probes iframes. */
export async function tryCheckboxInPageOrFrames(
  ctx: FrameAwareContext,
  selectors: string[],
  label: string,
  timeout = 2000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const target of contextsWithFrames(ctx)) {
      for (const sel of selectors) {
        try {
          const el = target.locator(sel).first();
          if (await el.isVisible({ timeout: 200 }).catch(() => false)) {
            const already = await el.isChecked().catch(() => false);
            if (!already) await el.check({ timeout: 1200 }).catch(() => el.click({ timeout: 1200 }));
            return true;
          }
        } catch {}
      }
    }
    await sleep(200);
  }
  void label;
  return false;
}

/** Click the first visible, enabled selector. Tolerates a click that races a
 *  form-submit navigation (if the button vanishes mid-click, treat it as
 *  success — the submit went through). Probes iframes. */
export async function tryClickInPageOrFrames(
  ctx: FrameAwareContext,
  selectors: string[],
  label: string,
  timeout = 4000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const target of contextsWithFrames(ctx)) {
      for (const sel of selectors) {
        try {
          const el = target.locator(sel).first();
          if (await el.isVisible({ timeout: 200 }).catch(() => false)) {
            const disabled = await el.isDisabled({ timeout: 150 }).catch(() => false);
            if (!disabled) {
              try {
                await el.click({ timeout: 1500 });
                return true;
              } catch {
                // Click can race a form-submit navigation (TimeoutError while the
                // page unloads). If the button/page is gone, the click went through.
                const stillThere = await target.locator(sel).first().isVisible({ timeout: 200 }).catch(() => false);
                if (!stillThere) return true;
              }
              return true;
            }
          }
        } catch {}
      }
    }
    await sleep(300);
  }
  void label;
  return false;
}

