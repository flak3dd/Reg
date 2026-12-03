import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildSearchUrl,
  decodeRedirectUrl,
  finalizeResults,
  parseSerpPayload,
  parseDdgHtml,
  hostOf,
  normalizeUrlKey,
  webSearch,
  clearWebSearchCache,
  closeWebSearchSession,
  getLastWebSearchError,
  setWebSearchConnector,
  setWebSearchFetch,
  webSearchStatus,
  isWebSearchEnabled,
  isFatalSearchError,
  summarizeSearchError,
  engineLadder,
  buildExtractExpression,
  type RawHit,
} from '../src/web_search.js';

const ENV_KEYS = [
  'BRIGHTDATA_SERP_ZONE',
  'BRIGHTDATA_API_KEY',
  'BRIGHTDATA_BROWSER_WS',
  'BRIGHTDATA_CUSTOMER',
  'BRIGHTDATA_ZONE',
  'BRIGHTDATA_ZONE_PASS',
  'BRIGHTDATA_BROWSER_USER',
  'BRIGHTDATA_BROWSER_PASS',
  'WEB_SEARCH_ENABLED',
  'WEB_SEARCH_ENGINE',
];

const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  clearWebSearchCache();
  setWebSearchConnector(null);
  setWebSearchFetch(null);
});

