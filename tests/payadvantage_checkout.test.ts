import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';

vi.mock('fs');

/**
 * Pay Advantage alternate checkout — unit tests.
 *
 * Pure functions (outcome mapping, card normalisation, config) are tested
 * directly; API flows stub global fetch with sandbox-shaped responses captured
 * from the live Pay Advantage test environment.
 */

type PaModule = typeof import('../src/payadvantage_checkout.js');

let pa: PaModule;
let fetchMock: ReturnType<typeof vi.fn>;

const ENV_KEYS = [
  'PAYADVANTAGE_USERNAME',
  'PAYADVANTAGE_PASSWORD',
  'PAYADVANTAGE_API_BASE',
  'PAYADVANTAGE_CHECK_AMOUNT',
  'PAYADVANTAGE_ONCHARGE_FEES',
] as const;

const savedEnv: Record<string, string | undefined> = {};

function jsonResponse(status: number, body: any): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const AUTH_SUCCESS = {
  Code: 'RKP9SA',
  Status: 'success',
  AmountAuthorized: 1.0,
  Payment: { Status: 'succeeded', Code: 'H3P9SA', FailReason: null, FailCode: null },
  CvnCheckResponse: 'matched',
  CustomerPaymentAccount: { Code: 'NKP9SA' },
};

const AUTH_DECLINED = {
  Code: 'JKP9SA',
  Status: 'failure',
  AmountAuthorized: 1.0,
  Payment: { Status: 'failed', Code: 'U3P9SA', FailReason: 'Declined.', FailCode: 'declined' },
  CvnCheckResponse: 'matched',
  CustomerPaymentAccount: { Code: 'BKP9SA' },
};

beforeEach(async () => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.PAYADVANTAGE_USERNAME = 'test_user';
  process.env.PAYADVANTAGE_PASSWORD = 'test_pass';

  // Default happy-path router: token → customer search → authorization.
  fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'tok123', expires_in: 1800 });
    if (u.startsWith('https://api.test.payadvantage.com.au/v3/customers')) {
      if ((init?.method || 'GET') === 'GET') {
        return jsonResponse(200, { records: [{ Code: 'UCW9SA' }] });
      }
      return jsonResponse(201, { Code: 'NEWCST' });
    }
    if (u.endsWith('/v3/payment_authorizations')) {
      return jsonResponse(201, AUTH_SUCCESS);
    }
    return jsonResponse(404, { ErrorCode: 'not_found', Messages: ['Unknown route.'] });
  });
  vi.stubGlobal('fetch', fetchMock);

  vi.resetModules();
  pa = await import('../src/payadvantage_checkout.js');

  // Vault reads return an empty vault; writes are captured by the fs mock.
  vi.mocked(fs.existsSync).mockReturnValue(false);
  vi.mocked(fs.readFileSync).mockReturnValue('[]');
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('payadvantage_checkout config', () => {
  it('routes test_ usernames to the sandbox API and live usernames to live', () => {
    expect(pa.paApiBase()).toBe('https://api.test.payadvantage.com.au');
    process.env.PAYADVANTAGE_USERNAME = 'live_user';
    expect(pa.paApiBase()).toBe('https://api.payadvantage.com.au');
  });

  it('honours PAYADVANTAGE_API_BASE override and strips trailing slashes', () => {
    process.env.PAYADVANTAGE_API_BASE = 'https://example.com/';
    expect(pa.paApiBase()).toBe('https://example.com');
  });

  it('reports configured only with both username and password', () => {
    expect(pa.payAdvantageConfigured()).toBe(true);
    delete process.env.PAYADVANTAGE_PASSWORD;
    expect(pa.payAdvantageConfigured()).toBe(false);
  });

  it('defaults the check amount to $1.00 and sanitises bad values', () => {
    expect(pa.paCheckAmount()).toBe(1);
    process.env.PAYADVANTAGE_CHECK_AMOUNT = '0';
    expect(pa.paCheckAmount()).toBe(0);
    process.env.PAYADVANTAGE_CHECK_AMOUNT = 'not-a-number';
    expect(pa.paCheckAmount()).toBe(1);
    process.env.PAYADVANTAGE_CHECK_AMOUNT = '-5';
    expect(pa.paCheckAmount()).toBe(1);
  });
});

