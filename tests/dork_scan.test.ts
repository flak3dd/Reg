import { describe, it, expect, vi } from 'vitest';
import {
  normalizeTarget,
  normalizeSeverity,
  buildDorkQuery,
  filetypeOf,
  sanitizeDorks,
  detectSignals,
  isRelevantHost,
  allowsForeignHosts,
  scoreFindings,
  evaluateDork,
  applyProbes,
  buildKeywordDorks,
  keywordHitsInResult,
  keywordSlug,
  KEYWORD_CATEGORY,
  AUTO_CATEGORY,
  MAX_AUTO_DORKS,
  wildcardScope,
  buildAutoDorks,
  emptyDelta,
  diffScanReports,
  computeRiskScore,
  rollUpHosts,
  summarizeScan,
  runDorkScan,
  defaultConcurrency,
  type DorkResult,
  type DorkScanReport,
  type DorkTemplate,
} from '../src/dork_scan.js';
import type { PageProbe } from '../src/dork_probe.js';
import type { WebSearchResponse, WebSearchResult } from '../src/web_search.js';

const TEMPLATE: DorkTemplate = {
  id: 'env_1',
  title: 'Env Configuration Files',
  category: 'Configuration Files',
  severity: 'Critical',
  query: 'filetype:env "DB_PASSWORD"',
};

function hit(overrides: Partial<WebSearchResult> = {}): WebSearchResult {
  return {
    rank: 1,
    title: 'Exposed .env',
    url: 'https://www.example.com/.env',
    snippet: 'DB_PASSWORD=hunter2 DB_HOST=localhost',
    ...overrides,
  };
}

function response(results: WebSearchResult[]): WebSearchResponse {
  return {
    query: 'q',
    engine: 'google',
    backend: 'serp',
    results,
    text: '',
    cached: false,
    elapsedMs: 12,
  };
}

/** Minimal successful probe for the injectable `prober`. */
function stubProbe(url: string, overrides: Partial<PageProbe> = {}): PageProbe {
  return {
    url,
    ok: true,
    status: 200,
    bytes: 64,
    contentType: 'text/plain',
    truncated: false,
    text: 'DB_PASSWORD=hunter2',
    keywords: ['DB_PASSWORD'],
    evidence: ['… DB_PASSWORD=hunter2 …'],
    elapsedMs: 5,
    ...overrides,
  };
}

describe('normalizeTarget', () => {
  it('strips scheme, www, path, port and trailing dot', () => {
    expect(normalizeTarget('https://www.Example.com/path?x=1')).toBe('example.com');
    expect(normalizeTarget('example.com:8443')).toBe('example.com');
    expect(normalizeTarget('example.com.')).toBe('example.com');
  });

  it('rejects empty or single-label input', () => {
    expect(normalizeTarget('')).toBe('');
    expect(normalizeTarget('localhost')).toBe('');
    expect(normalizeTarget('   ')).toBe('');
  });
});

describe('normalizeSeverity', () => {
  it('maps case-insensitive and alias values', () => {
    expect(normalizeSeverity('HIGH')).toBe('High');
    expect(normalizeSeverity(' severe ')).toBe('Critical');
    expect(normalizeSeverity('moderate')).toBe('Medium');
    expect(normalizeSeverity(undefined)).toBe('Medium');
  });
});

describe('buildDorkQuery', () => {
  it('prefixes site: with the normalised target', () => {
    expect(buildDorkQuery('https://www.example.com/x', 'filetype:env')).toBe('site:example.com filetype:env');
  });

  it('keeps a query that already constrains the site', () => {
    expect(buildDorkQuery('example.com', 'site:s3.amazonaws.com "index of /"')).toBe(
      'site:s3.amazonaws.com "index of /"'
    );
  });

  it('degrades gracefully on empty input', () => {
    expect(buildDorkQuery('example.com', '   ')).toBe('site:example.com');
    expect(buildDorkQuery('', 'filetype:log')).toBe('filetype:log');
  });
});

describe('filetypeOf', () => {
  it('returns the lower-cased extension', () => {
    expect(filetypeOf('https://example.com/backup.SQL')).toBe('sql');
    expect(filetypeOf('https://example.com/index.html?x=1')).toBe('html');
  });

  it('returns null when the URL has no extension', () => {
    expect(filetypeOf('https://example.com/admin/')).toBeNull();
    expect(filetypeOf('junk')).toBeNull();
  });
});

