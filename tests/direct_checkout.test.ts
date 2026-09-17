import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';

vi.mock('fs');

import {
  TOP_5_TARGETS,
  runDirectCheckout,
  recordLiveCard,
  sweepAndFillEmptyFields,
  selectAnyEmptyDropdowns,
  checkAllVisibleTerms,
  trySelectFirstValidOption,
} from '../src/direct_checkout.js';

describe('direct_checkout.ts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('TOP_5_TARGETS', () => {
    it('contains all 5 expected zero-lookup and direct checkout portals', () => {
      const keys = Object.keys(TOP_5_TARGETS);
      expect(keys).toEqual(['wa_dot', 'tricare', 'stjohn', 'commbank', 'restoration']);
    });

    it('defines valid target URLs and metadata for each target', () => {
      for (const [id, target] of Object.entries(TOP_5_TARGETS)) {
        expect(target.id).toBe(id);
        expect(target.name).toBeTruthy();
        expect(target.url).toMatch(/^https:\/\//);
        expect(target.refLabel).toBeTruthy();
        expect(target.sampleRef).toBeTruthy();
      }
    });

    it('has correct Biller Codes for TriCare and St John XXIII', () => {
      expect(TOP_5_TARGETS.tricare.billerCode).toBe('1400772');
      expect(TOP_5_TARGETS.stjohn.billerCode).toBe('1607597');
    });
  });

  describe('runDirectCheckout input validation', () => {
    it('returns ERROR when card is invalid or missing card number', async () => {
      const res = await runDirectCheckout({
        targetId: 'tricare',
        cardLineOrObject: 'not-a-card',
      });
      expect(res.success).toBe(false);
      expect(res.outcome).toBe('ERROR');
      expect(res.details).toContain('Invalid card format');
    });

    it('returns ERROR when targetId is unknown', async () => {
      const res = await runDirectCheckout({
        targetId: 'unknown_portal',
        cardLineOrObject: 'John Doe|4564790011995921|03|27|157',
      });
      expect(res.success).toBe(false);
      expect(res.outcome).toBe('ERROR');
      expect(res.details).toContain('Unknown target');
    });

    it('normalizes object card input with alternative key formats', async () => {
      const res = await runDirectCheckout({
        targetId: 'non_existent',
        cardLineOrObject: {
          pan: '5425233430109903',
          mm: '12',
          yy: '28',
          cvc: '123',
          holder: 'Sarah Connor',
        } as any,
      });
      expect(res.card_last4).toBe('9903');
      expect(res.card_number_masked).toBe('****9903');
    });
  });

  describe('recordLiveCard', () => {
    it('appends approved live card to vault without duplicates', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue('[]');

      const card = {
        cardholder_name: 'Test Holder',
        card_number: '4564790011995921',
        expiry_month: '03',
        expiry_year: '27',
        cvv: '157',
      };

      recordLiveCard(card, 'tricare', 'Approved receipt 12345');
      expect(fs.writeFileSync).toHaveBeenCalledTimes(1);

      const writtenData = JSON.parse(vi.mocked(fs.writeFileSync).mock.calls[0][1] as string);
      expect(writtenData).toHaveLength(1);
      expect(writtenData[0].card_last4).toBe('5921');
      expect(writtenData[0].source_plate).toBe('DIRECT_TRICARE');
      expect(writtenData[0].card_number).toBe('4564790011995921');
    });

    it('skips duplicate cards already present in vault', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify([
        { card_number: '4564790011995921', card_last4: '5921' }
      ]));

      const card = {
        cardholder_name: 'Duplicate Card',
        card_number: '4564790011995921',
        expiry_month: '03',
        expiry_year: '27',
        cvv: '157',
      };

      recordLiveCard(card, 'tricare');
      expect(fs.writeFileSync).not.toHaveBeenCalled();
    });
  });

  describe('Direct Checkout Field Helpers', () => {
    const card = {
      cardholder_name: 'Jane Doe',
      card_number: '4564790011995921',
      expiry_month: '03',
      expiry_year: '27',
      cvv: '157',
    };

    it('sweepAndFillEmptyFields identifies and fills missing inputs intelligently', async () => {
      const filledMap: Record<string, string> = {};

      const mockInput = (id: string, name: string, placeholder = '', type = 'text', existingVal = '') => ({
        inputValue: vi.fn().mockResolvedValue(existingVal),
        getAttribute: vi.fn().mockImplementation((attr: string) => {
          if (attr === 'id') return id;
          if (attr === 'name') return name;
          if (attr === 'placeholder') return placeholder;
          if (attr === 'type') return type;
          return null;
        }),
        fill: vi.fn().mockImplementation((val: string) => {
          filledMap[id || name] = val;
          return Promise.resolve();
        }),
      });

      const inputs = [
        mockInput('ClientName', 'clientName', 'Enter Client Name'),
        mockInput('Facility', 'facility', 'Select facility'),
        mockInput('Reason', 'reason', 'Reason for payment'),
        mockInput('EmailAddress', 'email', 'user@example.com', 'email'),
        mockInput('MobileNumber', 'mobile', '0400000000', 'tel'),
        mockInput('AlreadyFilled', 'alreadyFilled', '', 'text', 'Pre-existing value'),
        mockInput('CardNumber', 'cardNumber', '4564...'), // Should skip card field
      ];

      const mockCtx = {
        locator: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue(inputs),
        }),
      } as any;

      const count = await sweepAndFillEmptyFields(mockCtx, card, TOP_5_TARGETS.tricare);
      expect(count).toBe(5);
      expect(filledMap['ClientName']).toBe('Jane Doe');
      expect(filledMap['Facility']).toBe('General');
      expect(filledMap['Reason']).toBe('Donation');
      expect(filledMap['EmailAddress']).toBe('accounts@paymentops.com.au');
      expect(filledMap['MobileNumber']).toBe('0412345678');
      expect(filledMap['AlreadyFilled']).toBeUndefined();
      expect(filledMap['CardNumber']).toBeUndefined();
    });

    it('selectAnyEmptyDropdowns selects first valid option for placeholder dropdowns', async () => {
      let selectedOption: any = null;

      const mockSelect = {
        inputValue: vi.fn().mockResolvedValue(''),
        locator: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue([
            { getAttribute: vi.fn().mockResolvedValue('0'), innerText: vi.fn().mockResolvedValue('Please Select...') },
            { getAttribute: vi.fn().mockResolvedValue('Facility_101'), innerText: vi.fn().mockResolvedValue('Sunnybank Hills') },
            { getAttribute: vi.fn().mockResolvedValue('Facility_102'), innerText: vi.fn().mockResolvedValue('Mermaid Beach') },
          ]),
        }),
        selectOption: vi.fn().mockImplementation((val: any) => {
          selectedOption = val;
          return Promise.resolve();
        }),
      };

      const mockCtx = {
        locator: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue([mockSelect]),
        }),
      } as any;

      const count = await selectAnyEmptyDropdowns(mockCtx);
      expect(count).toBe(1);
      expect(selectedOption).toEqual({ value: 'Facility_101' });
    });

    it('checkAllVisibleTerms checks all unchecked visible checkboxes', async () => {
      let checked = false;
      const mockCheckbox = {
        isChecked: vi.fn().mockResolvedValue(false),
        check: vi.fn().mockImplementation(() => {
          checked = true;
          return Promise.resolve();
        }),
        click: vi.fn().mockResolvedValue(undefined),
      };

      const mockCtx = {
        locator: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue([mockCheckbox]),
        }),
      } as any;

      const count = await checkAllVisibleTerms(mockCtx);
      expect(count).toBe(1);
      expect(checked).toBe(true);
    });
  });
});