afterEach(async () => {
  await closeWebSearchSession();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** One realistic `html.duckduckgo.com` result (redirect href + entities). */
function sampleDdgHit(): RawHit {
  return {
    title: 'Exposed env file',
    href: '//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F.env&rut=abc123',
    snippet: 'DB_PASSWORD="secret"',
  };
}

/** Render raw hits as DuckDuckGo static HTML (what html.duckduckgo.com serves). */
function ddgHtmlResponse(hits: RawHit[], status = 200): Response {
  const esc = (s: string) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const blocks = hits
    .map(
      (h) => `
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="${esc(h.href)}">${esc(h.title)}</a>
        </h2>
        <a class="result__snippet" href="${esc(h.href)}">${esc(h.snippet || '')}</a>`
    )
    .join('\n');
  return new Response(`<html><body><div class="results">${blocks}</div></body></html>`, {
    status,
    headers: { 'content-type': 'text/html' },
  });
}

function fakeBrowser(hits: RawHit[], spy?: { goto?: any; newPage?: any }, urlFn?: () => string) {
  const goto = vi.fn(async () => undefined);
  const evaluate = vi.fn(async () => hits);
  const newPage = vi.fn(async () => ({
    goto,
    evaluate,
    url: urlFn || (() => 'https://www.bing.com/search?q=test'),
    waitForSelector: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  }));
  const browser = {
    contexts: () => [{ newPage, pages: () => [] }],
    newContext: async () => ({ newPage, pages: () => [] }),
    close: vi.fn(async () => undefined),
  };
  if (spy) {
    spy.goto = goto;
    spy.newPage = newPage;
  }
  return { browser, goto, evaluate, newPage };
}

describe('buildSearchUrl', () => {
  it('encodes the query and clamps the result count', () => {
    expect(buildSearchUrl('site:example.com "index of /"', 'google', 99)).toContain(
      'https://www.google.com/search?q=site%3Aexample.com%20%22index%20of%20%2F%22&num=20'
    );
    expect(buildSearchUrl('a', 'bing', 5)).toContain('https://www.bing.com/search?q=a&count=5');
    expect(buildSearchUrl('a', 'ddg', 5)).toBe('https://html.duckduckgo.com/html/?q=a');
  });

  it('falls back to the default count for junk input', () => {
    expect(buildSearchUrl('a', 'google', Number.NaN)).toContain('&num=8');
  });
});

describe('decodeRedirectUrl', () => {
  it('decodes a Google /url?q= wrapper', () => {
    expect(decodeRedirectUrl('/url?q=https://example.com/a&sa=U')).toBe('https://example.com/a');
  });

  it('decodes a Google /goto protobuf payload', () => {
    const payload = Buffer.concat([Buffer.from([0x0a, 0x1f]), Buffer.from('https://example.com/goto', 'binary')]);
    const href = `https://www.google.com/goto?url=${payload.toString('base64url')}`;
    expect(decodeRedirectUrl(href)).toBe('https://example.com/goto');
  });

  it('decodes a Bing ck/a a1-base64 wrapper', () => {
    const encoded = Buffer.from('https://example.com/article', 'utf8').toString('base64url');
    expect(decodeRedirectUrl(`https://www.bing.com/ck/a?!&&p=x&u=a1${encoded}&ntb=1`)).toBe(
      'https://example.com/article'
    );
  });

  it('decodes a DuckDuckGo uddg wrapper', () => {
    expect(decodeRedirectUrl('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fddg&rut=1')).toBe(
      'https://example.com/ddg'
    );
  });

  it('passes direct links through untouched', () => {
    expect(decodeRedirectUrl('https://example.com/plain?a=1#frag')).toBe('https://example.com/plain?a=1#frag');
  });

  it('returns an empty string for empty input', () => {
    expect(decodeRedirectUrl('')).toBe('');
  });
});

describe('finalizeResults', () => {
  const raw: RawHit[] = [
    { title: 'One', href: 'https://example.com/a?utm_source=x', snippet: 'first' },
    { title: 'One again', href: 'https://example.com/a', snippet: 'duplicate' },
    { title: 'Engine chrome', href: 'https://www.google.com/aclk?q=1' },
    { title: '   ', href: 'https://example.com/untitled' },
    { title: 'Wrapped', href: '/url?q=https://sub.example.com/b' },
  ];

  it('decodes wrappers, drops chrome/empties and de-duplicates', () => {
    const results = finalizeResults(raw, 'google', 8);
    expect(results.map((r) => r.url)).toEqual([
      'https://example.com/a?utm_source=x',
      'https://sub.example.com/b',
    ]);
    expect(results.map((r) => r.rank)).toEqual([1, 2]);
  });

  it('respects the result cap', () => {
    expect(finalizeResults(raw, 'google', 1)).toHaveLength(1);
  });

  it('returns an empty array for junk input', () => {
    expect(finalizeResults(null as any, 'google')).toEqual([]);
  });
});

describe('hostOf / normalizeUrlKey', () => {
  it('strips www and lower-cases', () => {
    expect(hostOf('https://WWW.Example.COM/x')).toBe('example.com');
    expect(hostOf('not a url')).toBe('');
  });

  it('ignores tracking params and trailing slashes', () => {
    expect(normalizeUrlKey('https://example.com/a/?utm_source=x&id=7')).toBe('example.com/a?id=7');
  });
});

describe('parseSerpPayload', () => {
  it('reads the organic array from a SERP wrapper', () => {
    expect(parseSerpPayload({ organic: [{ title: 't', link: 'https://example.com', description: 'd' }] })).toEqual([
      { title: 't', href: 'https://example.com', snippet: 'd' },
    ]);
  });

  it('accepts a bare array and alternate field names', () => {
    expect(parseSerpPayload([{ name: 'n', url: 'https://example.com', snippet: 's' }])).toEqual([
      { title: 'n', href: 'https://example.com', snippet: 's' },
    ]);
  });

  it('returns an empty list for unexpected payloads', () => {
    expect(parseSerpPayload({ nope: true })).toEqual([]);
    expect(parseSerpPayload(null)).toEqual([]);
  });

  describe('parseDdgHtml', () => {
    it('extracts titles, redirect hrefs and snippets from the static DDG page', () => {
      const html = `
        <html><body><div class="results links_main">
          <h2 class="result__title"><a rel="nofollow" class="result__a"
             href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F.env&amp;rut=abc">Exposed &lt;env&gt; file</a></h2>
          <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">DB_PASSWORD=&quot;secret&quot;</a>
          <h2 class="result__title"><a rel="nofollow" class="result__a"
             href="https://www.example.org/admin/login">Admin &amp; login</a></h2>
          <a class="result__snippet" href="#">Second snippet</a>
        </div></body></html>`;
      const hits = parseDdgHtml(html);
      expect(hits).toHaveLength(2);
      expect(hits[0].title).toBe('Exposed <env> file');
      expect(hits[0].href).toContain('uddg=https%3A%2F%2Fexample.com%2F.env');
      expect(hits[0].snippet).toBe('DB_PASSWORD="secret"');
      expect(hits[1].title).toBe('Admin & login');
      // finalizeResults unwraps the redirect + deduplicates through the normal path
      const final = finalizeResults(hits, 'ddg', 10);
      expect(final[0].url).toBe('https://example.com/.env');
      expect(final[1].url).toBe('https://www.example.org/admin/login');
    });

    it('returns an empty list for captcha/empty pages', () => {
      expect(parseDdgHtml('<html><body>If this persists, please let us know</body></html>')).toEqual([]);
      expect(parseDdgHtml('')).toEqual([]);
    });
  });
});

describe('webSearch', () => {
  it('falls back to keyless direct DuckDuckGo when nothing is configured', async () => {
    expect(isWebSearchEnabled()).toBe(true); // direct fallback needs no credentials
    const fetchMock = vi.fn(async () => ddgHtmlResponse([sampleDdgHit()]));
    setWebSearchFetch(fetchMock as any);

    const resp = await webSearch('site:example.com admin');
    expect(resp?.backend).toBe('direct');
    expect(resp?.engine).toBe('ddg');
    expect(resp?.results[0].url).toBe('https://example.com/.env');
    expect(String(fetchMock.mock.calls[0][0])).toContain('html.duckduckgo.com/html/?q=');
    expect(webSearchStatus().backend).toBeNull();
  });

  it('returns null with a reason when web search is explicitly disabled', async () => {
    process.env.WEB_SEARCH_ENABLED = '0';
    expect(isWebSearchEnabled()).toBe(false);
    expect(await webSearch('site:example.com admin')).toBeNull();
    expect(getLastWebSearchError()).toMatch(/disabled or unconfigured/);
  });

  it('uses the SERP backend and caches the response', async () => {
    process.env.BRIGHTDATA_SERP_ZONE = 'serp_zone';
    process.env.BRIGHTDATA_API_KEY = 'key';
    const fetchMock = vi.fn(async () =>
      jsonResponse({ organic: [{ title: 'Exposed env', link: 'https://example.com/.env', description: 'DB_PASSWORD=1' }] })
    );
    setWebSearchFetch(fetchMock as any);

    const first = await webSearch('site:example.com filetype:env');
    expect(first?.backend).toBe('serp');
    expect(first?.cached).toBe(false);
    expect(first?.results).toHaveLength(1);
    expect(first?.text).toContain('DB_PASSWORD');

    const second = await webSearch('site:example.com filetype:env');
    expect(second?.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the Scraping Browser backend and pools the page', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pass@brd.superproxy.io:9222';
    const spy: { goto?: any; newPage?: any } = {};
    const { browser, goto } = fakeBrowser(
      [{ title: 'Index of /', href: 'https://example.com/files/', snippet: 'index of /' }],
      spy
    );
    setWebSearchConnector(async () => browser as any);

    const first = await webSearch('site:example.com intitle:"index of"');
    expect(first?.backend).toBe('browser');
    expect(first?.results[0].url).toBe('https://example.com/files/');
    expect(goto).toHaveBeenCalledTimes(1);
    expect(String(goto.mock.calls[0][0])).toContain('bing.com/search?q=');

    await webSearch('site:example.com filetype:sql');
    expect(spy.newPage).toHaveBeenCalledTimes(1); // same pooled page reused
  });

  it('dedupes the same failure from both engines and redacts the CDP URL', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pw@brd.superproxy.io:9222';
    setWebSearchConnector(async () => {
      throw new Error(
        'browserType.connectOverCDP: WebSocket error: wss://user:pw@brd.superproxy.io:9222/ 403 Auth Failed (customer_suspended)\nAccount is suspended'
      );
    });
    // Keep the direct fallback deterministic — it fails too, so the recorded
    // error carries the (deduped, redacted) browser cause plus its own line.
    setWebSearchFetch((async () => {
      throw new Error('Direct DDG HTTP 429');
    }) as any);

    expect(await webSearch('site:example.com filetype:env')).toBeNull();
    const error = getLastWebSearchError() || '';
    // One sentence, not one per engine … and no proxy password in it.
    expect(error).toContain('browser/bing: 403 Auth Failed (customer_suspended)');
    expect(error).toContain('direct/ddg: Direct DDG HTTP 429');
    expect(error).not.toContain('pw');
    expect(error).not.toMatch(/customer_suspended.*customer_suspended/);
  });

  it('rescues a suspended Bright Data account via the direct DuckDuckGo fallback', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pw@brd.superproxy.io:9222';
    setWebSearchConnector(async () => {
      throw new Error('403 Auth Failed (customer_suspended)');
    });
    setWebSearchFetch((async () => ddgHtmlResponse([sampleDdgHit()])) as any);

    const resp = await webSearch('site:example.com filetype:env');
    expect(resp).not.toBeNull();
    expect(resp?.backend).toBe('direct');
    expect(resp?.engine).toBe('ddg');
    expect(resp?.results[0].url).toBe('https://example.com/.env');
    expect(getLastWebSearchError()).toBeNull();
  });

  it('records the failure reason and returns null when the backend dies', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pass@brd.superproxy.io:9222';
    setWebSearchConnector(async () => {
      throw new Error('CDP handshake failed');
    });
    setWebSearchFetch((async () => {
      throw new Error('Direct DDG HTTP 500');
    }) as any);

    expect(await webSearch('site:example.com x')).toBeNull();
    expect(getLastWebSearchError()).toMatch(/CDP handshake failed/);
  });

  it('treats an empty result set as a valid (cached) answer', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pass@brd.superproxy.io:9222';
    const { browser, goto } = fakeBrowser([]);
    setWebSearchConnector(async () => browser as any);

    const first = await webSearch('site:example.com nothing-indexed');
    expect(first).not.toBeNull();
    expect(first?.results).toEqual([]);
    expect(first?.engine).toBe('bing');
    expect(getLastWebSearchError()).toBeNull();
    const navigations = goto.mock.calls.length;
    expect(navigations).toBeGreaterThan(0);

    const second = await webSearch('site:example.com nothing-indexed');
    expect(second?.cached).toBe(true);
    expect(goto.mock.calls.length).toBe(navigations);
  });

  it('walks the engine ladder when Google serves a captcha', async () => {
    process.env.BRIGHTDATA_BROWSER_WS = 'wss://user:pass@brd.superproxy.io:9222';
    process.env.WEB_SEARCH_ENGINE = 'google';
    const { browser, goto } = fakeBrowser(
      [],
      undefined,
      () => 'https://www.google.com/sorry/index?continue=https://www.google.com/search'
    );
    setWebSearchConnector(async () => browser as any);
    // Direct fallback must fail too so the null/error assertions are stable.
    setWebSearchFetch((async () => {
      throw new Error('Direct DDG HTTP 429');
    }) as any);

    expect(await webSearch('site:example.com filetype:env')).toBeNull();
    expect(goto).toHaveBeenCalledTimes(2); // google, then the bing fallback
    expect(getLastWebSearchError()).toMatch(/captcha/);
  });
});