describe('sanitizeDorks', () => {
  it('drops empty queries, de-duplicates ids and normalises severity', () => {
    const cleaned = sanitizeDorks([
      { id: 'a', title: 'A', category: 'C', severity: 'high', query: '  filetype:log  ' },
      { id: 'a', title: 'A dup', category: 'C', severity: 'Low', query: 'filetype:sql' },
      { id: 'b', title: 'B', category: 'C', severity: 'critical', query: '   ' },
    ]);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]).toMatchObject({ id: 'a', severity: 'High', query: 'filetype:log' });
  });

  it('returns an empty list for non-arrays', () => {
    expect(sanitizeDorks(undefined)).toEqual([]);
    expect(sanitizeDorks({})).toEqual([]);
  });
});

describe('detectSignals', () => {
  it('finds credential signals strongest first', () => {
    const signals = detectSignals('DB_PASSWORD=hunter2 in https://example.com/.env');
    expect(signals[0].label).toBe('database credential');
    expect(signals.map((s) => s.id)).toContain('env_file');
  });

  it('returns nothing for a quiet snippet', () => {
    expect(detectSignals('about us page')).toEqual([]);
  });
});

describe('isRelevantHost / allowsForeignHosts', () => {
  it('accepts the target and its subdomains', () => {
    expect(isRelevantHost('example.com', 'example.com')).toBe(true);
    expect(isRelevantHost('example.com', 'cdn.example.com')).toBe(true);
  });

  it('rejects unrelated hosts unless foreign hosts are allowed', () => {
    expect(isRelevantHost('example.com', 'github.com')).toBe(false);
    expect(isRelevantHost('example.com', 'github.com', true)).toBe(true);
  });

  it('detects bucket-style templates', () => {
    expect(allowsForeignHosts('site:s3.amazonaws.com "index of /"')).toBe(true);
    expect(allowsForeignHosts('site:example.com filetype:log')).toBe(false);
  });
});

describe('scoreFindings', () => {
  it('is zero without findings and capped at 100', () => {
    expect(scoreFindings('Critical', 0)).toBe(0);
    expect(scoreFindings('Critical', 50, 99)).toBe(100);
    expect(scoreFindings('Critical', 5, 99, 99)).toBe(100);
  });

  it('weights severity above volume', () => {
    expect(scoreFindings('Critical', 1)).toBeGreaterThan(scoreFindings('Low', 1));
  });

  it('adds body evidence on top of snippet signals', () => {
    expect(scoreFindings('Critical', 1, 0, 6)).toBeGreaterThan(scoreFindings('Critical', 1, 0, 0));
    expect(scoreFindings('Critical', 1, 0, -5)).toBe(scoreFindings('Critical', 1, 0, 0));
  });
});

describe('buildKeywordDorks / keywordSlug', () => {
  it('slugifies keywords into stable ids', () => {
    expect(keywordSlug('DB Password!')).toBe('db_password');
    expect(keywordSlug('***')).toBe('kw');
  });

  it('quotes each keyword and tags it as a custom-keyword dork', () => {
    const built = buildKeywordDorks('DB_PASSWORD, "invoice 2024"; AKIA');
    expect(built.map((d) => d.query)).toEqual(['"DB_PASSWORD"', '"invoice 2024"', '"AKIA"']);
    expect(built.every((d) => d.category === KEYWORD_CATEGORY)).toBe(true);
    expect(built.every((d) => d.severity === 'Medium')).toBe(true);
    expect(built[0].id).toBe('kw_db_password');
    expect(built[1].title).toBe('Keyword: invoice 2024');
  });

  it('de-duplicates repeated keywords case-insensitively', () => {
    expect(buildKeywordDorks(['passport', 'Passport', ' passport '])).toHaveLength(1);
  });

  it('ignores empty payloads', () => {
    expect(buildKeywordDorks(['', '   ', null])).toEqual([]);
    expect(buildKeywordDorks(undefined)).toEqual([]);
  });
});

