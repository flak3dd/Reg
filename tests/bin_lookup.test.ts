import { describe, it, expect } from 'vitest';
import {
  extractBin,
  detectBrandFromPan,
  lookupBin,
  formatTransactionDate,
  enrichTransactionRecord,
} from '../src/bin_lookup.js';

describe('bin_lookup module', () => {
  describe('extractBin', () => {
    it('extracts first 8 digits when available', () => {
      expect(extractBin('4012 0012 3456 7890')).toBe('40120012');
    });

    it('extracts 6 digits when between 6 and 7 digits', () => {
      expect(extractBin('401200')).toBe('401200');
      expect(extractBin('5592761')).toBe('559276');
    });

    it('returns null for missing or short input', () => {
      expect(extractBin(null)).toBeNull();
      expect(extractBin('')).toBeNull();
      expect(extractBin('1234')).toBeNull();
    });
  });

  describe('detectBrandFromPan', () => {
    it('detects major card schemes', () => {
      expect(detectBrandFromPan('4012000000000000')).toBe('VISA');
      expect(detectBrandFromPan('5592760000000000')).toBe('MASTERCARD');
      expect(detectBrandFromPan('2221000000000000')).toBe('MASTERCARD');
      expect(detectBrandFromPan('378282000000000')).toBe('AMEX');
      expect(detectBrandFromPan('6011000000000000')).toBe('DISCOVER');
    });
  });

  describe('lookupBin', () => {
    it('identifies Australian CBA Visa Debit', () => {
      const info = lookupBin('4012 0099 8877 6655');
      expect(info).not.toBeNull();
      expect(info?.brand).toBe('VISA');
      expect(info?.type).toBe('DEBIT');
      expect(info?.issuer).toBe('Commonwealth Bank of Australia');
      expect(info?.countryCode).toBe('AU');
    });

    it('identifies CBA Mastercard', () => {
      const info = lookupBin('5592760283934174');
      expect(info).not.toBeNull();
      expect(info?.brand).toBe('MASTERCARD');
      expect(info?.type).toBe('DEBIT');
      expect(info?.issuer).toBe('Commonwealth Bank of Australia');
      expect(info?.countryCode).toBe('AU');
    });

    it('falls back gracefully on unknown BINs without error', () => {
      const info = lookupBin('4999990000000000');
      expect(info).not.toBeNull();
      expect(info?.brand).toBe('VISA');
      expect(info?.bin).toBe('499999');
    });
  });

  describe('formatTransactionDate', () => {
    it('formats ISO and localized date correctly', () => {
      const res = formatTransactionDate('2026-09-18T03:14:00.000Z');
      expect(res.iso).toBe('2026-09-18T03:14:00.000Z');
      expect(res.formatted).toBeTruthy();
      expect(res.timeOnly).toBeTruthy();
    });
  });

  describe('enrichTransactionRecord', () => {
    it('enriches a transaction record with transaction_date, bin, and bin_info', () => {
      const input = {
        plate: '1ABC892',
        card_number: '4012001122334455',
        timestamp: '2026-09-18T03:14:00.000Z',
      };
      const enriched = enrichTransactionRecord(input);
      expect(enriched.transaction_date).toBe('2026-09-18T03:14:00.000Z');
      expect(enriched.bin).toBe('401200');
      expect(enriched.bin_info).not.toBeNull();
      expect(enriched.bin_info?.brand).toBe('VISA');
      expect(enriched.bin_info?.issuer).toContain('Commonwealth Bank');
    });
  });
});