describe('payadvantage_checkout card helpers', () => {
  it('converts 2-digit years to full API years', () => {
    expect(pa.paFourDigitYear('27')).toBe(2027);
    expect(pa.paFourDigitYear('2028')).toBe(2028);
  });

  it('splits cardholder names into first/last parts', () => {
    expect(pa.paCardholderParts('Harry Anderson')).toEqual({ firstName: 'Harry', lastName: 'Anderson' });
    expect(pa.paCardholderParts('Zoe')).toEqual({ firstName: 'Zoe', lastName: 'Cardholder' });
    expect(pa.paCardholderParts(undefined)).toEqual({ firstName: 'Card', lastName: 'Checker' });
  });

  it('normalises pipe-format card lines from the shared queue', () => {
    const card = pa.normalizePaCard('Harry Anderson|4631770080000000|12|28|181');
    expect(card).not.toBeNull();
    expect(card!.card_number).toBe('4631770080000000');
    expect(card!.expiry_month).toBe('12');
    expect(card!.expiry_year).toBe('28');
    expect(card!.cvv).toBe('181');
    expect(card!.cardholder_name).toBe('Harry Anderson');
  });

  it('normalises object input with alternative key spellings and 4-digit years', () => {
    const card = pa.normalizePaCard({
      pan: '5162270010000000',
      mm: '3',
      yy: '2027',
      cvc: '064',
      holder: 'Grace Anderson',
    } as any);
    expect(card).not.toBeNull();
    expect(card!.card_number).toBe('5162270010000000');
    expect(card!.expiry_month).toBe('03');
    expect(card!.expiry_year).toBe('27');
  });

  it('rejects invalid PANs, months and years', () => {
    expect(pa.normalizePaCard('123|456')).toBeNull();
    expect(pa.normalizePaCard({ card_number: '4111111111111111', expiry_month: '13', expiry_year: '28' } as any)).toBeNull();
    expect(pa.normalizePaCard({ card_number: '4111111111111111', expiry_month: '01', expiry_year: '' } as any)).toBeNull();
    expect(pa.normalizePaCard(null)).toBeNull();
  });
});

describe('mapPaAuthorizationToOutcome', () => {
  it('maps successful captured payments to APPROVED with amount details', () => {
    const res = pa.mapPaAuthorizationToOutcome(AUTH_SUCCESS, 201, 'charge');
    expect(res.outcome).toBe('APPROVED');
    expect(res.details).toContain('captured');
    expect(res.details).toContain('CVN matched');
  });

  it('maps $0 verifications to APPROVED with tokenize details', () => {
    const res = pa.mapPaAuthorizationToOutcome(
      { Code: 'X', Status: 'success', Payment: null, CvnCheckResponse: 'matched' },
      201,
      'verify'
    );
    expect(res.outcome).toBe('APPROVED');
    expect(res.details).toContain('verified');
  });

  it('maps failed payments to DECLINED with issuer reason and code', () => {
    const res = pa.mapPaAuthorizationToOutcome(AUTH_DECLINED, 201, 'charge');
    expect(res.outcome).toBe('DECLINED');
    expect(res.details).toContain('Declined.');
    expect(res.details).toContain('[declined]');
  });

  it('carries insufficient funds fail codes through the payment object', () => {
    const res = pa.mapPaAuthorizationToOutcome(
      { Status: 'failure', Payment: { Status: 'failed', FailReason: 'Insufficient funds.', FailCode: 'insufficient_funds' } },
      201,
      'charge'
    );
    expect(res.outcome).toBe('DECLINED');
    expect(res.details).toContain('Insufficient funds.');
    expect(res.details).toContain('[insufficient_funds]');
  });

  it('maps undetermined authorizations without re-charging', () => {
    const res = pa.mapPaAuthorizationToOutcome(
      { Status: 'success', Payment: { Status: 'undetermined', Code: 'P1' } },
      201,
      'charge'
    );
    expect(res.outcome).toBe('UNDETERMINED');
  });

  it('maps 400 request errors to INVALID_CARD with API messages', () => {
    const res = pa.mapPaAuthorizationToOutcome(
      { ErrorCode: 'request_error', Messages: ['CardNumber is invalid.'] },
      400,
      'charge'
    );
    expect(res.outcome).toBe('INVALID_CARD');
    expect(res.details).toContain('CardNumber is invalid.');
  });

  it('maps unexpected statuses to ERROR', () => {
    const res = pa.mapPaAuthorizationToOutcome({ ErrorCode: 'server_error', Messages: ['Boom.'] }, 503, 'charge');
    expect(res.outcome).toBe('ERROR');
    expect(res.details).toContain('503');
  });
});

