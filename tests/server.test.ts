import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import {
  app,
  parseCookies,
  generateToken,
  isAuthenticated,
  setAuthCookie,
  clearAuthCookie,
  sessions,
} from '../src/server.js';

describe('server.ts', () => {
  beforeEach(() => {
    sessions.clear();
  });

  describe('parseCookies', () => {
    it('returns an empty object for an undefined header', () => {
      expect(parseCookies(undefined)).toEqual({});
    });

    it('parses a single cookie', () => {
      expect(parseCookies('session=abc')).toEqual({ session: 'abc' });
    });

    it('parses multiple cookies', () => {
      expect(parseCookies('a=1; b=2; c=3')).toEqual({ a: '1', b: '2', c: '3' });
    });

    it('preserves values that contain equals signs', () => {
      expect(parseCookies('token=abc=def')).toEqual({ token: 'abc=def' });
    });

    it('trims whitespace around each cookie but preserves inner spaces', () => {
      expect(parseCookies(' a = 1 ; b = 2 ')).toEqual({ 'a ': ' 1', 'b ': ' 2' });
    });
  });

  describe('generateToken', () => {
    it('returns a UUID string', () => {
      const token = generateToken();
      expect(typeof token).toBe('string');
      expect(token).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
    });
  });

  describe('isAuthenticated', () => {
    it('returns false when no cookie header is present', () => {
      const req = { headers: {} } as any;
      expect(isAuthenticated(req)).toBe(false);
    });

    it('returns false for an unknown session token', () => {
      const req = { headers: { cookie: 'autonomai_session=unknown' } } as any;
      expect(isAuthenticated(req)).toBe(false);
    });

    it('returns true for a known session token', () => {
      const token = generateToken();
      sessions.add(token);
      const req = { headers: { cookie: `autonomai_session=${token}` } } as any;
      expect(isAuthenticated(req)).toBe(true);
    });
  });

  describe('setAuthCookie', () => {
    it('sets the auth cookie with the correct name and token', () => {
      const res = { setHeader: vi.fn() } as any;
      setAuthCookie(res, 'token123');
      expect(res.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        expect.stringContaining('autonomai_session=token123')
      );
    });

    it('sets a long Max-Age for the auth cookie', () => {
      const res = { setHeader: vi.fn() } as any;
      setAuthCookie(res, 'token123');
      expect(res.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        expect.stringContaining('Max-Age=604800')
      );
    });
  });

  describe('clearAuthCookie', () => {
    it('sets the auth cookie with Max-Age=0', () => {
      const res = { setHeader: vi.fn() } as any;
      clearAuthCookie(res);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        expect.stringContaining('Max-Age=0')
      );
    });
  });

  describe('API endpoints', () => {
    function createTestSession(): string {
      const token = generateToken();
      sessions.add(token);
      return `autonomai_session=${token}`;
    }

    it('POST /api/login succeeds with the default password', async () => {
      const res = await request(app)
        .post('/api/login')
        .send({ password: 'autonomai' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
      expect(res.headers['set-cookie']).toBeDefined();
    });

    it('POST /api/login fails with an invalid password', async () => {
      const res = await request(app)
        .post('/api/login')
        .send({ password: 'wrong' });
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('GET /api/ready returns 200 without authentication', async () => {
      const res = await request(app).get('/api/ready');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ready' });
    });

    it('GET /api/health returns healthy without authentication (probe)', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'healthy' });
    });

    it('GET /api/checkout/status requires authentication', async () => {
      const res = await request(app).get('/api/checkout/status');
      expect(res.status).toBe(401);
    });

    it('GET /api/checkout/status returns JSON when authenticated', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/checkout/status')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('is_running');
      expect(res.body).toHaveProperty('remaining_plates');
    });

    it('GET /screenshots is unauthorized without a session', async () => {
      const res = await request(app).get('/screenshots/');
      expect(res.status).toBe(401);
    });

    it('sets baseline security headers on API responses', async () => {
      const res = await request(app).get('/api/health');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('GET /api/rego/status requires authentication', async () => {
      const res = await request(app).get('/api/rego/status');
      expect(res.status).toBe(401);
    });

    it('GET /api/rego/status returns stage and recent_activity when authenticated', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/rego/status')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('is_running');
      expect(res.body).toHaveProperty('stage');
      expect(res.body).toHaveProperty('recent_activity');
      expect(Array.isArray(res.body.recent_activity)).toBe(true);
    });

    it('GET /api/rego/logs requires authentication', async () => {
      const res = await request(app).get('/api/rego/logs');
      expect(res.status).toBe(401);
    });

    it('GET /api/rego/logs returns logs array when authenticated', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/rego/logs')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('logs');
      expect(Array.isArray(res.body.logs)).toBe(true);
    });

    it('POST /api/logout clears the session cookie', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .post('/api/logout')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.headers['set-cookie']).toBeDefined();
      expect(res.headers['set-cookie'][0]).toContain('Max-Age=0');
    });

    it('rejects login when password is not a string', async () => {
      const res = await request(app)
        .post('/api/login')
        .send({ password: { $ne: null } });
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('GET /api/health/direct-checkout returns 200 without authentication', async () => {
      const res = await request(app).get('/api/health/direct-checkout');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, version: 'direct-checkout-v1' });
    });

    it('GET /api/direct-checkout/targets requires authentication', async () => {
      const res = await request(app).get('/api/direct-checkout/targets');
      expect(res.status).toBe(401);
    });

    it('GET /api/direct-checkout/targets returns top 5 targets when authenticated', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/direct-checkout/targets')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.targets).toHaveLength(5);
      const ids = res.body.targets.map((t: any) => t.id);
      expect(ids).toContain('wa_dot');
      expect(ids).toContain('tricare');
      expect(ids).toContain('stjohn');
      expect(ids).toContain('commbank');
      expect(ids).toContain('restoration');
    });

    it('POST /api/direct-checkout/test-card rejects missing target or card', async () => {
      const cookie = createTestSession();
      const res1 = await request(app)
        .post('/api/direct-checkout/test-card')
        .set('Cookie', cookie)
        .send({});
      expect(res1.status).toBe(400);
      expect(res1.body.error).toBe('target required');

      const res2 = await request(app)
        .post('/api/direct-checkout/test-card')
        .set('Cookie', cookie)
        .send({ target: 'tricare' });
      expect(res2.status).toBe(400);
      expect(res2.body.error).toBe('card required');
    });

    it('GET /api/checkout/history returns checkout history records', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/checkout/history')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      console.log('GET /api/checkout/history count:', res.body.length);
      if (res.body.length > 0) {
        console.log('Sample checkout record:', res.body[res.body.length - 1]);
      }
    });

    it('GET /api/mobile/logs returns logs including checkout', async () => {
      const cookie = createTestSession();
      const res = await request(app)
        .get('/api/mobile/logs?source=checkout')
        .set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('entries');
      console.log('GET /api/mobile/logs?source=checkout count:', res.body.entries.length);
    });
  });
});

