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
  waitForSearchOutcome,
  classifySearchPage,
  logger,
  redactCardForClient,
  writeJsonFile,
  extractCardFromLine,
  extractCardsFromText,
  extractPlatesFromText,
  generateRandomName,
  formatCardToPipe,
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

    it('extracts tab-separated card without name and assigns random first and last name', () => {
      const c = extractCardFromLine('5353161408003988\t02/29\t780');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('5353161408003988');
      expect(c?.expiry_month).toBe('02');
      expect(c?.expiry_year).toBe('29');
      expect(c?.cvv).toBe('780');
      expect(c?.cardholder_name).toBeDefined();
      expect(c?.cardholder_name.split(' ').length).toBeGreaterThanOrEqual(2);
      expect(c?.cardholder_name).not.toBe('Valued Customer');

      const piped = formatCardToPipe(c!);
      expect(piped).toBe(`${c?.cardholder_name}|5353161408003988|02|29|780`);
    });

    it('returns null for empty or invalid lines', () => {
      expect(extractCardFromLine('')).toBeNull();
      expect(extractCardFromLine('# comment line')).toBeNull();
      expect(extractCardFromLine('just text without card')).toBeNull();
    });

    it('extracts labeled dump format (CCNUM/EXP DATE/CVV) and ignores noise fields', () => {
      const line = 'Order : 1000093 | CCNUM: 4564942600003092 | EXP DATE: 09/27 | CVV: 508 | BIN: 456494 | Bank: DEFENDER FOREIGN RESERVE BANK | Brand: VISA | Country: US | Address: 22 example st, Miami FL | Zip: 33132';
      const c = extractCardFromLine(line);
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('4564942600003092');
      expect(c?.expiry_month).toBe('09');
      expect(c?.expiry_year).toBe('27');
      expect(c?.cvv).toBe('508');
      expect(c?.cardholder_name).not.toMatch(/ccnum|order|bank|brand|country|address|zip|visa|example|miami/i);
    });

    it('extracts EXP: with pipe separator and 4-digit labeled year', () => {
      const c = extractCardFromLine('EXP: 09|2027 CCNUM: 4564942600003092 CVV: 508');
      expect(c?.card_number).toBe('4564942600003092');
      expect(c?.expiry_month).toBe('09');
      expect(c?.expiry_year).toBe('27');
      expect(c?.cvv).toBe('508');
    });

    it('extracts mmyy labeled expiry (EXP DATE: 0927)', () => {
      const c = extractCardFromLine('CCNUM: 4564942600003092 EXP DATE: 0927 CVV: 508');
      expect(c?.card_number).toBe('4564942600003092');
      expect(c?.expiry_month).toBe('09');
      expect(c?.expiry_year).toBe('27');
      expect(c?.cvv).toBe('508');
    });

    it('does not steal 4-digit order numbers as CVV when CVV is labeled', () => {
      const c = extractCardFromLine('Order: 8227 CCNUM: 4564942600003092 EXP DATE: 09/27 CVV: 508');
      expect(c?.cvv).toBe('508');
    });

    it('parses bare cc|mm|yy|cvv pipe format and assigns a random name', () => {
      const c = extractCardFromLine('4564942600003092|09|27|508');
      expect(c?.card_number).toBe('4564942600003092');
      expect(c?.expiry_month).toBe('09');
      expect(c?.expiry_year).toBe('27');
      expect(c?.cvv).toBe('508');
      expect(c?.cardholder_name.split(' ').length).toBeGreaterThanOrEqual(2);
    });

    it('extracts a PAN glued to an order ID on a single-card line', () => {
      const c = extractCardFromLine('External Order ID: 121406824363952101206451|04/29|783|VISA|Ojas Khosla');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('4363952101206451');
      expect(c?.expiry_month).toBe('04');
      expect(c?.expiry_year).toBe('29');
      expect(c?.cvv).toBe('783');
      expect(c?.cardholder_name).toBe('Ojas Khosla');
    });

    it('extracts Luhn-valid cards with non-standard issuer prefixes (JCB)', () => {
      const c = extractCardFromLine('3566002020360505 12/28 123');
      expect(c).not.toBeNull();
      expect(c?.card_number).toBe('3566002020360505');
      expect(c?.expiry_month).toBe('12');
      expect(c?.expiry_year).toBe('28');
      expect(c?.cvv).toBe('123');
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

    it('extracts multiline tab-separated cards without names and auto-pipes them with random names', () => {
      const text = [
        '5353161408003988\t02/29\t780',
        '4089670005117060\t02/29\t546',
        '5588505270339739\t01/28\t255',
      ].join('\n');

      const cards = extractCardsFromText(text);
      expect(cards).toHaveLength(3);
      cards.forEach(c => {
        expect(c.cardholder_name).toBeDefined();
        expect(c.cardholder_name.split(' ').length).toBeGreaterThanOrEqual(2);
        expect(c.card_number).toHaveLength(16);
        const piped = formatCardToPipe(c);
        expect(piped.startsWith(`${c.cardholder_name}|`)).toBe(true);
      });
    });

    it('extracts multiple cards from a multi-line labeled dump', () => {
      const text = [
        'Order : 1000093 | CCNUM: 4564942600003092 | EXP DATE: 09/27 | CVV: 508 | Bank: Some Bank',
        'CCNUM: 5353161408003988 EXP DATE: 02/29 CVV: 780'
      ].join('\n');
      const cards = extractCardsFromText(text);
      expect(cards).toHaveLength(2);
      expect(cards[0].card_number).toBe('4564942600003092');
      expect(cards[0].cvv).toBe('508');
      expect(cards[1].card_number).toBe('5353161408003988');
      expect(cards[1].expiry_month).toBe('02');
      expect(cards[1].expiry_year).toBe('29');
      expect(cards[1].cvv).toBe('780');
    });

    it('extracts both cards from a single-line CCNUM/CVV/EXP DATE dump with FULL NAME label', () => {
      const text = 'CCNUM: 4639251018743898CVV: 784EXP DATE: 05/28CHECK RESULTS: ❓unknownBANK: NATIONAL AUSTRALIA BANK LIMITEDBRAND: VISA COUNTRY: AUSTRALIAADDRESS: unit 47/45 Riversdale RdCITY: HawthornSTATE: VIC Dob: FULL NAME: Scott GuthriePHONE: +61432993518EMAIL: scott@shirtz.coolZIP Code: 3122External Order ID: 12126615💳 Order Number: 1008370BIN: 463925CCNUM: 4639251022740948CVV: 849EXP DATE: 06/29CHECK RESULTS: ❓unknownBANK: NATIONAL AUSTRALIA BANK LIMITEDBRAND: VISA COUNTRY: AUSTRALIAADDRESS: 6 Begg Street';
      const cards = extractCardsFromText(text);
      expect(cards).toHaveLength(2);
      expect(cards[0].card_number).toBe('4639251018743898');
      expect(cards[0].expiry_month).toBe('05');
      expect(cards[0].expiry_year).toBe('28');
      expect(cards[0].cvv).toBe('784');
      expect(cards[0].cardholder_name).toBe('Scott Guthrie');
      expect(cards[1].card_number).toBe('4639251022740948');
      expect(cards[1].expiry_month).toBe('06');
      expect(cards[1].expiry_year).toBe('29');
      expect(cards[1].cvv).toBe('849');
    });

    it('extracts cards from pipe dumps where an order ID is glued to the PAN', () => {
      const text = '1011000:External Order ID: 121406824363952101206451|04/29|783|VISA|Ojas Khosla|odikap@rediffmail.com||67613 45029|602922|Kerala|Uluberia|637, Sarraf Zila||live|1.87|2026_09_04_US_CA_AE(snc***1)|INDUSIND BANK, LTD.|INDIA|IN1010999:External Order ID: 121406814363952101320302|09/29|889|VISA|Cecilie Grut|cecilie.grut@ssn.no||35528899|3726|Skien|Skien|Hynivegen 48c|46.15.247.105|live|1.69|2026_09_13_US_KR_IN(dow***n)|INDUSIND BANK, LTD.|INDIA|IN1010998:External Order ID: 12140680';
      const cards = extractCardsFromText(text);
      expect(cards).toHaveLength(2);
      expect(cards[0].card_number).toBe('4363952101206451');
      expect(cards[0].expiry_month).toBe('04');
      expect(cards[0].expiry_year).toBe('29');
      expect(cards[0].cvv).toBe('783');
      expect(cards[0].cardholder_name).toBe('Ojas Khosla');
      expect(cards[1].card_number).toBe('4363952101320302');
      expect(cards[1].expiry_month).toBe('09');
      expect(cards[1].expiry_year).toBe('29');
      expect(cards[1].cvv).toBe('889');
      expect(cards[1].cardholder_name).toBe('Cecilie Grut');
    });

    it('extracts multiple bare pipe cards from a single line', () => {
      const cards = extractCardsFromText('4111111111111111|12|27|123 5555555555554444|06|28|456');
      expect(cards).toHaveLength(2);
      expect(cards[0]).toMatchObject({ card_number: '4111111111111111', expiry_month: '12', expiry_year: '27', cvv: '123' });
      expect(cards[1]).toMatchObject({ card_number: '5555555555554444', expiry_month: '06', expiry_year: '28', cvv: '456' });
    });

    it('rejects phone numbers and reference digits — no phantom cards from dump lines', () => {
      const dump = '[06.07.2026] USA twitter scam MQ|5558858866625052|06|2027|264|Ali Akbar|ARAB FINANCIAL SERVICES COMPANY B.S.C. (C)|MASTERCARD|WORLD|DEBIT|House:878 Road:2008 Block:720|MA|Zayed Town|0000|BAHRAIN|||a.waahedi9@gmail.com|0097339909822|193.188.113.176|||2026-08-04 11:01:40.428537';
      const cards = extractCardsFromText(dump);
      expect(cards).toHaveLength(1);
      expect(cards[0].card_number).toBe('5558858866625052');
      expect(cards[0].expiry_month).toBe('06');
      expect(cards[0].expiry_year).toBe('27');
      expect(cards[0].cvv).toBe('264');
      expect(cards[0].cardholder_name).toBe('Ali Akbar');
    });

    it('does not mint cards from phone numbers alone', () => {
      const cards = extractCardsFromText('Contact: 0097339909822 IP: 193.188.113.176');
      expect(cards).toHaveLength(0);
    });

    it('restricts cardholder names to a maximum of two words', () => {
      const labeled = extractCardFromLine('FULL NAME: Maria Del Carmen Lopez CCNUM: 4564790011995921 EXP DATE: 03/27 CVV: 157');
      expect(labeled?.cardholder_name.split(' ')).toHaveLength(2);
      expect(labeled?.cardholder_name).toBe('Maria Del');

      const piped = extractCardFromLine('John Paul Smith|4564790011995921|03|27|157');
      expect(piped?.cardholder_name.split(' ')).toHaveLength(2);
      expect(piped?.cardholder_name).toBe('John Paul');

      const pipedLine = formatCardToPipe({
        cardholder_name: 'One Two Three Four',
        card_number: '4564790011995921',
        expiry_month: '03',
        expiry_year: '27',
        cvv: '157',
      });
      expect(pipedLine.startsWith('One Two|')).toBe(true);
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

  describe('classifySearchPage', () => {
    const bareForm =
      "Enter identification details Please enter a driver's licence number or a vehicle plate number, " +
      "but not both. Driver's Licence Number: Or Vehicle Plate Number: Press Search to submit your request";

    it('detects the bare search form left behind by a silent search failure', () => {
      expect(classifySearchPage(bareForm, '1BMR095')).toBe('form');
    });

    it('detects rendered lookup results', () => {
      const text =
        'Payment Due Before 21/11/2026 Account Type Vehicle Transfer ' +
        'Account Number 011135699272 Amount Due Vehicle Transfer $103.00';
      expect(classifySearchPage(text, '1BMR095')).toBe('results');
    });

    it('detects the explicit no-payment feedback', () => {
      expect(classifySearchPage('No payments currently required for vehicle 1BMR095', '1BMR095')).toBe('no_payment');
    });

    it('treats the plate echoed without the search hint as results', () => {
      expect(classifySearchPage('Vehicle 1BMR095 - registration details', '1BMR095')).toBe('results');
    });

    it('never reports no-payment for the default "Press Search" hint', () => {
      expect(classifySearchPage('Press Search to submit your request', '1BMR095')).not.toBe('no_payment');
    });

    it('treats empty text as the bare form', () => {
      expect(classifySearchPage('', '1BMR095')).toBe('form');
    });
  });

  describe('waitForSearchOutcome', () => {
    beforeEach(() => {
      process.env.CHECKOUT_FAST = '0';
    });
    afterEach(() => {
      delete process.env.CHECKOUT_FAST;
    });

    it('returns as soon as the lookup results render', async () => {
      let calls = 0;
      const page = {
        innerText: vi.fn(async () => {
          calls++;
          return calls > 1
            ? 'Payment Due Before 21/11/2026 Amount Due $103.00'
            : 'Press Search to submit your request';
        }),
        waitForTimeout: vi.fn(async () => undefined),
      } as any;

      await expect(waitForSearchOutcome(page, '1BMR095', 2000)).resolves.toBe('results');
      expect(calls).toBe(2);
    });

    it('returns no_payment when the site reports no amount due', async () => {
      const page = {
        innerText: vi.fn(async () => 'No payments currently required for vehicle 1BMR095'),
        waitForTimeout: vi.fn(async () => undefined),
      } as any;

      await expect(waitForSearchOutcome(page, '1BMR095', 2000)).resolves.toBe('no_payment');
    });

    it("returns 'form' when the submit never takes effect", async () => {
      const page = {
        innerText: vi.fn(async () => 'Press Search to submit your request'),
        waitForTimeout: vi.fn(async () => new Promise((r) => setTimeout(r, 5))),
      } as any;

      await expect(waitForSearchOutcome(page, '1BMR095', 40)).resolves.toBe('form');
    });

    it('keeps polling when the page is mid-navigation', async () => {
      let calls = 0;
      const page = {
        innerText: vi.fn(async () => {
          calls++;
          if (calls === 1) throw new Error('Execution context was destroyed, most likely because of a navigation');
          return 'Account Type Vehicle Transfer Amount Due $103.00';
        }),
        waitForTimeout: vi.fn(async () => undefined),
      } as any;

      await expect(waitForSearchOutcome(page, '1BMR095', 2000)).resolves.toBe('results');
    });
  });

  describe('checkout module integrity', () => {
    it('imports checkout.ts without syntax or transform errors', async () => {
      const checkoutModule = await import('../src/checkout.js');
      expect(checkoutModule).toBeDefined();
      expect(typeof checkoutModule.waitForCardSelection).toBe('function');
      expect(typeof checkoutModule.fillCardDetails).toBe('function');
    });
  });
});

