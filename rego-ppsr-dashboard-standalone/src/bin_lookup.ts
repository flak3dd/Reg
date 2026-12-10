/**
 * BIN Lookup & Card Intelligence Engine
 * Extracts BIN (first 6-8 digits), detects scheme/brand, type, issuer, and country.
 * Follows PCI DSS: Never stores full PAN in BIN records; isolates BIN prefix.
 */

export interface BinInfo {
  bin: string;
  brand: string;
  type: 'CREDIT' | 'DEBIT' | 'PREPAID' | 'UNKNOWN';
  issuer?: string;
  country?: string;
  countryCode?: string;
  level?: string;
  summary: string;
}

// In-memory cache for fast lookups
const binCache = new Map<string, BinInfo>();

// Known Australian and International BIN ranges database
const KNOWN_BINS: Array<{
  prefix: string | string[];
  brand: string;
  type: 'CREDIT' | 'DEBIT' | 'PREPAID';
  issuer: string;
  country: string;
  countryCode: string;
  level?: string;
}> = [
  // Commonwealth Bank of Australia (CBA)
  { prefix: ['401200', '401201', '401202', '401203', '401211', '401212', '401213'], brand: 'VISA', type: 'DEBIT', issuer: 'Commonwealth Bank of Australia', country: 'Australia', countryCode: 'AU', level: 'Classic' },
  { prefix: ['456488', '456489', '456490', '456491', '456492'], brand: 'VISA', type: 'CREDIT', issuer: 'Commonwealth Bank of Australia', country: 'Australia', countryCode: 'AU', level: 'Platinum' },
  { prefix: ['559276', '516326', '516327', '555005', '555006'], brand: 'MASTERCARD', type: 'DEBIT', issuer: 'Commonwealth Bank of Australia', country: 'Australia', countryCode: 'AU', level: 'Standard' },
  { prefix: ['521729', '542022', '542023'], brand: 'MASTERCARD', type: 'CREDIT', issuer: 'Commonwealth Bank of Australia', country: 'Australia', countryCode: 'AU', level: 'Gold' },

  // Westpac Banking Corporation
  { prefix: ['456450', '456451', '456452', '456453'], brand: 'VISA', type: 'DEBIT', issuer: 'Westpac Banking Corp', country: 'Australia', countryCode: 'AU', level: 'Classic' },
  { prefix: ['490001', '490002'], brand: 'VISA', type: 'CREDIT', issuer: 'Westpac Banking Corp', country: 'Australia', countryCode: 'AU', level: 'Black' },
  { prefix: ['535316', '535317', '535318'], brand: 'MASTERCARD', type: 'DEBIT', issuer: 'Westpac Banking Corp', country: 'Australia', countryCode: 'AU', level: 'Standard' },
  { prefix: ['516301', '516302'], brand: 'MASTERCARD', type: 'CREDIT', issuer: 'Westpac Banking Corp', country: 'Australia', countryCode: 'AU', level: 'Platinum' },

  // ANZ (Australia and New Zealand Banking Group)
  { prefix: ['456460', '456461', '456462'], brand: 'VISA', type: 'DEBIT', issuer: 'ANZ Banking Group', country: 'Australia', countryCode: 'AU', level: 'Classic' },
  { prefix: ['436338', '436339'], brand: 'VISA', type: 'CREDIT', issuer: 'ANZ Banking Group', country: 'Australia', countryCode: 'AU', level: 'Platinum' },
  { prefix: ['542011', '542012'], brand: 'MASTERCARD', type: 'DEBIT', issuer: 'ANZ Banking Group', country: 'Australia', countryCode: 'AU', level: 'Standard' },
  { prefix: ['516310', '516311'], brand: 'MASTERCARD', type: 'CREDIT', issuer: 'ANZ Banking Group', country: 'Australia', countryCode: 'AU', level: 'Black' },

  // National Australia Bank (NAB)
  { prefix: ['456470', '456471', '456472'], brand: 'VISA', type: 'DEBIT', issuer: 'National Australia Bank', country: 'Australia', countryCode: 'AU', level: 'Classic' },
  { prefix: ['407544', '407545'], brand: 'VISA', type: 'CREDIT', issuer: 'National Australia Bank', country: 'Australia', countryCode: 'AU', level: 'Signature' },
  { prefix: ['521105', '521106'], brand: 'MASTERCARD', type: 'DEBIT', issuer: 'National Australia Bank', country: 'Australia', countryCode: 'AU', level: 'Standard' },
  { prefix: ['516340', '516341'], brand: 'MASTERCARD', type: 'CREDIT', issuer: 'National Australia Bank', country: 'Australia', countryCode: 'AU', level: 'Platinum' },

  // Macquarie Bank & ING Direct Australia
  { prefix: ['494020', '494021'], brand: 'VISA', type: 'DEBIT', issuer: 'Macquarie Bank', country: 'Australia', countryCode: 'AU', level: 'Platinum' },
  { prefix: ['456410', '456411'], brand: 'VISA', type: 'DEBIT', issuer: 'ING Direct Australia', country: 'Australia', countryCode: 'AU', level: 'Orange Everyday' },
  { prefix: ['521140'], brand: 'MASTERCARD', type: 'DEBIT', issuer: 'Bendigo and Adelaide Bank', country: 'Australia', countryCode: 'AU', level: 'Standard' },
  { prefix: ['456430'], brand: 'VISA', type: 'DEBIT', issuer: 'Bankwest', country: 'Australia', countryCode: 'AU', level: 'Classic' },

  // Major US Issuers (for multi-currency / global cards)
  { prefix: ['400022', '414720', '424604', '424671'], brand: 'VISA', type: 'DEBIT', issuer: 'JPMorgan Chase Bank', country: 'United States', countryCode: 'US', level: 'Traditional' },
  { prefix: ['414709', '440066'], brand: 'VISA', type: 'CREDIT', issuer: 'JPMorgan Chase Bank', country: 'United States', countryCode: 'US', level: 'Signature' },
  { prefix: ['480011', '480012'], brand: 'VISA', type: 'DEBIT', issuer: 'Bank of America', country: 'United States', countryCode: 'US', level: 'Classic' },
  { prefix: ['542418', '546616'], brand: 'MASTERCARD', type: 'CREDIT', issuer: 'Citibank', country: 'United States', countryCode: 'US', level: 'World' },
  { prefix: ['371449', '378282', '378734'], brand: 'AMEX', type: 'CREDIT', issuer: 'American Express', country: 'United States', countryCode: 'US', level: 'Gold' },
];

