import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';

vi.mock('fs');

// Import pure helpers only (no Playwright / browser stack).
import {
  getSelectedTerm,
  StepTimer,
  isPageUsable,
  waitForPageReady,
  clickFirst,
  fillCardDetails,
  getExpiryMonthYear,
  waitForCardSelection,
  logger,
  redactCardForClient,
  writeJsonFile,
  extractCardFromLine,
  extractCardsFromText,
  extractPlatesFromText,
} from '../src/checkout_helpers.js';

describe('checkout helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getSelectedTerm', () => {
    it('returns 12 when no config file exists', () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);
      expect(getSelectedTerm()).toBe(12);
    });

    it('returns the configured term when valid', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ term: 3 }));
      expect(getSelectedTerm()).toBe(3);
    });

    it('falls back to 12 for an invalid term value', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ term: 24 }));
      expect(getSelectedTerm()).toBe(12);
    });
  });

  describe('StepTimer', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reports elapsed time in seconds', () => {
      vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
      const timer = new StepTimer('test');
      vi.setSystemTime(new Date('2024-01-01T00:00:01.500Z'));
      expect(timer.end()).toBe('1.50s');
    });

    it('returns elapsed milliseconds', () => {
      vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
      const timer = new StepTimer('test');
      vi.setSystemTime(new Date('2024-01-01T00:00:01.000Z'));
      expect(timer.getElapsed()).toBe(1000);
    });
  });

  describe('isPageUsable', () => {
    it('returns true when page.evaluate succeeds', async () => {
      const page = { evaluate: vi.fn().mockResolvedValue('complete') } as any;
      expect(await isPageUsable(page)).toBe(true);
    });

    it('returns false when page.evaluate throws', async () => {
      const page = { evaluate: vi.fn().mockRejectedValue(new Error('closed')) } as any;
      expect(await isPageUsable(page)).toBe(false);
    });
  });

  describe('waitForPageReady', () => {
    it('resolves when domcontentloaded succeeds', async () => {
      const page = {
        waitForLoadState: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      await waitForPageReady(page);
      expect(page.waitForLoadState).toHaveBeenCalledWith('domcontentloaded', { timeout: 10000 });
      expect(page.waitForTimeout).toHaveBeenCalledWith(800);
    });

    it('does not throw when waitForLoadState times out', async () => {
      const page = {
        waitForLoadState: vi.fn().mockRejectedValue(new Error('timeout')),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      await expect(waitForPageReady(page)).resolves.toBeUndefined();
    });
  });

  describe('clickFirst', () => {
    it('returns true when the first selector is visible and clickable', async () => {
      const el = {
        isVisible: vi.fn().mockResolvedValue(true),
        click: vi.fn().mockResolvedValue(undefined),
      };
      const page = {
        locator: vi.fn().mockReturnValue({ first: () => el }),
      } as any;
      const result = await clickFirst(page, ['#btn'], 'Button');
      expect(result).toBe(true);
      expect(el.click).toHaveBeenCalled();
    });

    it('returns false when no selector is visible before timeout', async () => {
      const el = {
        isVisible: vi.fn().mockResolvedValue(false),
        click: vi.fn(),
      };
      const page = {
        locator: vi.fn().mockReturnValue({ first: () => el }),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      // Real timers: clickFirst loops on Date.now(); keep timeout tiny.
      const result = await clickFirst(page, ['#btn'], 'Button', 50);
      expect(result).toBe(false);
      expect(el.click).not.toHaveBeenCalled();
    });
  });

  describe('getExpiryMonthYear', () => {
    it('returns mm and yy from card properties', () => {
      expect(getExpiryMonthYear({ mm: '3', yy: '2027' })).toEqual({ mm: '03', yy: '27' });
    });

    it('falls back to expiry_month and expiry_year', () => {
      expect(getExpiryMonthYear({ expiry_month: '5', expiry_year: '2028' })).toEqual({ mm: '05', yy: '28' });
    });

    it('falls back to camelCase expiryMonth and expiryYear', () => {
      expect(getExpiryMonthYear({ expiryMonth: '7', expiryYear: '29' })).toEqual({ mm: '07', yy: '29' });
    });

    it('parses a combined expiry string', () => {
      expect(getExpiryMonthYear({ expiry: '12/2027' })).toEqual({ mm: '12', yy: '27' });
      expect(getExpiryMonthYear({ expiry: '03/28' })).toEqual({ mm: '03', yy: '28' });
    });

    it('returns empty strings when no expiry data is present', () => {
      expect(getExpiryMonthYear({})).toEqual({ mm: '', yy: '' });
    });
  });

  describe('fillCardDetails', () => {
    it('returns formFound=false when no card field is visible', async () => {
      const page = {
        locator: vi.fn().mockReturnValue({ first: () => ({ isVisible: vi.fn().mockResolvedValue(false) }) }),
        frames: vi.fn().mockReturnValue([]),
        mainFrame: undefined,
        content: vi.fn().mockResolvedValue('<html></html>'),
        screenshot: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      const result = await fillCardDetails(page, { card_number: '4111111111111111', mm: '12', yy: '25', cvv: '123' });
      expect(result.formFound).toBe(false);
      expect(result.criticalFieldsFilled).toBe(false);
    });

    it('fills card details and returns true when fields are found', async () => {
      const makeEl = () => ({
        isVisible: vi.fn().mockResolvedValue(true),
        evaluate: vi.fn().mockResolvedValue('input'),
        fill: vi.fn().mockResolvedValue(undefined),
        selectOption: vi.fn().mockResolvedValue(undefined),
        click: vi.fn().mockResolvedValue(undefined),
      });
      const page = {
        locator: vi.fn().mockImplementation(() => {
          return {
            first: () => makeEl(),
            count: vi.fn().mockResolvedValue(4),
            all: vi.fn().mockResolvedValue([makeEl(), makeEl(), makeEl()]),
          };
        }),
        frames: vi.fn().mockReturnValue([]),
        mainFrame: undefined,
        content: vi.fn().mockResolvedValue('<html></html>'),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      const result = await fillCardDetails(page, { card_number: '4111111111111111', mm: '12', yy: '25', cvv: '123' });
      expect(result.formFound).toBe(true);
      expect(result.criticalFieldsFilled).toBe(true);
    });

    it('clicks NEXT to reveal a two-step BPOINT form, then fills card fields', async () => {
      // Simulates a BPOINT page where card fields are display:none until a
      // "NEXT"/"Validate CRN" button is clicked. Before the fix, fillCardDetails
      // returned { formFound: false } because it never tried to reveal the form.
      let nextClicked = false;

      // NEXT button: visible until clicked; clicking flips the reveal state.
      const nextButton = {
        isVisible: vi.fn().mockImplementation(() => Promise.resolve(!nextClicked)),
        isDisabled: vi.fn().mockResolvedValue(false),
        click: vi.fn().mockImplementation(() => {
          nextClicked = true;
          return Promise.resolve();
        }),
      };

      // Card / generic element: hidden until NEXT is clicked, then visible & fillable.
      const makeCardEl = () => ({
        isVisible: vi.fn().mockImplementation(() => Promise.resolve(nextClicked)),
        evaluate: vi.fn().mockResolvedValue('input'),
        fill: vi.fn().mockResolvedValue(undefined),
        selectOption: vi.fn().mockResolvedValue(undefined),
        click: vi.fn().mockResolvedValue(undefined),
      });

      const page = {
        locator: vi.fn().mockImplementation((sel: string) => {
          // NEXT / Validate / Continue selectors return the NEXT button.
          if (/NEXT|Validate|Continue/i.test(sel)) {
            return {
              first: () => nextButton,
              all: vi.fn().mockResolvedValue([nextButton]),
              count: vi.fn().mockResolvedValue(1),
            };
          }
          // Everything else returns a stateful card element.
          return {
            first: () => makeCardEl(),
            all: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
          };
        }),
        frames: vi.fn().mockReturnValue([]),
        mainFrame: undefined,
        content: vi.fn().mockResolvedValue('<html></html>'),
        screenshot: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;

      const result = await fillCardDetails(page, {
        card_number: '4111111111111111',
        mm: '12',
        yy: '25',
        cvv: '123',
      });

      // The NEXT button should have been clicked to reveal the card section.
      expect(nextButton.click).toHaveBeenCalled();
      // The form should now be found and the critical fields filled.
      expect(result.formFound).toBe(true);
      expect(result.criticalFieldsFilled).toBe(true);
    });
  });

  describe('waitForCardSelection', () => {
    it('auto-selects the next card from the queue when present', async () => {
      vi.mocked(fs.existsSync).mockImplementation((p: any) => {
        const s = String(p);
        if (s.includes('wa_card_queue.json')) return true;
        if (s.includes('wa_selected_card.json')) return false;
        return false;
      });
      vi.mocked(fs.readFileSync).mockReturnValue(
        JSON.stringify([{ card_number: '4111111111111111', mm: '12', yy: '25', cvv: '123' }])
      );
      vi.mocked(fs.writeFileSync).mockImplementation(() => {});
      vi.mocked(fs.unlinkSync).mockImplementation(() => {});

      const result = await waitForCardSelection('1ABC123');
      expect(result.card_number).toBe('4111111111111111');
    });
  });

  describe('redactCardForClient', () => {
    const full = {
      card_number: '4111111111111111',
      number: '4111111111111111',
      pan: '4111111111111111',
      card_last4: '1111',
      cvv: '123',
      csc: '123',
      card_cvv: '123',
    };

    it('masks PAN by default and strips CVV', () => {
      const out = redactCardForClient(full);
      expect(out.card_number).toBe('****1111');
      expect(out.number).toBe('****1111');
      expect(out.pan).toBe('****1111');
      expect(out.card_last4).toBe('1111');
      expect(out.cvv).toBe('');
      expect(out.csc).toBe('');
      expect(out.card_cvv).toBe('');
    });

    it('keeps full PAN for database logs when keepPan is set', () => {
      const out = redactCardForClient(full, { keepPan: true });
      expect(out.card_number).toBe('4111111111111111');
      expect(out.number).toBe('4111111111111111');
      expect(out.pan).toBe('4111111111111111');
      expect(out.card_last4).toBe('1111');
      expect(out.cvv).toBe('');
      expect(out.csc).toBe('');
      expect(out.card_cvv).toBe('');
    });
  });

  describe('writeJsonFile', () => {
    it('writes compact JSON via a temp file then rename', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.writeFileSync).mockImplementation(() => {});
      vi.mocked(fs.renameSync).mockImplementation(() => {});
      writeJsonFile('/tmp/results.json', [{ a: 1 }]);
      expect(fs.writeFileSync).toHaveBeenCalledWith('/tmp/results.json.tmp', '[{"a":1}]');
      expect(fs.renameSync).toHaveBeenCalledWith('/tmp/results.json.tmp', '/tmp/results.json');
    });
  });

  describe('logger', () => {
    it('writes a plain-text log line and logs to console', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(fs.appendFileSync).mockImplementation(() => {});
      logger('test message');
      expect(fs.appendFileSync).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('extractCardFromLine', () => {
    it('extracts standard pipe format name|pan|mm|yy|cvv', () => {
      const c = extractCardFromLine('John Smith|4564790011995921|03|27|157');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('4564790011995921');
      expect(c?.expiry_month).toBe('03');
      expect(c?.expiry_year).toBe('27');
      expect(c?.cvv).toBe('157');
      expect(c?.cardholder_name).toBe('John Smith');
    });

    it('extracts space separated pan mm/yy cvv name', () => {
      const c = extractCardFromLine('4564 7900 1199 5921 06/28 987 Alice Brown');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('4564790011995921');
      expect(c?.expiry_month).toBe('06');
      expect(c?.expiry_year).toBe('28');
      expect(c?.cvv).toBe('987');
      expect(c?.cardholder_name).toBe('Alice Brown');
    });

    it('extracts 4-digit year format', () => {
      const c = extractCardFromLine('4564790011995921 08 2029 456 Bob White');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('4564790011995921');
      expect(c?.expiry_month).toBe('08');
      expect(c?.expiry_year).toBe('29');
      expect(c?.cvv).toBe('456');
    });

    it('returns null for empty or invalid lines', () => {
      expect(extractCardFromLine('')).toBeNull();
      expect(extractCardFromLine('# comment line')).toBeNull();
      expect(extractCardFromLine('just text without card')).toBeNull();
    });
  });

  describe('extractCardsFromText', () => {
    it('extracts multiple cards from multiline text with varying delimiters', () => {
      const text = `
        John Smith|4564790011995921|03|27|157
        # comment
        5425 2334 3010 9903, 12/28, 123, Jane Doe
      `;
      const cards = extractCardsFromText(text);
      expect(cards).toHaveLength(2);
      expect(cards[0].card_number).toBe('4564790011995921');
      expect(cards[1].card_number).toBe('5425233430109903');
      expect(cards[1].expiry_month).toBe('12');
      expect(cards[1].expiry_year).toBe('28');
      expect(cards[1].cvv).toBe('123');
    });
  });

  describe('extractPlatesFromText', () => {
    it('extracts and deduplicates WA plates from arbitrary text', () => {
      const text = 'Check plates 1ABC123 and 2XYZ987, also 1abc123 again and status: found';
      const plates = extractPlatesFromText(text);
      expect(plates).toContain('1ABC123');
      expect(plates).toContain('2XYZ987');
      expect(plates).not.toContain('FOUND');
      expect(plates).toHaveLength(2);
    });
  });
});
