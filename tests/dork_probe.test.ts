import { describe, it, expect, vi } from 'vitest';
import {
  MAX_PROBES_PER_DORK,
  PROBE_DEFAULTS,
  detectSignals,
  extractKeywords,
  escapeRegExp,
  keywordPattern,
  scanTextForKeywords,
  probeUrl,
  probeMany,
  sleep,
  type PageProbe,
} from '../src/dork_probe.js';

/** Fake `fetch` response: headers + `.text()` only (readCapped's fallback). */
function fakeResponse(body: string, init: { status?: number; contentType?: string } = {}) {
  return {
    status: init.status ?? 200,
    headers: new Headers({ 'content-type': init.contentType ?? 'text/html; charset=utf-8' }),
    text: async () => body,
  } as unknown as Response;
}

describe('extractKeywords', () => {
  it('splits on commas, semicolons, pipes and newlines', () => {
    expect(extractKeywords('password, invoice; AKIA|passport\nlicence')).toEqual([
      'password',
      'invoice',
      'AKIA',
      'passport',
      'licence',
    ]);
  });

  it('trims quotes, collapses whitespace and de-duplicates case-insensitively', () => {
    expect(extractKeywords('  "DB_PASSWORD"  , db_password ,\'AKIA\' ')).toEqual(['DB_PASSWORD', 'AKIA']);
  });

  it('accepts arrays and objects from the API payload', () => {
    expect(extractKeywords(['invoice 2024', 'SQL Dump'])).toEqual(['invoice 2024', 'SQL Dump']);
    expect(extractKeywords({ keywords: 'passport, licence' })).toEqual(['passport', 'licence']);
    expect(extractKeywords(null)).toEqual([]);
    expect(extractKeywords('')).toEqual([]);
  });

  it('caps the list and each keyword length', () => {
    const many = Array.from({ length: 20 }, (_, i) => `kw${i}`).join(',');
    expect(extractKeywords(many, 3)).toHaveLength(3);
    expect(extractKeywords('x'.repeat(200))[0]).toHaveLength(PROBE_DEFAULTS.maxKeywordLength);
  });
});

describe('escapeRegExp / keywordPattern', () => {
  it('escapes regex metacharacters', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
  });

  it('respects word boundaries so "key" does not match "keyboard"', () => {
    expect(keywordPattern('key').test('keyboard')).toBe(false);
    expect(keywordPattern('key').test('api key: 123')).toBe(true);
  });

  it('keeps literal meaning for punctuation-led keywords', () => {
    expect(keywordPattern('.env').test('open /.env now')).toBe(true);
  });
});

describe('scanTextForKeywords', () => {
  it('reports which keywords appear and captures excerpts', () => {
    const filler = 'y'.repeat(200);
    const text = `DB_PASSWORD=hunter2\n${filler}\nAKIAIOSFODNN7EXAMPLE`;
    const scanned = scanTextForKeywords(text, ['DB_PASSWORD', 'AKIAIOSFODNN7EXAMPLE', 'nope']);
    expect(scanned.keywords).toEqual(['DB_PASSWORD', 'AKIAIOSFODNN7EXAMPLE']);
    expect(scanned.evidence).toHaveLength(2);
    expect(scanned.evidence[0]).toContain('DB_PASSWORD=hunter2');
    expect(scanned.evidence[1]).toContain('AKIAIOSFODNN7EXAMPLE');
  });

  it('collapses duplicate excerpts from a short body', () => {
    const scanned = scanTextForKeywords('DB_PASSWORD=x AKIAIOSFODNN7EXAMPLE', [
      'DB_PASSWORD',
      'AKIAIOSFODNN7EXAMPLE',
    ]);
    expect(scanned.keywords).toHaveLength(2);
    expect(scanned.evidence).toHaveLength(1);
  });

  it('requires a full token: a prefix of a longer key does not match', () => {
    expect(scanTextForKeywords('AKIAIOSFODNN7EXAMPLE', ['AKIA']).keywords).toEqual([]);
  });

  it('does not match a keyword inside a longer token', () => {
    expect(scanTextForKeywords('db_password_hash=abc', ['db_password']).keywords).toEqual([]);
  });

  it('is empty for blank input', () => {
    expect(scanTextForKeywords('', ['key'])).toEqual({ keywords: [], evidence: [] });
    expect(scanTextForKeywords('body', [])).toEqual({ keywords: [], evidence: [] });
  });

  it('caps the number of excerpts', () => {
    const text = Array.from({ length: 20 }, (_, i) => `secret-${i} value`).join('\n');
    expect(scanTextForKeywords(text, ['secret']).evidence.length).toBeLessThanOrEqual(
      PROBE_DEFAULTS.maxEvidence
    );
  });
});