describe('applyProbes', () => {
  const base = evaluateDork(TEMPLATE, 'example.com', response([hit()]));

  function probe(overrides: Partial<PageProbe> = {}): PageProbe {
    return {
      url: 'https://www.example.com/.env',
      ok: true,
      status: 200,
      bytes: 120,
      contentType: 'text/plain',
      truncated: false,
      text: 'DB_PASSWORD=hunter2',
      keywords: ['AKIAIOSFODNN7EXAMPLE'],
      evidence: ['… DB_PASSWORD=hunter2 AKIAIOSFODNN7EXAMPLE …'],
      elapsedMs: 30,
      ...overrides,
    };
  }

  it('merges body evidence into the finding and raises the score', () => {
    const merged = applyProbes(base, [probe()]);
    expect(merged.probed).toBe(1);
    expect(merged.contentHits).toBe(1);
    expect(merged.score).toBeGreaterThan(base.score);
    expect(merged.findings[0].content).toMatchObject({ ok: true, status: 200, bytes: 120 });
    expect(merged.findings[0].content?.keywords).toEqual(['AKIAIOSFODNN7EXAMPLE']);
    expect(merged.findings[0].content?.evidence).toHaveLength(1);
    expect(merged.details).toContain('content scan read 1 URL(s)');
    expect(merged.details).toContain('1 body match(es)');
  });

  it('records a failed fetch without dropping the snippet finding', () => {
    const merged = applyProbes(base, [
      probe({ ok: false, status: 404, bytes: 0, text: '', keywords: [], evidence: [], error: 'HTTP 404' }),
    ]);
    expect(merged.probed).toBe(0);
    expect(merged.contentHits).toBe(0);
    expect(merged.findings[0].content).toMatchObject({ ok: false, error: 'HTTP 404' });
    expect(merged.findings[0].signals).toContain('database credential');
    expect(merged.score).toBe(base.score);
  });

  it('is a no-op without findings or probes', () => {
    expect(applyProbes(base, [])).toBe(base);
    const empty: DorkResult = { ...base, findings: [] };
    expect(applyProbes(empty, [probe()])).toBe(empty);
  });

  it('leaves findings whose URL was not probed untouched', () => {
    const merged = applyProbes(base, [probe({ url: 'https://example.com/other.env' })]);
    expect(merged.findings[0].content).toBeUndefined();
    expect(merged.probed).toBe(0);
  });
});

describe('keywordHitsInResult', () => {
  it('matches keywords against titles/snippets when probing is off', () => {
    const result = evaluateDork(TEMPLATE, 'example.com', response([hit()]));
    expect(keywordHitsInResult(result, ['DB_PASSWORD'])).toEqual(['DB_PASSWORD']);
    expect(keywordHitsInResult(result, ['keyboard'])).toEqual([]);
    expect(keywordHitsInResult(result, [])).toEqual([]);
  });
});

describe('evaluateDork', () => {
  it('marks on-domain hits as Vulnerable with evidence and signals', () => {
    const result = evaluateDork(TEMPLATE, 'example.com', response([hit()]));
    expect(result.status).toBe('Vulnerable');
    expect(result.resultsCount).toBe(1);
    expect(result.query).toBe('site:example.com filetype:env "DB_PASSWORD"');
    expect(result.findings[0]).toMatchObject({ host: 'example.com', filetype: 'env', foreign: false });
    expect(result.findings[0].signals).toContain('database credential');
    expect(result.score).toBeGreaterThan(0);
    expect(result.details).toContain('example.com');
  });

  it('marks off-domain noise as Secure but reports what came back', () => {
    const result = evaluateDork(
      TEMPLATE,
      'example.com',
      response([hit({ url: 'https://github.com/someone/.env.example' })])
    );
    expect(result.status).toBe('Secure');
    expect(result.resultsCount).toBe(0);
    expect(result.findings).toEqual([]);
    expect(result.details).toContain('github.com');
    expect(result.score).toBe(0);
  });

  it('keeps foreign hosts for bucket templates', () => {
    const bucket: DorkTemplate = {
      ...TEMPLATE,
      id: 'cloud_1',
      severity: 'High',
      query: 'site:s3.amazonaws.com "index of /"',
    };
    const result = evaluateDork(
      bucket,
      'example.com',
      response([hit({ url: 'https://acme-backups.s3.amazonaws.com/', title: 'Index of /' })])
    );
    expect(result.status).toBe('Vulnerable');
    expect(result.findings[0].foreign).toBe(false);
  });

  it('reports an Error when the search failed', () => {
    const result = evaluateDork(TEMPLATE, 'example.com', null, 'proxy timeout');
    expect(result.status).toBe('Error');
    expect(result.details).toContain('proxy timeout');
    expect(result.score).toBe(0);
  });

  it('degrades to Secure when nothing was found', () => {
    const result = evaluateDork(TEMPLATE, 'example.com', response([]));
    expect(result.status).toBe('Secure');
    expect(result.details).toMatch(/No results/);
  });
});

