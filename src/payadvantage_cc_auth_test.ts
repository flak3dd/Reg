/**
 * Pay Advantage CC Auth API Test — standalone script.
 *
 * Tests the v3/payment_authorizations POST endpoint directly with the
 * payload from the integration spec:
 *
 *   POST https://api.payadvantage.com.au/v3/payment_authorizations
 *   {
 *     "Customer": { "Code": "4E20A1" },
 *     "Description": "testing",
 *     "ExternalID": "YOUR_ID",
 *     "Amount": 123.45,
 *     "OnchargeFees": true,
 *     "CreditCard": {
 *       "CardNumber": "4200000000000000",
 *       "ExpiryMonth": 12,
 *       "ExpiryYear": 2030,
 *       "Cardholder": { "FirstName": "John", "LastName": "Smith" }
 *     },
 *     "CVN": "123"
 *   }
 *
 * Usage: npx tsx src/payadvantage_cc_auth_test.ts
 */

import 'dotenv/config';

function apiBase(): string {
  if (process.env.PAYADVANTAGE_API_BASE) {
    return process.env.PAYADVANTAGE_API_BASE.replace(/\/+$/, '');
  }
  const username = process.env.PAYADVANTAGE_USERNAME || '';
  return username.startsWith('test_')
    ? 'https://api.test.payadvantage.com.au'
    : 'https://api.payadvantage.com.au';
}

function log(msg: string, level: 'info' | 'success' | 'warning' | 'error' = 'info') {
  const ts = new Date().toISOString();
  const icon = level === 'success' ? '✓' : level === 'warning' ? '⚠' : level === 'error' ? '✗' : '•';
  console.log(`[${ts}] ${icon} [PA-CC-AUTH-TEST] ${msg}`);
}

async function getToken(): Promise<string> {
  log(`Authenticating against ${apiBase()}`);
  const res = await fetch(`${apiBase()}/v3/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'password',
      username: process.env.PAYADVANTAGE_USERNAME,
      password: process.env.PAYADVANTAGE_PASSWORD,
    }),
  });
  const body = await res.json();
  if (res.status !== 200 || !body.access_token) {
    throw new Error(`Auth failed (HTTP ${res.status}): ${JSON.stringify(body)}`);
  }
  log('Token acquired', 'success');
  return body.access_token;
}

interface CardAuthRequest {
  Customer: { Code: string };
  Description: string;
  ExternalID: string;
  Amount: number;
  OnchargeFees: boolean;
  CreditCard: {
    CardNumber: string;
    ExpiryMonth: number;
    ExpiryYear: number;
    Cardholder: { FirstName: string; LastName: string };
  };
  CVN: string;
}

// ── Customer resolution fallback ─────────────────────────────────────────────────

/**
 * If the payload's Customer.Code does not exist in this account (HTTP 404
 * "Customer not found."), fall back to the dedicated card-check customer:
 * search by ExternalID, create it when missing. Mirrors ensurePaCustomer()
 * in payadvantage_checkout.ts.
 */
async function resolveFallbackCustomer(token: string): Promise<string> {
  const externalId = process.env.PAYADVANTAGE_CUSTOMER_EXTERNAL_ID || 'PA-CC-AUTH-TEST';
  log(`Customer not found — resolving fallback customer (ExternalID: ${externalId})`, 'warning');

  const searchRes = await fetch(`${apiBase()}/v3/customers?externalid=${encodeURIComponent(externalId)}&per_page=1`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const searchBody = await searchRes.json();
  const records = searchBody?.Records ?? searchBody?.records;
  if (Array.isArray(records) && records.length > 0) {
    const code = records[0].Code ?? records[0].code;
    log(`Found existing fallback customer: ${code}`, 'success');
    return code;
  }

  const createRes = await fetch(`${apiBase()}/v3/customers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      IsConsumer: true,
      SendDirectDebitErrorEmails: false,
      SendPaymentReceiptEmails: false,
      FirstName: 'John',
      LastName: 'Smith',
      Email: 'cc-authtest@regoops.local',
      ExternalID: externalId,
    }),
  });
  const createBody = await createRes.json();
  const code = createBody?.Code ?? createBody?.code;
  if (createRes.status !== 201 || !code) {
    throw new Error(`Failed to create fallback customer (HTTP ${createRes.status}): ${JSON.stringify(createBody)}`);
  }
  log(`Created fallback customer: ${code}`, 'success');
  return code;
}