/**
 * Extract clean BIN digits (first 6 or 8 digits) from PAN or raw input
 */
export function extractBin(cardInput: string | null | undefined): string | null {
  if (!cardInput) return null;
  const digits = String(cardInput).replace(/\D/g, '');
  if (digits.length >= 8) {
    return digits.slice(0, 8);
  } else if (digits.length >= 6) {
    return digits.slice(0, 6);
  }
  return null;
}

/**
 * Detect card brand/scheme from card number or BIN prefix
 */
export function detectBrandFromPan(panOrBin: string): string {
  const digits = String(panOrBin).replace(/\D/g, '');
  if (/^4/.test(digits)) return 'VISA';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'MASTERCARD';
  if (/^3[47]/.test(digits)) return 'AMEX';
  if (/^(6011|65|64[4-9])/.test(digits)) return 'DISCOVER';
  if (/^35(2[89]|[3-8][0-9])/.test(digits)) return 'JCB';
  if (/^3(0[0-5]|[68])/.test(digits)) return 'DINERS';
  if (/^62/.test(digits)) return 'UNIONPAY';
  return 'UNKNOWN';
}

/**
 * Get comprehensive BIN details including scheme, type, issuer, and country
 */
export function lookupBin(cardOrBin: string | null | undefined): BinInfo | null {
  if (!cardOrBin) return null;
  const bin = extractBin(cardOrBin);
  if (!bin) return null;

  const bin6 = bin.slice(0, 6);
  if (binCache.has(bin6)) {
    return binCache.get(bin6)!;
  }

  // 1. Check known lookup table
  for (const entry of KNOWN_BINS) {
    const prefixes = Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix];
    if (prefixes.some((p) => bin.startsWith(p) || bin6.startsWith(p))) {
      const info: BinInfo = {
        bin: bin6,
        brand: entry.brand,
        type: entry.type,
        issuer: entry.issuer,
        country: entry.country,
        countryCode: entry.countryCode,
        level: entry.level,
        summary: `${entry.issuer} • ${entry.brand} ${entry.type} (${entry.countryCode})`,
      };
      binCache.set(bin6, info);
      return info;
    }
  }

  // 2. Algorithmic heuristic fallback
  const brand = detectBrandFromPan(bin);
  let type: 'CREDIT' | 'DEBIT' | 'PREPAID' = 'CREDIT';
  
  // Visa 4012, 4564 commonly debit in AU; 5592 Mastercard debit
  if (bin.startsWith('4012') || bin.startsWith('4564') || bin.startsWith('5592') || bin.startsWith('5353')) {
    type = 'DEBIT';
  }

  const info: BinInfo = {
    bin: bin6,
    brand,
    type,
    countryCode: 'AU',
    country: 'Australia',
    summary: `${brand} ${type} (BIN ${bin6})`,
  };

  binCache.set(bin6, info);
  return info;
}

/**
 * Format transaction date to readable local ISO and display string
 */
export function formatTransactionDate(dateInput?: string | number | Date | null): {
  iso: string;
  formatted: string;
  timeOnly: string;
  dateOnly: string;
} {
  const date = dateInput ? new Date(dateInput) : new Date();
  const valid = !isNaN(date.getTime()) ? date : new Date();

  return {
    iso: valid.toISOString(),
    formatted: valid.toLocaleString('en-AU', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }),
    timeOnly: valid.toLocaleTimeString('en-AU', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }),
    dateOnly: valid.toLocaleDateString('en-AU', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }),
  };
}

/**
 * Enrich a transaction record with transaction_date, bin, and bin_info
 */
export function enrichTransactionRecord<T extends Record<string, any>>(record: T): T & {
  transaction_date: string;
  transaction_date_formatted: string;
  bin: string | null;
  bin_info: BinInfo | null;
} {
  const rawDate = record.transaction_date || record.timestamp || record.time || record.date;
  const dates = formatTransactionDate(rawDate);

  const cardPan = record.card_number || record.card || record.pan || (typeof record.cardInfo === 'string' ? record.cardInfo : record.cardInfo?.card_number);
  const binInfo = lookupBin(cardPan);
  const bin = binInfo?.bin || extractBin(cardPan) || null;

  return {
    ...record,
    transaction_date: dates.iso,
    transaction_date_formatted: dates.formatted,
    bin,
    bin_info: binInfo,
  };
}