describe('computeRiskScore / summarizeScan', () => {
  const vulnerable = evaluateDork(TEMPLATE, 'example.com', response([hit()]));
  const clean: DorkResult = {
    ...vulnerable,
    id: 'clean_1',
    status: 'Secure',
    resultsCount: 0,
    findings: [],
    score: 0,
  };

  it('scores exposure by severity weight', () => {
    expect(computeRiskScore([])).toBe(0);
    expect(computeRiskScore([clean])).toBe(0);
    const score = computeRiskScore([vulnerable, clean]);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(100);
  });

  it('rolls hosts up across templates', () => {
    expect(rollUpHosts([vulnerable])).toEqual([
      { host: 'example.com', hits: 1, dorks: [TEMPLATE.title] },
    ]);
  });

  it('summarises counts, severity histogram and unique findings', () => {
    const summary = summarizeScan([vulnerable, clean]);
    expect(summary.totals).toMatchObject({
      dorks: 2,
      scanned: 2,
      vulnerable: 1,
      secure: 1,
      findings: 1,
      uniqueFindings: 1,
      uniqueHosts: 1,
    });
    expect(summary.severity).toEqual({ Critical: 1, High: 0, Medium: 0, Low: 0 });
  });
});

describe('runDorkScan', () => {
  const dorks: DorkTemplate[] = [
    { id: 'a', title: 'A', category: 'Config', severity: 'Critical', query: 'filetype:env' },
    { id: 'b', title: 'B', category: 'Logs', severity: 'Low', query: 'filetype:log' },
    { id: 'c', title: 'C', category: 'Backup', severity: 'High', query: 'filetype:zip' },
  ];

  it('runs every template through the injected search and keeps library order', async () => {
    const search = vi.fn(async (query: string) => response([hit({ url: `https://example.com/${query.length}.env` })]));
    const progress: number[] = [];

    const report = await runDorkScan({
      target: 'https://www.example.com/path',
      dorks,
      search,
      // Hermetic: no real page fetches in this test.
      probe: false,
      concurrency: 1,
      onProgress: (_result, completed) => progress.push(completed),
    });

    expect(report.target).toBe('example.com');
    expect(report.results.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(report.results[0].query).toBe('site:example.com filetype:env');
    expect(search).toHaveBeenCalledTimes(3);
    expect(progress).toEqual([1, 2, 3]);
    expect(report.totals.vulnerable).toBe(3);
    expect(report.totals.riskScore).toBeGreaterThan(0);
  });

  it('marks the remaining templates as Skipped when aborted', async () => {
    const controller = new AbortController();
    const search = vi.fn(async () => {
      controller.abort();
      return null;
    });

    const report = await runDorkScan({
      target: 'example.com',
      dorks,
      search,
      signal: controller.signal,
      errorOf: () => 'aborted',
    });

    expect(report.totals.skipped).toBe(3);
    expect(report.totals.scanned).toBe(0);
    expect(report.results.every((r) => r.status === 'Skipped')).toBe(true);
  });

  it('records a search failure as an Error row', async () => {
    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search: async () => null,
      errorOf: () => 'SERP HTTP 407',
      // Keep the retry backoff out of the test's wall clock.
      retryDelayMs: 0,
    });

    expect(report.results[0].status).toBe('Error');
    expect(report.results[0].details).toContain('SERP HTTP 407');
    expect(report.totals.errors).toBe(1);
  });

  it('turns keywords into extra templates and probes their results', async () => {
    const search = vi.fn(async () => response([hit()]));
    const prober = vi.fn(async (url: string) => stubProbe(url));

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      keywords: 'DB_PASSWORD, AKIA',
      search,
      prober,
      concurrency: 1,
    });

    // One library template + one template per keyword.
    expect(search).toHaveBeenCalledTimes(3);
    expect(report.keywords).toEqual(['DB_PASSWORD', 'AKIA']);
    expect(report.totals.keywordDorks).toBe(2);
    expect(report.results.map((r) => r.id)).toEqual(['a', 'kw_db_password', 'kw_akia']);
    expect(report.results[1].query).toBe('site:example.com "DB_PASSWORD"');
    expect(report.results[1].category).toBe(KEYWORD_CATEGORY);

    // Each of the three vulnerable rows fetches its single finding.
    expect(prober).toHaveBeenCalledTimes(3);
    expect(report.probe).toMatchObject({ enabled: true, urlsFetched: 3, limit: 5 });
    expect(report.totals.probed).toBe(3);
    expect(report.totals.contentHits).toBe(3);
  });

  it('runs a keyword-only scan when the template library is empty', async () => {
    const search = vi.fn(async () => response([hit()]));
    const prober = vi.fn(async (url: string) => stubProbe(url));

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [],
      keywords: 'DB_PASSWORD, invoice 2024',
      search,
      prober,
      concurrency: 1,
    });

    // Nothing in the library: the two keywords are the entire scan.
    expect(search).toHaveBeenCalledTimes(2);
    expect(report.results.map((r) => r.id)).toEqual(['kw_db_password', 'kw_invoice_2024']);
    expect(report.results[1].query).toBe('site:example.com "invoice 2024"');
    expect(report.keywords).toEqual(['DB_PASSWORD', 'invoice 2024']);
    expect(report.totals.dorks).toBe(2);
    expect(report.totals.keywordDorks).toBe(2);
    expect(report.totals.probed).toBe(2);
  });

  it('still rejects a scan with neither templates nor keywords', async () => {
    await expect(
      runDorkScan({ target: 'example.com', dorks: [], keywords: ' , ; ' })
    ).rejects.toThrow(/No dork templates/);
  });

  it('skips content probing when probe is false', async () => {
    const prober = vi.fn(async (url: string) => stubProbe(url));

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search: async () => response([hit()]),
      prober,
      probe: false,
    });

    expect(prober).not.toHaveBeenCalled();
    expect(report.probe.enabled).toBe(false);
    expect(report.totals.probed).toBe(0);
    expect(report.results[0].status).toBe('Vulnerable');
    expect(report.results[0].findings[0].content).toBeUndefined();
  });

  it('caps probes per template with probeLimit', async () => {
    const results = ['https://example.com/a.env', 'https://example.com/b.env', 'https://example.com/c.env'];
    const prober = vi.fn(async (url: string) => stubProbe(url));

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search: async () => response(results.map((url, i) => hit({ url, rank: i + 1 }))),
      prober,
      probeLimit: 2,
    });

    expect(prober).toHaveBeenCalledTimes(2);
    expect(report.probe.limit).toBe(2);
    expect(report.totals.probed).toBe(2);
  });

  it('rejects an invalid target or empty template list', async () => {
    await expect(runDorkScan({ target: 'not-a-domain', dorks })).rejects.toThrow(/Invalid target domain/);
    await expect(runDorkScan({ target: 'example.com', dorks: [] })).rejects.toThrow(/No dork templates/);
  });

  it('retries a flaky template and counts the recovery', async () => {
    let calls = 0;
    const search = vi.fn(async () => (++calls === 1 ? null : response([hit()])));

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search,
      errorOf: () => 'SERP HTTP 407',
      probe: false,
      retryDelayMs: 0,
    });

    expect(search).toHaveBeenCalledTimes(2);
    expect(report.results[0].status).toBe('Vulnerable');
    expect(report.results[0].attempts).toBe(2);
    expect(report.totals.retried).toBe(1);
    expect(report.retries).toEqual({ max: 1, spent: 1 });
  });

  it('stops retrying a template that keeps failing and reports the cost', async () => {
    const search = vi.fn(async () => null);

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search,
      errorOf: () => 'proxy down',
      retries: 3,
      retryDelayMs: 0,
      probe: false,
    });

    // One attempt + three retries.
    expect(search).toHaveBeenCalledTimes(4);
    expect(report.results[0].status).toBe('Error');
    expect(report.results[0].attempts).toBe(4);
    expect(report.retries).toEqual({ max: 3, spent: 3 });
    expect(report.totals.retried).toBe(1);
  });

  it('honours retries: 0', async () => {
    const search = vi.fn(async () => null);

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search,
      retries: 0,
      probe: false,
    });

    expect(search).toHaveBeenCalledTimes(1);
    expect(report.results[0].attempts).toBe(1);
    expect(report.retries).toEqual({ max: 0, spent: 0 });
    expect(report.totals.retried).toBe(0);
  });

  it('does not retry an auth failure — the zone answers 403 for every query', async () => {
    const search = vi.fn(async () => null);
    const fatal =
      'browser/bing: browserType.connectOverCDP: WebSocket error: 403 Auth Failed (customer_suspended)\nAccount is suspended\nCall log:\n  - <ws connecting> wss://brd.superproxy.io:9222/';

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search,
      errorOf: () => fatal,
      retries: 3,
      retryDelayMs: 0,
      probe: false,
    });

    // No retry budget spent: the same 403 would only cost another connect.
    expect(search).toHaveBeenCalledTimes(1);
    expect(report.results[0].status).toBe('Error');
    expect(report.results[0].attempts).toBe(1);
    expect(report.retries).toEqual({ max: 3, spent: 0 });
    // The row keeps one readable line instead of the whole Playwright stack.
    expect(report.results[0].details).not.toContain('\n');
    expect(report.results[0].details).toContain('customer_suspended');
    expect(report.search.error).toContain('customer_suspended');
  });

  it('stops searching after two consecutive auth failures and explains the rest', async () => {
    const search = vi.fn(async () => null);

    const report = await runDorkScan({
      target: 'example.com',
      dorks,
      search,
      errorOf: () => 'browser/bing: 403 Auth Failed (customer_suspended)',
      retryDelayMs: 0,
      probe: false,
      concurrency: 1,
    });

    // Two probes are enough to prove the backend is dead; the third template
    // is reported without paying another browser connect. Worst-first order
    // runs a → c → b, so `b` is the one that never got searched.
    expect(search).toHaveBeenCalledTimes(2);
    expect(report.results).toHaveLength(3);
    expect(report.results.every((r) => r.status === 'Error')).toBe(true);
    const blocked = report.results.find((r) => r.id === 'b')!;
    expect(blocked.details).toContain('Search unavailable');
    expect(blocked.details).toContain('customer_suspended');
    expect(blocked.attempts).toBe(0);
    expect(report.totals.errors).toBe(3);
    expect(report.search.error).toContain('customer_suspended');
  });

  it('keeps retrying a transient failure and leaves search.error off', async () => {
    const search = vi.fn(async () => null);

    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search,
      errorOf: () => 'browser/bing: net::ERR_TIMED_OUT',
      retries: 1,
      retryDelayMs: 0,
      probe: false,
    });

    expect(search).toHaveBeenCalledTimes(2);
    expect(report.results[0].attempts).toBe(2);
    expect(report.search.error).toBeUndefined();
  });

  it('derives auto dorks from the target when auto is on', async () => {
    const search = vi.fn(async () => response([]));
    const start: { total?: number; auto?: boolean } = {};

    const report = await runDorkScan({
      target: 'https://www.example.com/path',
      dorks: dorks.slice(0, 1),
      keywords: 'DB_PASSWORD',
      auto: true,
      autoLimit: 2,
      search,
      probe: false,
      concurrency: 1,
      onStart: (meta) => {
        start.total = meta.total;
        start.auto = meta.auto;
      },
    });

    // 1 library + 1 keyword + 2 auto.
    expect(report.totals.dorks).toBe(4);
    expect(report.totals.autoDorks).toBe(2);
    expect(report.auto).toEqual({ enabled: true, generated: 2 });
    expect(start).toEqual({ total: 4, auto: true });
    const autoRows = report.results.filter((r) => r.category === AUTO_CATEGORY);
    expect(autoRows.map((r) => r.id)).toEqual(['auto_subdomains', 'auto_subdomains_env']);
    expect(autoRows[1].query).toBe('site:*.example.com filetype:env');
  });

  it('leaves auto discovery off by default', async () => {
    const report = await runDorkScan({
      target: 'example.com',
      dorks: [dorks[0]],
      search: async () => response([]),
      probe: false,
    });

    expect(report.totals.autoDorks).toBe(0);
    expect(report.auto).toEqual({ enabled: false, generated: 0 });
  });

  it('schedules worst-first but keeps library order in the report', async () => {
    const seen: string[] = [];
    const search = vi.fn(async (query: string) => {
      seen.push(query);
      return response([]);
    });

    const report = await runDorkScan({
      target: 'example.com',
      dorks,
      search,
      probe: false,
      concurrency: 1,
      retries: 0,
    });

    // Critical (a) → High (c) → Low (b), while the rows stay a, b, c.
    expect(seen).toEqual([
      'site:example.com filetype:env',
      'site:example.com filetype:zip',
      'site:example.com filetype:log',
    ]);
    expect(report.results.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps library order when order is "library"', async () => {
    const seen: string[] = [];
    await runDorkScan({
      target: 'example.com',
      dorks,
      order: 'library',
      search: async (query: string) => {
        seen.push(query);
        return response([]);
      },
      probe: false,
      concurrency: 1,
      retries: 0,
    });

    expect(seen).toEqual([
      'site:example.com filetype:env',
      'site:example.com filetype:log',
      'site:example.com filetype:zip',
    ]);
  });

  it('reports an empty delta without a baseline and a real one with it', async () => {
    const scanOnce = (urls: string[], previous?: DorkScanReport | null) =>
      runDorkScan({
        target: 'example.com',
        dorks: [dorks[0]],
        search: async () => response(urls.map((url, i) => hit({ url, rank: i + 1 }))),
        probe: false,
        previous,
      });

    const first = await scanOnce(['https://example.com/.env']);
    expect(first.delta).toEqual(emptyDelta());

    const second = await scanOnce(
      ['https://example.com/.env', 'https://api.example.com/.env'],
      first
    );
    expect(second.delta.comparedTo).toBe(first.finishedAt);
    expect(second.delta.persisting).toBe(1);
    expect(second.delta.newFindings.map((f) => f.host)).toEqual(['api.example.com']);
    expect(second.delta.resolvedFindings).toEqual([]);
    expect(second.delta.newHosts).toEqual(['api.example.com']);

    const third = await scanOnce(['https://api.example.com/.env'], second);
    expect(third.delta.persisting).toBe(1);
    expect(third.delta.newFindings).toEqual([]);
    expect(third.delta.resolvedFindings.map((f) => f.host)).toEqual(['example.com']);
  });

  it('defaults concurrency by backend', () => {
    expect(defaultConcurrency('serp')).toBe(4);
    expect(defaultConcurrency('browser')).toBe(1);
  });
});