describe('detectSignals / MAX_PROBES_PER_DORK / sleep', () => {
  it('ranks the strongest leak signal first', () => {
    const signals = detectSignals('BEGIN RSA PRIVATE KEY ... password=abc');
    expect(signals[0].label).toBe('private key block');
    expect(signals.map((s) => s.label)).toContain('secret/password token');
  });

  it('returns no signals for a clean page', () => {
    expect(detectSignals('about us page')).toEqual([]);
  });

  it('caps per-dork probing well below the batch default', () => {
    expect(MAX_PROBES_PER_DORK).toBeGreaterThan(0);
    expect(MAX_PROBES_PER_DORK).toBeLessThanOrEqual(PROBE_DEFAULTS.limit);
  });

  it('sleep resolves after the delay', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});

describe('probeUrl', () => {
  it('reads the body, matches keywords and records byte counts', async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse('<html>DB_PASSWORD=hunter2</html>', { contentType: 'text/html' })
    );

    const probe = await probeUrl('https://example.com/.env', {
      keywords: ['DB_PASSWORD'],
      fetchImpl: fetchImpl as any,
    });

    expect(probe.ok).toBe(true);
    expect(probe.status).toBe(200);
    expect(probe.bytes).toBeGreaterThan(0);
    expect(probe.keywords).toEqual(['DB_PASSWORD']);
    expect(probe.evidence[0]).toContain('DB_PASSWORD');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('treats a binary content type as skipped, not failed', async () => {
    const probe = await probeUrl('https://example.com/logo.png', {
      fetchImpl: (async () => fakeResponse('binary', { contentType: 'image/png' })) as any,
    });
    expect(probe.ok).toBe(true);
    expect(probe.error).toBe('binary body skipped');
    expect(probe.text).toBe('');
  });

  it('still reads a textual extension the server mislabels as binary', async () => {
    const probe = await probeUrl('https://example.com/.env', {
      keywords: ['DB_PASSWORD'],
      fetchImpl: (async () => fakeResponse('DB_PASSWORD=hunter2', { contentType: 'application/octet-stream' })) as any,
    });
    expect(probe.ok).toBe(true);
    expect(probe.error).toBeUndefined();
    expect(probe.keywords).toEqual(['DB_PASSWORD']);
  });

  it('never throws — a dead URL is a probe with an error', async () => {
    const probe = await probeUrl('https://example.com/x', {
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as any,
    });
    expect(probe.ok).toBe(false);
    expect(probe.error).toContain('ECONNREFUSED');
  });

  it('stops immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => fakeResponse('unused'));

    const probe = await probeUrl('https://example.com/x', {
      fetchImpl: fetchImpl as any,
      signal: controller.signal,
    });

    expect(probe.ok).toBe(false);
    expect(probe.error).toBe('aborted');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects URLs that are not http(s)', async () => {
    expect((await probeUrl('javascript:alert(1)')).error).toBe('unsupported scheme javascript:');
    expect((await probeUrl('not a url')).error).toBe('invalid URL');
  });
});

describe('probeMany', () => {
  const stub = (url: string, overrides: Partial<PageProbe> = {}): PageProbe => ({
    url,
    ok: true,
    status: 200,
    bytes: 10,
    contentType: 'text/html',
    truncated: false,
    text: 'body',
    keywords: [],
    evidence: [],
    elapsedMs: 1,
    ...overrides,
  });

  it('de-duplicates, caps at the limit and keeps input order', async () => {
    const prober = vi.fn(async (url: string, opts: any) => stub(url, { keywords: opts.keywords || [] }));

    const probes = await probeMany(
      ['https://a.test/1', 'https://a.test/1', 'https://a.test/2', 'https://a.test/3'],
      { prober: prober as any, limit: 2, concurrency: 2, keywords: ['token'] }
    );

    expect(probes.map((p) => p.url)).toEqual(['https://a.test/1', 'https://a.test/2']);
    expect(prober).toHaveBeenCalledTimes(2);
    expect(probes[0].keywords).toEqual(['token']);
  });

  it('returns an empty list without input', async () => {
    expect(await probeMany([])).toEqual([]);
  });

  it('stops fanning out when the batch signal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    const prober = vi.fn(async (url: string) => stub(url));

    expect(await probeMany(['https://a.test/1'], { prober: prober as any, signal: controller.signal })).toEqual([]);
    expect(prober).not.toHaveBeenCalled();
  });
});