describe('checkCardWithPayAdvantage', () => {
  it('returns ERROR for unparseable card input without calling the API', async () => {
    const res = await pa.checkCardWithPayAdvantage('not-a-card');
    expect(res.outcome).toBe('ERROR');
    expect(res.details).toContain('Invalid card format');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns ERROR when credentials are missing', async () => {
    delete process.env.PAYADVANTAGE_PASSWORD;
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181');
    expect(res.outcome).toBe('ERROR');
    expect(res.details).toContain('credentials missing');
  });

  it('APPROVES and vault-records a successful $1 charge', async () => {
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181');
    expect(res.outcome).toBe('APPROVED');
    expect(res.success).toBe(true);
    expect(res.check_mode).toBe('charge');
    expect(res.amount).toBe(1);
    expect(res.pa.payment_code).toBe('H3P9SA');
    expect(res.pa.customer_payment_account).toBe('NKP9SA');
    expect(res.card_number_masked).toContain('0000');

    // Vault write happened with the PAYADVANTAGE source tag
    expect(fs.writeFileSync).toHaveBeenCalled();
    const vaultCall = vi
      .mocked(fs.writeFileSync)
      .mock.calls.find(c => String(c[0]).includes('live_card_vault'));
    expect(vaultCall).toBeTruthy();
    const written = JSON.parse(vaultCall![1] as string);
    expect(written.at(-1).source_plate).toBe('PAYADVANTAGE');
  });

  it('DECLINES failed authorizations', async () => {
    fetchMock.mockImplementation(async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 1800 });
      if (u.endsWith('/v3/payment_authorizations')) return jsonResponse(201, AUTH_DECLINED);
      return jsonResponse(200, { records: [{ Code: 'C1' }] });
    });
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770030000001|12|28|181');
    expect(res.outcome).toBe('DECLINED');
    expect(res.success).toBe(false);
    expect(res.pa.fail_code).toBe('declined');
  });

  it('maps 400 responses to INVALID_CARD', async () => {
    fetchMock.mockImplementation(async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 1800 });
      if (u.endsWith('/v3/payment_authorizations')) {
        return jsonResponse(400, { ErrorCode: 'request_error', Messages: ['CardNumber is invalid.'] });
      }
      return jsonResponse(200, { records: [{ Code: 'C1' }] });
    });
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000009|12|28|181');
    expect(res.outcome).toBe('INVALID_CARD');
    expect(res.details).toContain('CardNumber is invalid.');
  });

  it('creates the card-check customer when the search finds none', async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 1800 });
      if (u.includes('/v3/customers')) {
        if ((init?.method || 'GET') === 'GET') return jsonResponse(200, { records: [] });
        return jsonResponse(201, { Code: 'NEWCST' });
      }
      if (u.endsWith('/v3/payment_authorizations')) {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.customer).toEqual({ code: 'NEWCST' });
        return jsonResponse(201, AUTH_SUCCESS);
      }
      return jsonResponse(404, {});
    });
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181');
    expect(res.outcome).toBe('APPROVED');
    expect(calls.some(c => c.startsWith('POST') && c.includes('/v3/customers'))).toBe(true);
  });

  it('re-authenticates once on 401 and retries the authorization', async () => {
    let authCalls = 0;
    fetchMock.mockImplementation(async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'fresh-tok', expires_in: 1800 });
      if (u.endsWith('/v3/payment_authorizations')) {
        authCalls++;
        if (authCalls === 1) return jsonResponse(401, { ErrorCode: 'unauthorized' });
        return jsonResponse(201, AUTH_SUCCESS);
      }
      return jsonResponse(200, { records: [{ Code: 'C1' }] });
    });
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181');
    expect(res.outcome).toBe('APPROVED');
    expect(authCalls).toBe(2);
  });

  it('uses verify mode and omits performCapture for $0 amount override', async () => {
    let authBody: any = null;
    fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/v3/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 1800 });
      if (u.endsWith('/v3/payment_authorizations')) {
        authBody = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(201, { Code: 'V1', Status: 'success', Payment: null, CvnCheckResponse: 'matched' });
      }
      return jsonResponse(200, { records: [{ Code: 'C1' }] });
    });
    const res = await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181', { amount: 0 });
    expect(res.outcome).toBe('APPROVED');
    expect(res.check_mode).toBe('verify');
    expect(res.amount).toBe(0);
    expect(authBody.amount).toBe(0);
    expect(authBody.performCapture).toBeUndefined();
    expect(authBody.verifyCard).toBe(true);
  });

  it('sends 4-digit expiry years and the CVN to the API', async () => {
    let authBody: any = null;
    fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/v3/payment_authorizations')) {
        authBody = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(201, AUTH_SUCCESS);
      }
      return jsonResponse(200, { access_token: 'tok', records: [{ Code: 'C1' }] });
    });
    await pa.checkCardWithPayAdvantage('Harry Anderson|4631770080000000|12|28|181');
    expect(authBody.creditCard.expiryMonth).toBe(12);
    expect(authBody.creditCard.expiryYear).toBe(2028);
    expect(authBody.cvn).toBe('181');
    expect(authBody.creditCard.cardholder).toEqual({ firstName: 'Harry', lastName: 'Anderson' });
  });
});