async function runCardAuth(token: string, request: CardAuthRequest) {
  log('POST /v3/payment_authorizations');
  const res = await fetch(`${apiBase()}/v3/payment_authorizations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(request, null, 2),
  });
  const bodyText = await res.text();
  const parsed = bodyText ? (() => { try { return JSON.parse(bodyText); } catch { return { raw: bodyText }; } })() : null;

  log(`Response: HTTP ${res.status}`, res.status === 201 ? 'success' : 'warning');
  log(`Payload sent:\n${JSON.stringify(request, null, 2)}`);
  log(`Raw response:\n${bodyText}`);

  if (parsed && typeof parsed === 'object' && !('raw' in parsed)) {
    log(`Parsed response:\n${JSON.stringify(parsed, null, 2)}`);
  }

  if (res.status === 201) {
    const status = parsed?.Status ?? parsed?.status;
    const paymentStatus = parsed?.Payment?.Status ?? parsed?.payment?.status;
    const failReason = parsed?.Payment?.FailReason ?? parsed?.payment?.failReason ?? parsed?.FailReason;
    if (status === 'success' && paymentStatus !== 'failed') {
      log(`✓ AUTHORIZED — $${parsed?.AmountAuthorized ?? request.Amount?.toFixed(2)} captured`, 'success');
      log(`  Authorization code: ${parsed?.Code}`);
      log(`  Payment code: ${parsed?.Payment?.Code ?? parsed?.payment?.Code}`);
      log(`  CVN check: ${parsed?.CvnCheckResponse ?? parsed?.cvnCheckResponse}`);
    } else {
      log(`✗ DECLINED — ${failReason ?? 'Unknown reason'}`, 'error');
      log(`  Authorization code: ${parsed?.Code}`);
      log(`  Payment code: ${parsed?.Payment?.Code ?? parsed?.payment?.Code}`);
    }
  } else if (res.status === 400) {
    log(`⚠ INVALID CARD / REQUEST ERROR`, 'warning');
    log(`  Error details: ${JSON.stringify(parsed)}`);
  } else if (res.status === 404) {
    log(`⚠ NOT FOUND (HTTP 404)`, 'warning');
    log(`  Error details: ${JSON.stringify(parsed)}`);
  } else if (res.status === 401) {
    log(`⚠ UNAUTHORIZED — token may need refreshing`, 'warning');
  } else {
    log(`⚠ UNEXPECTED RESPONSE (HTTP ${res.status})`, 'warning');
  }

  return { status: res.status, body: parsed };
}

/** Run the authorization; on "Customer not found" retry once with a resolved customer. */
async function runCardAuthWithFallback(token: string, request: CardAuthRequest) {
  const first = await runCardAuth(token, request);
  const isCustomerNotFound =
    first.status === 404 &&
    /customer not found/i.test(JSON.stringify(first.body ?? {}));
  if (!isCustomerNotFound) return first;

  log('Retrying with a resolved customer...', 'warning');
  const code = await resolveFallbackCustomer(token);
  return runCardAuth(token, { ...request, Customer: { Code: code } });
}

async function main() {
  log('═══════════════════════════════════════════════════════');
  log('Pay Advantage CC Auth API Test');
  log(`Target: ${apiBase()}`);
  log(`Amount: 123.45 AUD (charge mode)`);
  log('═══════════════════════════════════════════════════════');

  if (!process.env.PAYADVANTAGE_USERNAME || !process.env.PAYADVANTAGE_PASSWORD) {
    log('ERROR: PAYADVANTAGE_USERNAME and PAYADVANTAGE_PASSWORD must be set', 'error');
    log('See .env.example for the required variables.', 'warning');
    process.exit(1);
  }

  const token = await getToken();

  const request: CardAuthRequest = {
    Customer: { Code: '4E20A1' },
    Description: 'testing',
    ExternalID: 'YOUR_ID',
    Amount: 123.45,
    OnchargeFees: true,
    CreditCard: {
      CardNumber: '4200000000000000',
      ExpiryMonth: 12,
      ExpiryYear: 2030,
      Cardholder: { FirstName: 'John', LastName: 'Smith' },
    },
    CVN: '123',
  };

  log('');
  log('Sending authorization request...');
  log('');

  try {
    await runCardAuthWithFallback(token, request);
  } catch (err: any) {
    log(`Request failed: ${err?.message || err}`, 'error');
    process.exit(1);
  }

  log('');
  log('═══════════════════════════════════════════════════════');
  log('Test complete.');
  log('═══════════════════════════════════════════════════════');
}

main().catch(err => {
  log(`Fatal: ${err?.message || err}`, 'error');
  process.exit(1);
});