describe('isFatalSearchError / summarizeSearchError', () => {
  it('flags a suspended Bright Data account', () => {
    expect(isFatalSearchError('403 Auth Failed (customer_suspended)')).toBe(true);
    expect(isFatalSearchError('Account is suspended')).toBe(true);
    expect(isFatalSearchError('SERP HTTP 401 unauthorized')).toBe(true);
    expect(isFatalSearchError('zone abc not found')).toBe(true);
  });

  it('leaves transient failures inside the retry budget', () => {
    expect(isFatalSearchError('net::ERR_TIMED_OUT')).toBe(false);
    expect(isFatalSearchError('SERP HTTP 429')).toBe(false);
    expect(isFatalSearchError('SERP HTTP 407')).toBe(false);
    expect(isFatalSearchError('')).toBe(false);
  });

  it('collapses a Playwright stack into one readable line', () => {
    const raw = [
      'browser/bing: browserType.connectOverCDP: WebSocket error: wss://brd-customer-hl_x-zone-z:pw@brd.superproxy.io:9222/ 403 Auth Failed (customer_suspended)',
      '\u001b[2m  - <ws connecting> wss://brd.superproxy.io:9222/\u001b[22m',
      '\u001b[2m  - <ws unexpected response> 403 Auth Failed (customer_suspended)\u001b[22m',
      'Account is suspended',
      'Call log:',
    ].join('\n');

    const summary = summarizeSearchError(raw);
    expect(summary).not.toContain('\n');
    expect(summary).toBe('403 Auth Failed (customer_suspended)');
    // The CDP URL carries the zone password — never show it in the dashboard.
    expect(summary).not.toContain('pw@');
    expect(summary).not.toContain('\u001b[');
    expect(summarizeSearchError('x'.repeat(400)).length).toBe(240);
    expect(summarizeSearchError('')).toBe('');
  });
});

describe('engineLadder / buildExtractExpression', () => {
  it('adds exactly one fallback engine', () => {
    expect(engineLadder('google')).toEqual(['google', 'bing']);
    expect(engineLadder('bing')).toEqual(['bing', 'google']);
    expect(engineLadder('ddg')).toEqual(['ddg', 'bing']);
  });

  it('inlines the engine into the page expression without transpiler helpers', () => {
    const expression = buildExtractExpression('bing');
    expect(expression).toContain('"bing"');
    expect(expression).toContain('li.b_algo');
    expect(expression).not.toContain('__name');
  });
});