describe('appendDeadCard', () => {
  it('appends dead cards to the ppsr dead list in pan|mm|yy|cvv form', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const added = pa.appendDeadCard({
      card_number: '4631770030000001',
      expiry_month: '12',
      expiry_year: '28',
      cvv: '181',
      cardholder_name: 'Harry Anderson',
    });
    expect(added).toBe(true);
    const call = vi.mocked(fs.appendFileSync).mock.calls.find(c => String(c[0]).includes('input_cards.txt'));
    expect(call).toBeTruthy();
    expect(call![1]).toBe('4631770030000001|12|28|181\n');
  });

  it('skips cards already on the dead list', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('4631770030000001|12|28|181\n');
    const added = pa.appendDeadCard({
      card_number: '4631770030000001',
      expiry_month: '12',
      expiry_year: '28',
      cvv: '181',
      cardholder_name: 'Harry Anderson',
    });
    expect(added).toBe(false);
    expect(fs.appendFileSync).not.toHaveBeenCalled();
  });
});

describe('recordLiveCard', () => {
  it('appends approved cards to the shared vault', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('[]');

    pa.recordLiveCard({
      card_number: '4631770080000000',
      expiry_month: '12',
      expiry_year: '28',
      cvv: '181',
      cardholder_name: 'Harry Anderson',
    });
    expect(fs.writeFileSync).toHaveBeenCalled();
    const vaultCall = vi
      .mocked(fs.writeFileSync)
      .mock.calls.find(c => String(c[0]).includes('live_card_vault'));
    expect(vaultCall).toBeTruthy();
    const written = JSON.parse(vaultCall![1] as string);
    expect(written).toHaveLength(1);
    expect(written[0].card_last4).toBe('0000');
    expect(written[0].source_plate).toBe('PAYADVANTAGE');
  });

  it('skips cards already present in the vault', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify([{ card_number: '4631770080000000', card_last4: '0000' }])
    );
    pa.recordLiveCard({
      card_number: '4631770080000000',
      expiry_month: '12',
      expiry_year: '28',
      cvv: '181',
      cardholder_name: 'Harry Anderson',
    });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });
});




