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


