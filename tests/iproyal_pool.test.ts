import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium } from 'playwright-extra';
import {
  hasIPRoyalPool,
  getIPRoyalEndpoints,
  getNextHealthyIPRoyalEndpoint,
  markIPRoyalFailure,
  markIPRoyalSuccess,
  findIPRoyalEndpoint,
  buildIPRoyalConfig,
  getProxyConfigForZone,
  reloadIPRoyalPool,
  IPROYAL_POOL_SIZE,
  setProxyEnabled,
  setProxyHealthFile,
  launchStealthBrowser,
  checkProxyHealth,
  isProxyNetworkError,
} from '../src/browser.js';

const THREE_SEEDS = [
  'a.example.com:1000:userA:passA_session-AAA',
  'b.example.com:2000:userB:passB_session-BBB',
  'c.example.com:3000:userC:passC_session-CCC',
].join('\n');

afterAll(() => {
  // Restore the production pool from env so other test files (or a dev server
  // running against the same repo state) see the real configuration.
  reloadIPRoyalPool(process.env.IPROYAL_ENDPOINTS);
});

describe('IPRoyal pool', () => {
  beforeEach(() => {
    reloadIPRoyalPool(THREE_SEEDS);
  });

  it('parses multiple newline-separated host:port:user:pass seeds', () => {
    expect(hasIPRoyalPool()).toBe(true);
    expect(IPROYAL_POOL_SIZE()).toBe(3);
    const eps = getIPRoyalEndpoints();
    expect(eps.map(e => e.host)).toEqual(['a.example.com', 'b.example.com', 'c.example.com']);
    expect(eps.map(e => e.port)).toEqual(['1000', '2000', '3000']);
  });

  it('keeps distinct sticky sessions that share host/port/username', () => {
    // IPRoyal puts the session id in the password — the old username-only dedupe
    // collapsed the whole pool to 1. This test locks the fix in.
    const sameUser = [
      'geo.iproyal.com:12321:userX:pass_session-AAA',
      'geo.iproyal.com:12321:userX:pass_session-BBB',
    ].join('\n');
    reloadIPRoyalPool(sameUser);
    expect(IPROYAL_POOL_SIZE()).toBe(2);
    expect(new Set(getIPRoyalEndpoints().map(e => e.password)).size).toBe(2);
  });

  it('dedupes truly identical seeds', () => {
    reloadIPRoyalPool(`${THREE_SEEDS}\n${THREE_SEEDS}`);
    expect(IPROYAL_POOL_SIZE()).toBe(3);
  });

  it('ignores malformed seeds (missing password)', () => {
    reloadIPRoyalPool('h:1:u\n\nvalid.host:2:u:p');
    expect(IPROYAL_POOL_SIZE()).toBe(1);
    expect(getIPRoyalEndpoints()[0].host).toBe('valid.host');
  });

  it('returns empty pool for empty/undefined input', () => {
    reloadIPRoyalPool('');
    expect(hasIPRoyalPool()).toBe(false);
    expect(IPROYAL_POOL_SIZE()).toBe(0);
    expect(getNextHealthyIPRoyalEndpoint()).toBeNull();
  });

  it('builds playwright proxy config with http server (HTTP CONNECT)', () => {
    const cfg = buildIPRoyalConfig(getIPRoyalEndpoints()[0]);
    expect(cfg.server).toBe('http://a.example.com:1000');
    expect(cfg.username).toBe('userA');
    expect(cfg.password).toBe('passA_session-AAA');
  });

  it('splits literal \\n sequences from bash-sourced .env files and extracts country', () => {
    const escaped =
      'geo.iproyal.com:12321:user1:pass1_country-us_session-AAA\\n' +
      'geo.iproyal.com:12321:user1:pass1_country-gb_session-BBB';
    reloadIPRoyalPool(escaped);
    expect(IPROYAL_POOL_SIZE()).toBe(2);
    const eps = getIPRoyalEndpoints();
    expect(eps.map(e => e.country)).toEqual(['us', 'gb']);
    expect(eps[0].password).toBe('pass1_country-us_session-AAA');
  });

  it('uses http:// server for Bright Data zones and appends country routing', () => {
    const prevUser = process.env.BRIGHTDATA_USER;
    const prevPass = process.env.BRIGHTDATA_PASS;
    try {
      process.env.BRIGHTDATA_USER = 'brd-user';
      process.env.BRIGHTDATA_PASS = 'brd-pass';
      const auCfg = getProxyConfigForZone('web_unlocker_au');
      const globalCfg = getProxyConfigForZone('web_unlocker');
      expect(auCfg?.server).toMatch(/^http:\/\//);
      expect(auCfg?.username).toBe('brd-user-country-au');
      expect(globalCfg?.server).toMatch(/^http:\/\//);
      expect(globalCfg?.username).toBe('brd-user');
    } finally {
      if (prevUser === undefined) delete process.env.BRIGHTDATA_USER;
      else process.env.BRIGHTDATA_USER = prevUser;
      if (prevPass === undefined) delete process.env.BRIGHTDATA_PASS;
      else process.env.BRIGHTDATA_PASS = prevPass;
    }
  });

  it('launchStealthBrowser visits every endpoint on an even-sized pool without skipping', async () => {
    const fourSeeds = [
      'a.example.com:1000:u:p_session-1',
      'b.example.com:1000:u:p_session-2',
      'c.example.com:1000:u:p_session-3',
      'd.example.com:1000:u:p_session-4',
    ].join('\n');
    reloadIPRoyalPool(fourSeeds);
    setProxyEnabled(true);
    try {
      const picked: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await launchStealthBrowser({ headless: true, proxy: true });
        picked.push(res.proxyId);
      }
      expect(picked).toEqual(['iproyal_1', 'iproyal_2', 'iproyal_3', 'iproyal_4']);
      // Launch alone must not wipe failCount by falsely calling markZoneSuccess
      expect(getIPRoyalEndpoints().every(e => e.lastChecked === 0)).toBe(true);
    } finally {
      setProxyEnabled(false);
    }
  });

  it('checkProxyHealth rejects non-2xx or non-JSON responses', async () => {
    const launchSpy = vi.mocked(chromium.launch);
    launchSpy.mockResolvedValueOnce({
      newContext: vi.fn(async () => ({
        newPage: vi.fn(async () => ({
          goto: vi.fn(async () => ({ status: () => 403 })),
          textContent: vi.fn(async () => '<html>Forbidden</html>'),
        })),
        close: vi.fn(async () => {}),
      })),
      close: vi.fn(async () => {}),
    } as any);

    const res = await checkProxyHealth('iproyal_1');
    expect(res.healthy).toBe(false);
    expect(res.error).toContain('403');
    expect(getIPRoyalEndpoints().find(e => e.id === 'iproyal_1')!.failCount).toBe(1);
  });

  it('persists health snapshots when proxyHealthFile is configured', () => {
    const tmpFile = path.join(os.tmpdir(), `proxy_health_test_${Date.now()}.json`);
    setProxyHealthFile(tmpFile);
    try {
      markIPRoyalSuccess('iproyal_2', 245);
      const written = JSON.parse(fs.readFileSync(tmpFile, 'utf-8'));
      const entry = written.find((z: any) => z.id === 'iproyal_2');
      expect(entry).toBeDefined();
      expect(entry.healthy).toBe(true);
      expect(entry.latency).toBe(245);
    } finally {
      setProxyHealthFile('');
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  });

  it('classifies proxy transport errors via isProxyNetworkError', () => {
    expect(isProxyNetworkError(new Error('net::ERR_PROXY_CONNECTION_FAILED'))).toBe(true);
    expect(isProxyNetworkError('net::ERR_TUNNEL_CONNECTION_FAILED')).toBe(true);
    expect(isProxyNetworkError('407 Proxy Authentication Required')).toBe(true);
    expect(isProxyNetworkError('Selector not found')).toBe(false);
  });

  it('round-robins across healthy endpoints and wraps', () => {
    const picks = [1, 2, 3, 4, 5, 6].map(() => getNextHealthyIPRoyalEndpoint()!.id);
    expect(picks).toEqual(['iproyal_1', 'iproyal_2', 'iproyal_3', 'iproyal_1', 'iproyal_2', 'iproyal_3']);
  });

  it('skips unhealthy endpoints during rotation', () => {
    markIPRoyalFailure('iproyal_1');
    markIPRoyalFailure('iproyal_1');
    markIPRoyalFailure('iproyal_1'); // threshold → unhealthy
    expect(getIPRoyalEndpoints().find(e => e.id === 'iproyal_1')!.healthy).toBe(false);
    const picks = [1, 2, 3].map(() => getNextHealthyIPRoyalEndpoint()!.id);
    expect(picks).toEqual(['iproyal_2', 'iproyal_3', 'iproyal_2']);
  });

  it('resets all endpoints when every one is unhealthy (transient outage recovery)', () => {
    for (let i = 0; i < 3; i++) {
      markIPRoyalFailure('iproyal_1');
      markIPRoyalFailure('iproyal_2');
      markIPRoyalFailure('iproyal_3');
    }
    expect(getIPRoyalEndpoints().every(e => !e.healthy)).toBe(true);
    const e = getNextHealthyIPRoyalEndpoint();
    expect(e).not.toBeNull();
    expect(getIPRoyalEndpoints().every(x => x.healthy)).toBe(true);
  });

  it('markIPRoyalSuccess resets failCount and records latency', () => {
    markIPRoyalFailure('iproyal_2');
    markIPRoyalFailure('iproyal_2');
    markIPRoyalSuccess('iproyal_2', 123);
    const e = getIPRoyalEndpoints().find(x => x.id === 'iproyal_2')!;
    expect(e.healthy).toBe(true);
    expect(e.failCount).toBe(0);
    expect(e.latency).toBe(123);
    expect(e.lastChecked).toBeGreaterThan(0);
  });

  it('findIPRoyalEndpoint resolves by zoneId and returns null for unknown', () => {
    expect(findIPRoyalEndpoint('iproyal_3')?.host).toBe('c.example.com');
    expect(findIPRoyalEndpoint('web_unlocker_au')).toBeNull();
    expect(findIPRoyalEndpoint('nope')).toBeNull();
  });
});