describe('buildAutoDorks', () => {
  it('derives site:*. sweeps from the target', () => {
    const auto = buildAutoDorks('https://www.Example.com/path');
    expect(auto).toHaveLength(MAX_AUTO_DORKS);
    expect(auto.every((d) => d.category === AUTO_CATEGORY)).toBe(true);
    expect(auto[0]).toMatchObject({ id: 'auto_subdomains', severity: 'Medium' });
    expect(auto[0].query).toBe('site:*.example.com');
    expect(auto[1].query).toBe('site:*.example.com filetype:env');
    // Already site:-constrained, so buildDorkQuery must not double-prefix it.
    expect(buildDorkQuery('example.com', auto[1].query)).toBe(auto[1].query);
  });

  it('clamps the requested limit to 1..MAX_AUTO_DORKS', () => {
    expect(buildAutoDorks('example.com', 1).map((d) => d.id)).toEqual(['auto_subdomains']);
    expect(buildAutoDorks('example.com', 0)).toHaveLength(1);
    expect(buildAutoDorks('example.com', 2.9)).toHaveLength(2);
    expect(buildAutoDorks('example.com', 999)).toHaveLength(MAX_AUTO_DORKS);
  });

  it('returns nothing without a valid target', () => {
    expect(wildcardScope('example.com')).toBe('*.example.com');
    expect(wildcardScope('localhost')).toBe('');
    expect(buildAutoDorks('localhost')).toEqual([]);
    expect(buildAutoDorks('')).toEqual([]);
  });
});