describe('AutoDork routes', () => {
  function sessionCookie(): string {
    const token = generateToken();
    sessions.add(token);
    return `autonomai_session=${token}`;
  }

  it('GET /api/dork/status requires authentication', async () => {
    const res = await request(app).get('/api/dork/status');
    expect(res.status).toBe(401);
  });

  it('GET /api/dork/status reports the search backend without secrets', async () => {
    const res = await request(app)
      .get('/api/dork/status')
      .set('Cookie', sessionCookie());
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.search).toHaveProperty('enabled');
    expect(res.body.search).toHaveProperty('backend');
    expect(typeof res.body.concurrency).toBe('number');
    expect(JSON.stringify(res.body)).not.toContain('BRIGHTDATA_ZONE_PASS');
  });

  describe('search credentials routes', () => {
    const CREDS_FILE = path.resolve('data', 'dork_credentials.json');
    const ENV_KEYS = [
      'BRIGHTDATA_API_KEY',
      'BRIGHTDATA_SERP_ZONE',
      'BRIGHTDATA_CUSTOMER',
      'BRIGHTDATA_ZONE',
      'BRIGHTDATA_ZONE_PASS',
    ] as const;
    let savedEnv: Record<string, string | undefined>;
    let savedFile: string | null = null;

    beforeEach(() => {
      savedEnv = {};
      for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
      savedFile = fs.existsSync(CREDS_FILE) ? fs.readFileSync(CREDS_FILE, 'utf-8') : null;
    });
    afterEach(() => {
      for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      // Restore (or remove) the persisted file so real saved credentials survive tests.
      if (savedFile !== null) fs.writeFileSync(CREDS_FILE, savedFile);
      else fs.rmSync(CREDS_FILE, { force: true });
    });

    it('GET /api/dork/credentials requires authentication', async () => {
      const res = await request(app).get('/api/dork/credentials');
      expect(res.status).toBe(401);
    });

    it('GET /api/dork/credentials returns masked secrets only', async () => {
      process.env.BRIGHTDATA_API_KEY = 'secret_key_abcd1234';
      process.env.BRIGHTDATA_CUSTOMER = 'hl_tester';
      process.env.BRIGHTDATA_ZONE = 'scraping_test';
      process.env.BRIGHTDATA_ZONE_PASS = 'zonepass9999';
      const res = await request(app)
        .get('/api/dork/credentials')
        .set('Cookie', sessionCookie());
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.credentials.apiKey).toBe('••••1234');
      expect(res.body.credentials.zonePass).toBe('••••9999');
      expect(res.body.credentials.customer).toBe('hl_tester');
      expect(res.body.credentials.zone).toBe('scraping_test');
      // The full secret must never reach the browser.
      expect(JSON.stringify(res.body)).not.toContain('secret_key_abcd1234');
      expect(JSON.stringify(res.body)).not.toContain('zonepass9999');
      expect(typeof res.body.summary).toBe('string');
    });

    it('POST /api/dork/credentials applies the update live and persists it', async () => {
      const res = await request(app)
        .post('/api/dork/credentials')
        .set('Cookie', sessionCookie())
        .send({ apiKey: 'bd_live_key_9876', serpZone: 'mserp_zone' });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.applied).toContain('API key');
      expect(res.body.applied).toContain('SERP zone');
      expect(res.body.search.backend).toBe('serp');

      // Live in process.env …
      expect(process.env.BRIGHTDATA_API_KEY).toBe('bd_live_key_9876');
      expect(process.env.BRIGHTDATA_SERP_ZONE).toBe('mserp_zone');
      // … and persisted for the next restart.
      const persisted = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf-8'));
      expect(persisted.apiKey).toBe('bd_live_key_9876');
      expect(persisted.serpZone).toBe('mserp_zone');

      // GET now reflects the swap with masked values.
      const get = await request(app)
        .get('/api/dork/credentials')
        .set('Cookie', sessionCookie());
      expect(get.body.credentials.apiKey).toBe('••••9876');
      expect(get.body.credentials.serpZone).toBe('mserp_zone');
    });

    it('POST /api/dork/credentials rejects empty payloads', async () => {
      const res = await request(app)
        .post('/api/dork/credentials')
        .set('Cookie', sessionCookie())
        .send({});
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  it('POST /api/dork/scan validates the payload', async () => {
    const cookie = sessionCookie();
    const missing = await request(app).post('/api/dork/scan').set('Cookie', cookie).send({});
    expect(missing.status).toBe(400);

    const badTarget = await request(app)
      .post('/api/dork/scan')
      .set('Cookie', cookie)
      .send({ target: 'not a domain', dorks: [{ id: 'a', query: 'filetype:env' }] });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body.success).toBe(false);
  });

  it('POST /api/dork/scan still returns a report when the engine is disabled', async () => {
    const previous = process.env.WEB_SEARCH_ENABLED;
    process.env.WEB_SEARCH_ENABLED = '0';
    try {
      const res = await request(app)
        .post('/api/dork/scan')
        .set('Cookie', sessionCookie())
        .send({
          target: 'https://www.example.com/path',
          dorks: [
            { id: 'env_1', title: 'Env files', category: 'Config', severity: 'Critical', query: 'filetype:env' },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.target).toBe('example.com');
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].status).toBe('Error');
      expect(res.body.totals.riskScore).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.WEB_SEARCH_ENABLED;
      else process.env.WEB_SEARCH_ENABLED = previous;
    }
  });

  it('POST /api/dork/scan accepts a keywords-only payload', async () => {
    const previous = process.env.WEB_SEARCH_ENABLED;
    process.env.WEB_SEARCH_ENABLED = '0';
    try {
      const res = await request(app)
        .post('/api/dork/scan')
        .set('Cookie', sessionCookie())
        .send({ target: 'example.com', keywords: 'DB_PASSWORD, invoice 2024', probe: false });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      // One row per keyword — generated server-side, no dorks[] needed.
      expect(res.body.results).toHaveLength(2);
      expect(res.body.results.map((r: any) => r.query)).toEqual([
        'site:example.com "DB_PASSWORD"',
        'site:example.com "invoice 2024"',
      ]);
      expect(res.body.keywords).toEqual(['DB_PASSWORD', 'invoice 2024']);
      expect(res.body.totals.keywordDorks).toBe(2);
      expect(res.body.probe.enabled).toBe(false);
      expect(res.body.totals.probed).toBe(0);
      expect(res.body.totals.contentHits).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.WEB_SEARCH_ENABLED;
      else process.env.WEB_SEARCH_ENABLED = previous;
    }
  });

  it('POST /api/dork/scan rejects a payload with no dorks and no keywords', async () => {
    const res = await request(app)
      .post('/api/dork/scan')
      .set('Cookie', sessionCookie())
      .send({ target: 'example.com', keywords: ' , ; ' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/dorks/);
  });

  it('POST /api/dork/scan accepts auto: true without any dorks', async () => {
    const previous = process.env.WEB_SEARCH_ENABLED;
    process.env.WEB_SEARCH_ENABLED = '0';
    try {
      const res = await request(app)
        .post('/api/dork/scan')
        .set('Cookie', sessionCookie())
        .send({ target: 'example.com', auto: true, autoLimit: 2, retries: 0, probe: false });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.auto).toEqual({ enabled: true, generated: 2 });
      expect(res.body.totals.autoDorks).toBe(2);
      expect(res.body.results.map((r: any) => r.id)).toEqual([
        'auto_subdomains',
        'auto_subdomains_env',
      ]);
      expect(res.body.results[0].query).toBe('site:*.example.com');
      expect(res.body.retries).toEqual({ max: 0, spent: 0 });
      expect(res.body.delta).toHaveProperty('newFindings');
      expect(res.body.delta).toHaveProperty('resolvedFindings');
    } finally {
      if (previous === undefined) delete process.env.WEB_SEARCH_ENABLED;
      else process.env.WEB_SEARCH_ENABLED = previous;
    }
  });

  it('POST /api/dork/scan diffs against the previous scan of the same target', async () => {
    const previous = process.env.WEB_SEARCH_ENABLED;
    process.env.WEB_SEARCH_ENABLED = '0';
    const cookie = sessionCookie();
    const payload = { target: 'example.com', auto: true, autoLimit: 1, retries: 0, probe: false };
    try {
      const first = await request(app).post('/api/dork/scan').set('Cookie', cookie).send(payload);
      expect(first.status).toBe(200);

      const second = await request(app).post('/api/dork/scan').set('Cookie', cookie).send(payload);
      expect(second.body.delta.comparedTo).toBe(first.body.finishedAt);

      // A different target has no baseline — the delta must stay empty.
      const other = await request(app)
        .post('/api/dork/scan')
        .set('Cookie', cookie)
        .send({ target: 'other-example.org', auto: true, autoLimit: 1, retries: 0, probe: false });
      expect(other.body.delta.comparedTo).toBeNull();
      expect(other.body.delta.newFindings).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.WEB_SEARCH_ENABLED;
      else process.env.WEB_SEARCH_ENABLED = previous;
    }
  });

  it('GET /api/dork/history summarises persisted scans', async () => {
    const previous = process.env.WEB_SEARCH_ENABLED;
    process.env.WEB_SEARCH_ENABLED = '0';
    const cookie = sessionCookie();
    try {
      // Guarantee at least one entry.
      await request(app)
        .post('/api/dork/scan')
        .set('Cookie', cookie)
        .send({ target: 'example.com', auto: true, autoLimit: 1, retries: 0, probe: false });

      const res = await request(app).get('/api/dork/history').set('Cookie', cookie);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.history)).toBe(true);
      expect(res.body.count).toBe(res.body.history.length);
      expect(res.body.count).toBeGreaterThan(0);

      const last = res.body.history[res.body.history.length - 1];
      expect(last.target).toBe('example.com');
      expect(typeof last.riskScore).toBe('number');
      expect(typeof last.newFindings).toBe('number');
      expect(typeof last.retried).toBe('number');
    } finally {
      if (previous === undefined) delete process.env.WEB_SEARCH_ENABLED;
      else process.env.WEB_SEARCH_ENABLED = previous;
    }
  });

  it('GET /api/dork/history requires authentication', async () => {
    const res = await request(app).get('/api/dork/history');
    expect(res.status).toBe(401);
  });

  it('GET /api/dork/last-scan returns the persisted report', async () => {
    const res = await request(app)
      .get('/api/dork/last-scan')
      .set('Cookie', sessionCookie());
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body).toHaveProperty('report');
  });
});