describe('diffScanReports', () => {
  const vulnerable = evaluateDork(TEMPLATE, 'example.com', response([hit()]));
  const secure = evaluateDork(TEMPLATE, 'example.com', response([]));

  function fakeReport(results: DorkResult[], riskScore: number, finishedAt: string): DorkScanReport {
    return {
      target: 'example.com',
      startedAt: finishedAt,
      finishedAt,
      elapsedMs: 0,
      search: { enabled: true, backend: 'serp', engine: 'google' },
      keywords: [],
      probe: { enabled: false, urlsFetched: 0, limit: 0 },
      auto: { enabled: false, generated: 0 },
      retries: { max: 1, spent: 0 },
      delta: emptyDelta(),
      totals: {
        dorks: results.length,
        scanned: results.length,
        vulnerable: results.filter((r) => r.status === 'Vulnerable').length,
        secure: results.filter((r) => r.status === 'Secure').length,
        errors: 0,
        skipped: 0,
        findings: results.reduce((sum, r) => sum + r.resultsCount, 0),
        uniqueFindings: 0,
        uniqueHosts: 0,
        probed: 0,
        contentHits: 0,
        keywordDorks: 0,
        autoDorks: 0,
        retried: 0,
        riskScore,
      },
      severity: { Critical: 0, High: 0, Medium: 0, Low: 0 },
      hosts: [],
      results,
    };
  }

  const previous = fakeReport([vulnerable], 30, '2026-01-01T00:00:00.000Z');

  it('is empty when there is no baseline', () => {
    expect(diffScanReports(null, previous)).toEqual(emptyDelta());
    expect(diffScanReports(undefined, previous)).toEqual(emptyDelta());
  });

  it('lists persisting, new and resolved findings', () => {
    const same = fakeReport([vulnerable], 30, '2026-01-02T00:00:00.000Z');
    expect(diffScanReports(previous, same)).toMatchObject({
      comparedTo: '2026-01-01T00:00:00.000Z',
      persisting: 1,
      newFindings: [],
      resolvedFindings: [],
      newHosts: [],
      riskDelta: 0,
    });

    const extra = evaluateDork(TEMPLATE, 'example.com', response([
      hit(),
      hit({ rank: 2, url: 'https://api.example.com/.env' }),
    ]));
    const grown = fakeReport([extra], 45, '2026-01-03T00:00:00.000Z');
    const forward = diffScanReports(previous, grown);
    expect(forward.persisting).toBe(1);
    expect(forward.newFindings.map((f) => f.host)).toEqual(['api.example.com']);
    expect(forward.newHosts).toEqual(['api.example.com']);
    expect(forward.riskDelta).toBe(15);

    // Same pair reversed: the extra finding is now the one that disappeared.
    const backward = diffScanReports(grown, previous);
    expect(backward.resolvedFindings.map((f) => f.host)).toEqual(['api.example.com']);
    expect(backward.newFindings).toEqual([]);
    expect(backward.riskDelta).toBe(-15);
  });

  it('tracks template regressions and fixes by status', () => {
    const regressed = diffScanReports(
      fakeReport([secure], 0, '2026-01-01T00:00:00.000Z'),
      fakeReport([vulnerable], 30, '2026-01-02T00:00:00.000Z')
    );
    expect(regressed.regressedTemplates).toEqual([TEMPLATE.title]);
    expect(regressed.fixedTemplates).toEqual([]);

    const fixed = diffScanReports(
      fakeReport([vulnerable], 30, '2026-01-01T00:00:00.000Z'),
      fakeReport([secure], 0, '2026-01-02T00:00:00.000Z')
    );
    expect(fixed.fixedTemplates).toEqual([TEMPLATE.title]);
    expect(fixed.regressedTemplates).toEqual([]);
  });

  it('ignores off-domain findings', () => {
    const foreignOnly: DorkResult = {
      ...vulnerable,
      findings: vulnerable.findings.map((f) => ({ ...f, foreign: true })),
    };
    const delta = diffScanReports(null, fakeReport([foreignOnly], 30, '2026-01-02T00:00:00.000Z'));
    expect(delta).toEqual(emptyDelta());
  });
});

