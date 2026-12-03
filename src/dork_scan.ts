/**
 * AutoDork scan engine — the server-side half of the dashboard's
 * "Start Footprint Scan" button.
 *
 * The browser previously drove this loop itself and needed Google Custom
 * Search keys. Now the client posts the templates it already has in memory and
 * this module runs them through `web_search.ts` (Bright Data SERP / Scraping
 * Browser), which means:
 *
 *   - no CSE key/quota in the browser,
 *   - one shared, cached search session for the whole scan,
 *   - per-dork evidence (url + snippet + signals) instead of bare counts,
 *   - a severity-weighted risk score and de-duplicated host roll-up,
 *   - target-derived `site:*.<host>` sweep templates, so the "auto" half of
 *     AutoDork actually generates dorks instead of only replaying a library,
 *   - worst-first scheduling + one retry per template, so an early stop or a
 *     flaky SERP call still leaves the Critical rows covered,
 *   - a delta against the previous scan of the same target (new / resolved).
 *
 * Everything below is pure except `runDorkScan`, which takes an injectable
 * `search` function so the pool/progress/abort logic is unit-testable.
 */

import {
  webSearch,
  webSearchStatus,
  hostOf,
  normalizeUrlKey,
  getLastWebSearchError,
  isFatalSearchError,
  summarizeSearchError,
  type WebSearchOptions,
  type WebSearchResponse,
} from './web_search.js';
import {
  MAX_PROBES_PER_DORK,
  detectSignals,
  extractKeywords,
  probeMany,
  scanTextForKeywords,
  sleep,
  type PageProbe,
  type ProbeManyOptions,
  type SignalRule,
} from './dork_probe.js';

// Text/body analysis lives in `dork_probe.ts`; re-exported here so callers
// that already import from the scan engine keep a single entry point.
export { detectSignals };
export type { SignalRule };

export type DorkSeverity = 'Critical' | 'High' | 'Medium' | 'Low';
export type DorkStatus = 'Vulnerable' | 'Secure' | 'Error' | 'Skipped';

/** A template as stored by the UI (`public/dorkLibrary.js` + localStorage). */
export interface DorkTemplate {
  id: string;
  title: string;
  category: string;
  severity: DorkSeverity;
  query: string;
  description?: string;
}

export interface DorkFinding {
  url: string;
  title: string;
  snippet: string;
  host: string;
  filetype: string | null;
  /** Human-readable signals matched in the title/snippet/url. */
  signals: string[];
  /** True when the hit is outside the target domain (cloud buckets etc). */
  foreign: boolean;
  /** Body-level evidence from the content probe (only when probing ran). */
  content?: DorkFindingContent;
}

/** What fetching the hit URL told us — "search the results for exploits". */
export interface DorkFindingContent {
  /** True when the URL answered and the body was read. */
  ok: boolean;
  status: number | null;
  bytes: number;
  contentType: string | null;
  /** Exploit signals (SIGNAL_RULES) matched in the fetched body. */
  signals: string[];
  /** The user's keywords that appear in the fetched body. */
  keywords: string[];
  /** Excerpts around each keyword match. */
  evidence: string[];
  error?: string;
}

export interface DorkResult {
  id: string;
  title: string;
  category: string;
  severity: DorkSeverity;
  query: string;
  status: DorkStatus;
  details: string;
  resultsCount: number;
  findings: DorkFinding[];
  score: number;
  engine: string | null;
  backend: string | null;
  cached: boolean;
  /** Number of finding URLs the content probe fetched successfully. */
  probed: number;
  /** Findings whose fetched body leaked a secret signal or a user keyword. */
  contentHits: number;
  /** Search attempts spent on this template — 2+ means at least one retry ran. */
  attempts?: number;
  elapsedMs: number;
  timestamp: string;
}

export interface DorkScanTotals {
  dorks: number;
  scanned: number;
  vulnerable: number;
  secure: number;
  errors: number;
  skipped: number;
  findings: number;
  uniqueFindings: number;
  uniqueHosts: number;
  /** Result URLs actually fetched and read by the content probe. */
  probed: number;
  /** Findings whose fetched body leaked a secret signal or a user keyword. */
  contentHits: number;
  /** Templates generated from the user's keyword list. */
  keywordDorks: number;
  /** Templates generated from the target's `site:*.host` wildcard scope. */
  autoDorks: number;
  /** Templates that needed a retry before the search answered. */
  retried: number;
  riskScore: number;
}

export interface DorkScanHost {
  host: string;
  hits: number;
  dorks: string[];
}

export interface DorkScanReport {
  target: string;
  startedAt: string;
  finishedAt: string;
  elapsedMs: number;
  search: {
    enabled: boolean;
    backend: string | null;
    engine: string;
    /** Why the searches failed, when the backend rejected them (auth/suspended). */
    error?: string;
  };
  /** Keywords supplied by the user (also turned into dork templates). */
  keywords: string[];
  probe: { enabled: boolean; urlsFetched: number; limit: number };
  /** Target-derived `site:*.<host>` sweep templates, when the operator asked. */
  auto: { enabled: boolean; generated: number };
  /** Per-template retry budget and how many retries were actually spent. */
  retries: { max: number; spent: number };
  /** Change against the previous scan of the same target (empty without one). */
  delta: DorkScanDelta;
  totals: DorkScanTotals;
  severity: Record<DorkSeverity, number>;
  hosts: DorkScanHost[];
  results: DorkResult[];
}

/** One finding as it appears in a scan-to-scan comparison. */
export interface DeltaFinding {
  url: string;
  host: string;
  severity: DorkSeverity;
  /** Title of the template that surfaced the URL. */
  template: string;
}

/**
 * What changed since the last scan of the same target.
 *
 * `comparedTo` is null when there was no baseline, which is why the arrays are
 * empty rather than "everything is new" — the dashboard renders the two cases
 * differently.
 */
export interface DorkScanDelta {
  comparedTo: string | null;
  previousRiskScore: number | null;
  riskDelta: number;
  /** On-domain finding URLs that were not in the previous scan. */
  newFindings: DeltaFinding[];
  /** Finding URLs from the previous scan that are gone now (fixed/removed). */
  resolvedFindings: DeltaFinding[];
  /** Findings present in both scans. */
  persisting: number;
  /** Hosts that only appear in this scan. */
  newHosts: string[];
  /** Templates that went Secure → Vulnerable. */
  regressedTemplates: string[];
  /** Templates that went Vulnerable → Secure. */
  fixedTemplates: string[];
}

const SEVERITY_ORDER: DorkSeverity[] = ['Critical', 'High', 'Medium', 'Low'];

/** Relative weight used by the risk score (Critical exposure hurts most). */
export const SEVERITY_WEIGHT: Record<DorkSeverity, number> = {
  Critical: 4,
  High: 3,
  Medium: 2,
  Low: 1,
};

/** Score floor per severity — a single hit on a Critical template still matters. */
const SEVERITY_BASE: Record<DorkSeverity, number> = {
  Critical: 70,
  High: 52,
  Medium: 36,
  Low: 22,
};

const MAX_DORKS = 200;
const MAX_FINDINGS_PER_DORK = 10;

/** Category used for templates generated from the user's keyword list. */
export const KEYWORD_CATEGORY = 'Custom Keywords';

/** Category used for templates generated from the target's wildcard scope. */
export const AUTO_CATEGORY = 'Auto-Discovery';

/** Upper bound for `buildAutoDorks` — a sweep is a bonus, not the whole scan. */
export const MAX_AUTO_DORKS = 6;

/** Normalise any severity string ("high", "HIGH ") to a known bucket. */
export function normalizeSeverity(value: unknown): DorkSeverity {
  const raw = String(value ?? '').trim().toLowerCase();
  const match = SEVERITY_ORDER.find((sev) => sev.toLowerCase() === raw);
  if (match) return match;
  if (raw === 'severe' || raw === 'urgent') return 'Critical';
  if (raw === 'moderate' || raw === 'info' || raw === 'informational') return 'Medium';
  return 'Medium';
}

/** Strip scheme/path/port noise from a user-entered target, lower-cased. */
export function normalizeTarget(raw: unknown): string {
  let value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^[a-z]+:\/\//, '');
  value = value.replace(/^www\./, '');
  value = value.replace(/[/?#].*$/, '');
  value = value.replace(/:\d+$/, '');
  value = value.replace(/\.$/, '');
  if (!/^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]{2,}$/.test(value)) return '';
  return value;
}

/** Prefix `site:<target>` unless the template already constrains the site. */
export function buildDorkQuery(target: string, templateQuery: unknown): string {
  const host = normalizeTarget(target);
  const raw = String(templateQuery ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return host ? `site:${host}` : '';
  if (/\bsite:/i.test(raw)) return raw;
  return host ? `site:${host} ${raw}` : raw;
}

/** File extension the hit exposes, or null when it is not a file URL. */
export function filetypeOf(url: string): string | null {
  try {
    const pathName = new URL(url).pathname;
    const match = /\.([A-Za-z0-9]{1,8})$/.exec(pathName);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Coerce untrusted client input into templates we are willing to scan.
 * Drops empties, caps the list and de-duplicates ids.
 */
export function sanitizeDorks(input: unknown): DorkTemplate[] {
  if (!Array.isArray(input)) return [];
  const out: DorkTemplate[] = [];
  const seen = new Set<string>();

  for (const item of input as any[]) {
    const query = String(item?.query ?? '').replace(/\s+/g, ' ').trim();
    if (!query) continue;
    const id = String(item?.id ?? '').trim() || `dork_${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: String(item?.title ?? id).trim().slice(0, 160) || id,
      category: String(item?.category ?? 'Uncategorised').trim().slice(0, 80),
      severity: normalizeSeverity(item?.severity),
      query: query.slice(0, 400),
      description: String(item?.description ?? '').trim().slice(0, 400),
    });
    if (out.length >= MAX_DORKS) break;
  }
  return out;
}

// ─── User keywords → dork templates ────────────────────────────────────────

/** Stable id fragment for a keyword ("DB Password!" → "db_password"). */
export function keywordSlug(keyword: string): string {
  const slug = String(keyword ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || 'kw';
}

/**
 * Turn the operator's keyword list into scannable templates.
 *
 * The keyword becomes a quoted phrase so multi-word terms stay together, and
 * `buildDorkQuery` adds the `site:<target>` prefix at query time. Severity is
 * Medium: a keyword match is a lead, not proof of exposure — the content probe
 * is what promotes it.
 */
export function buildKeywordDorks(input: unknown): DorkTemplate[] {
  const keywords = extractKeywords(input);
  const out: DorkTemplate[] = [];
  const seen = new Set<string>();

  for (const keyword of keywords) {
    const phrase = keyword.replace(/"/g, '').replace(/\s+/g, ' ').trim();
    if (!phrase) continue;
    let id = `kw_${keywordSlug(phrase)}`;
    for (let n = 2; seen.has(id); n += 1) id = `kw_${keywordSlug(phrase)}_${n}`;
    seen.add(id);
    out.push({
      id,
      title: `Keyword: ${phrase}`,
      category: KEYWORD_CATEGORY,
      severity: 'Medium',
      query: `"${phrase}"`,
      description: `Operator keyword hunt for "${phrase}" — every result URL is content-scanned for exploit evidence.`,
    });
  }

  return out;
}

// ─── Target → auto-discovery templates ─────────────────────────────────────

interface AutoQuery {
  /** Id fragment; the template id becomes `auto_<key>`. */
  key: string;
  title: string;
  severity: DorkSeverity;
  /** Appended after `site:*.example.com`; empty for the plain sweep. */
  suffix: string;
  description: string;
}

/**
 * The dorks the *static* library cannot express, because they need the target
 * baked in. Ordered cheapest/most-informative first: the plain sweep maps the
 * subdomain scope, the rest hunt the file types that leak most often.
 */
const AUTO_QUERIES: AutoQuery[] = [
  {
    key: 'subdomains',
    title: 'Subdomain Sweep',
    severity: 'Medium',
    suffix: '',
    description: 'Every indexed subdomain of the target — the scope map for the rest of the run.',
  },
  {
    key: 'subdomains_env',
    title: 'Subdomain .env Files',
    severity: 'High',
    suffix: 'filetype:env',
    description: 'Environment files on any subdomain: database URLs, API keys, SMTP credentials.',
  },
  {
    key: 'subdomains_sql',
    title: 'Subdomain SQL Dumps',
    severity: 'High',
    suffix: 'filetype:sql',
    description: 'Database dumps reachable somewhere under the wildcard scope.',
  },
  {
    key: 'subdomains_backup',
    title: 'Subdomain Backups',
    severity: 'Medium',
    suffix: 'filetype:bak OR filetype:old OR filetype:zip',
    description: 'Archived copies of the site or database that were never meant to be public.',
  },
  {
    key: 'subdomains_listing',
    title: 'Subdomain Directory Listings',
    severity: 'Medium',
    suffix: 'intitle:"index of"',
    description: 'Apache/nginx directory listings on a subdomain.',
  },
  {
    key: 'subdomains_admin',
    title: 'Subdomain Admin Panels',
    severity: 'Medium',
    suffix: 'inurl:admin OR inurl:login',
    description: 'Login portals on non-www subdomains — staging and legacy systems live here.',
  },
];

/** `*.example.com` for a normalised target, or '' when it cannot be derived. */
export function wildcardScope(target: unknown): string {
  const host = normalizeTarget(target);
  return host ? `*.${host}` : '';
}

/**
 * Generate the target-derived sweep templates (`site:*.example.com ...`).
 *
 * These queries are already `site:`-constrained, so `buildDorkQuery` leaves
 * them untouched. Returning [] for an invalid target keeps the caller simple.
 */
export function buildAutoDorks(target: unknown, limit = MAX_AUTO_DORKS): DorkTemplate[] {
  const scope = wildcardScope(target);
  if (!scope) return [];
  const requested = Math.floor(Number(limit));
  const cap = Math.max(1, Math.min(MAX_AUTO_DORKS, Number.isFinite(requested) ? requested : MAX_AUTO_DORKS));

  return AUTO_QUERIES.slice(0, cap).map((item) => ({
    id: `auto_${item.key}`,
    title: item.title,
    category: AUTO_CATEGORY,
    severity: item.severity,
    query: [`site:${scope}`, item.suffix].filter(Boolean).join(' '),
    description: item.description,
  }));
}

// ─── Evidence signals ──────────────────────────────────────────────────────

// `SignalRule` / `detectSignals` are imported from `dork_probe.ts` and
// re-exported at the top of this module for backwards compatibility.

// Templates that intentionally point at a third-party bucket/CDN.
const FOREIGN_HOST_PATTERN =
  /(s3\.amazonaws\.com|storage\.googleapis\.com|blob\.core\.windows\.net|firebaseio\.com|cloudfront\.net|digitaloceanspaces\.com|s3-[a-z0-9-]+\.amazonaws\.com)/i;

export function allowsForeignHosts(query: string): boolean {
  return FOREIGN_HOST_PATTERN.test(String(query || ''));
}

/**
 * Does a search hit belong to the scanned domain?
 * Off-domain hits are only kept for templates that target a bucket/CDN.
 */
export function isRelevantHost(targetHost: string, urlHost: string, allowForeignIn = false): boolean {
  const target = String(targetHost || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  const hitHost = String(urlHost || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (!hitHost) return false;
  if (!target) return true;
  if (hitHost === target || hitHost.endsWith(`.${target}`)) return true;
  return allowForeignIn;
}

/** Severity ceiling + volume + signal strength, clamped to 0-100. */
export function scoreFindings(
  severity: DorkSeverity,
  findingCount: number,
  signalWeight = 0,
  contentWeight = 0
): number {
  if (!Number.isFinite(findingCount) || findingCount <= 0) return 0;
  const base = SEVERITY_BASE[normalizeSeverity(severity)];
  const volume = Math.min(18, findingCount * 6);
  const signals = Math.max(0, Math.min(12, Math.round(signalWeight)));
  const content = Math.max(0, Math.min(12, Math.round(contentWeight)));
  return Math.min(100, base + volume + signals + content);
}

/**
 * Turn one search response into a dashboard row: status, evidence and score.
 * Pure — no I/O — so the classification rules are directly testable.
 */
export function evaluateDork(
  dork: DorkTemplate,
  target: string,
  response: WebSearchResponse | null,
  error?: string
): DorkResult {
  const severity = normalizeSeverity(dork.severity);
  const targetHost = normalizeTarget(target);
  const query = buildDorkQuery(targetHost, dork.query);

  const base: Omit<
    DorkResult,
    'status' | 'details' | 'resultsCount' | 'findings' | 'score' | 'probed' | 'contentHits'
  > = {
    id: dork.id,
    title: dork.title,
    category: dork.category,
    severity,
    query,
    engine: response?.engine ?? null,
    backend: response?.backend ?? null,
    cached: !!response?.cached,
    attempts: 1,
    elapsedMs: response?.elapsedMs ?? 0,
    timestamp: new Date().toISOString(),
  };

  if (!response) {
    return {
      ...base,
      status: 'Error',
      // One line: a Playwright stack in a table cell is unreadable.
      details: `Search failed: ${summarizeSearchError(error) || 'no response'}`,
      resultsCount: 0,
      findings: [],
      score: 0,
      probed: 0,
      contentHits: 0,
    };
  }

  const allowForeign = allowsForeignHosts(query);
  const onDomain: DorkFinding[] = [];
  const offDomain: DorkFinding[] = [];

  for (const hit of response.results) {
    const urlHost = hostOf(hit.url);
    const signals = detectSignals(`${hit.title} ${hit.snippet} ${hit.url}`);
    const relevant = isRelevantHost(targetHost, urlHost, allowForeign);
    const finding: DorkFinding = {
      url: hit.url,
      title: hit.title,
      snippet: hit.snippet,
      host: urlHost,
      filetype: filetypeOf(hit.url),
      signals: signals.map((s) => s.label),
      foreign: !relevant,
    };
    if (relevant) {
      if (onDomain.length < MAX_FINDINGS_PER_DORK) onDomain.push(finding);
    } else if (offDomain.length < 3) {
      offDomain.push(finding);
    }
  }

  if (onDomain.length > 0) {
    const signalWeight = new Set(onDomain.flatMap((f) => f.signals)).size * 3;
    const where = onDomain
      .slice(0, 3)
      .map((f) => `${f.host}${f.filetype ? ` (.${f.filetype})` : ''}`)
      .join(', ');
    return {
      ...base,
      status: 'Vulnerable',
      details: `${onDomain.length} on-domain hit(s): ${where}`,
      resultsCount: onDomain.length,
      findings: onDomain,
      score: scoreFindings(severity, onDomain.length, signalWeight),
      probed: 0,
      contentHits: 0,
    };
  }

  return {
    ...base,
    status: 'Secure',
    details: offDomain.length
      ? `No ${targetHost || 'target'} hits; backend returned ${offDomain.map((f) => f.host).join(', ')}`
      : 'No results returned by the search backend.',
    resultsCount: 0,
    findings: [],
    score: 0,
    probed: 0,
    contentHits: 0,
  };
}

// ─── Content probes (fetched result bodies) ────────────────────────────────

/**
 * Merge body-level evidence into a dashboard row.
 *
 * The search layer can only judge title/snippet/url; this is where the actual
 * page source is scored: exploit signals (`SIGNAL_RULES`) plus the operator's
 * keywords, each with an excerpt for the report. Pure, so the merge rules are
 * testable without fetching anything.
 */
export function applyProbes(result: DorkResult, probes: PageProbe[]): DorkResult {
  const findings = result.findings || [];
  if (!findings.length || !Array.isArray(probes) || !probes.length) return result;

  const byUrl = new Map<string, PageProbe>();
  for (const probe of probes) {
    if (probe?.url) byUrl.set(probe.url, probe);
  }

  let probed = 0;
  let contentHits = 0;
  let contentWeight = 0;

  const merged: DorkFinding[] = findings.map((finding) => {
    const probe = byUrl.get(finding.url);
    if (!probe) return finding;

    const bodySignals = probe.ok ? detectSignals(probe.text).map((rule) => rule.label) : [];
    const keywordHits = probe.ok ? probe.keywords || [] : [];
    if (probe.ok) probed += 1;
    if (bodySignals.length || keywordHits.length) contentHits += 1;
    contentWeight += new Set(bodySignals).size * 2 + keywordHits.length;

    const content: DorkFindingContent = {
      ok: probe.ok,
      status: probe.status,
      bytes: probe.bytes,
      contentType: probe.contentType,
      signals: bodySignals,
      keywords: keywordHits,
      evidence: probe.ok ? probe.evidence || [] : [],
      ...(probe.error ? { error: probe.error } : {}),
    };

    return {
      ...finding,
      // Body findings are stronger evidence than snippet guesses — keep both.
      signals: [...new Set([...finding.signals, ...bodySignals])],
      content,
    };
  });

  const signalWeight = new Set(merged.flatMap((f) => f.signals)).size * 3;
  const notes: string[] = [];
  if (probed) notes.push(`content scan read ${probed} URL(s)`);
  if (contentHits) notes.push(`${contentHits} body match(es)`);

  return {
    ...result,
    findings: merged,
    score: scoreFindings(result.severity, merged.length, signalWeight, contentWeight),
    probed,
    contentHits,
    details: notes.length ? `${result.details} • ${notes.join(' • ')}` : result.details,
  };
}

/** Keywords found in a result's snippet — used when probing is off. */
export function keywordHitsInResult(result: DorkResult, keywords: string[]): string[] {
  if (!result?.findings?.length || !keywords?.length) return [];
  const hits = new Set<string>();
  for (const finding of result.findings) {
    const text = `${finding.title} ${finding.snippet} ${finding.url}`;
    for (const keyword of scanTextForKeywords(text, keywords).keywords) hits.add(keyword);
  }
  return [...hits];
}

// ─── Report aggregation (pure) ─────────────────────────────────────────────

/**
 * 0-100 exposure score for the whole scan.
 *
 * 70% severity-weighted share of templates that found something (a Critical
 * leak counts 4x a Low one), 30% the strongest single finding — so one critical
 * hit on a small template list still registers.
 */
export function computeRiskScore(results: DorkResult[]): number {
  const scored = (results || []).filter((r) => r.status === 'Vulnerable' || r.status === 'Secure');
  if (!scored.length) return 0;

  const weightOf = (r: DorkResult) => SEVERITY_WEIGHT[normalizeSeverity(r.severity)];
  const total = scored.reduce((sum, r) => sum + weightOf(r), 0) || 1;
  const hit = scored.filter((r) => r.status === 'Vulnerable').reduce((sum, r) => sum + weightOf(r), 0);
  const topScore = scored.reduce((max, r) => Math.max(max, r.score), 0);

  return Math.round(Math.min(100, (hit / total) * 70 + (topScore / 100) * 30));
}

/** Host roll-up for the report header ("which hosts keep showing up"). */
export function rollUpHosts(results: DorkResult[]): DorkScanHost[] {
  const map = new Map<string, { hits: number; dorks: Set<string> }>();
  for (const result of results || []) {
    for (const finding of result.findings || []) {
      if (finding.foreign) continue;
      const entry = map.get(finding.host) || { hits: 0, dorks: new Set<string>() };
      entry.hits += 1;
      entry.dorks.add(result.title);
      map.set(finding.host, entry);
    }
  }
  return [...map.entries()]
    .map(([host, value]) => ({ host, hits: value.hits, dorks: [...value.dorks] }))
    .sort((a, b) => b.hits - a.hits || a.host.localeCompare(b.host));
}

/** Totals + severity histogram + host roll-up for a finished scan. */
export function summarizeScan(results: DorkResult[]): {
  totals: DorkScanTotals;
  severity: Record<DorkSeverity, number>;
  hosts: DorkScanHost[];
} {
  const list = results || [];
  const severity: Record<DorkSeverity, number> = { Critical: 0, High: 0, Medium: 0, Low: 0 };
  for (const result of list) {
    if (result.status === 'Vulnerable') severity[normalizeSeverity(result.severity)] += 1;
  }

  const hosts = rollUpHosts(list);
  const urls = new Set<string>();
  for (const result of list) {
    for (const finding of result.findings) urls.add(finding.url);
  }

  return {
    totals: {
      dorks: list.length,
      scanned: list.filter((r) => r.status !== 'Skipped').length,
      vulnerable: list.filter((r) => r.status === 'Vulnerable').length,
      secure: list.filter((r) => r.status === 'Secure').length,
      errors: list.filter((r) => r.status === 'Error').length,
      skipped: list.filter((r) => r.status === 'Skipped').length,
      findings: list.reduce((sum, r) => sum + r.resultsCount, 0),
      uniqueFindings: urls.size,
      uniqueHosts: hosts.length,
      probed: list.reduce((sum, r) => sum + (r.probed || 0), 0),
      contentHits: list.reduce((sum, r) => sum + (r.contentHits || 0), 0),
      keywordDorks: list.filter((r) => r.category === KEYWORD_CATEGORY).length,
      autoDorks: list.filter((r) => r.category === AUTO_CATEGORY).length,
      retried: list.filter((r) => (r.attempts || 1) > 1).length,
      riskScore: computeRiskScore(list),
    },
    severity,
    hosts: hosts.slice(0, 25),
  };
}

// ─── Scan-to-scan delta (pure) ─────────────────────────────────────────────

/** Delta with no baseline — the shape every report carries when it is first. */
export function emptyDelta(): DorkScanDelta {
  return {
    comparedTo: null,
    previousRiskScore: null,
    riskDelta: 0,
    newFindings: [],
    resolvedFindings: [],
    persisting: 0,
    newHosts: [],
    regressedTemplates: [],
    fixedTemplates: [],
  };
}

/**
 * On-domain findings keyed by their stable URL key, so the same page found by
 * two templates (or re-found on a later run) compares equal.
 */
function collectFindings(results: DorkResult[] | undefined): Map<string, DeltaFinding> {
  const map = new Map<string, DeltaFinding>();
  for (const result of results || []) {
    for (const finding of result?.findings || []) {
      if (finding.foreign) continue;
      const key = normalizeUrlKey(finding.url);
      if (!key || map.has(key)) continue;
      map.set(key, {
        url: finding.url,
        host: finding.host || hostOf(finding.url),
        severity: normalizeSeverity(result.severity),
        template: result.title,
      });
    }
  }
  return map;
}

/**
 * Compare this scan with the previous one for the same target.
 *
 * The dashboard uses this to answer the only question that matters on a repeat
 * run: *what is new since last time?* Without a baseline (`previous` null, or a
 * report from another target) the delta is empty rather than "all new".
 */
export function diffScanReports(
  previous: DorkScanReport | null | undefined,
  current: DorkScanReport
): DorkScanDelta {
  if (!previous || !Array.isArray(previous.results)) return emptyDelta();

  const currentFindings = collectFindings(current?.results);
  const previousFindings = collectFindings(previous.results);

  const newFindings: DeltaFinding[] = [];
  let persisting = 0;
  for (const [key, finding] of currentFindings) {
    if (previousFindings.has(key)) persisting += 1;
    else newFindings.push(finding);
  }
  // Worst first — the top of the list is what the operator should read.
  newFindings.sort(
    (a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] || a.host.localeCompare(b.host)
  );

  const resolvedFindings = [...previousFindings.entries()]
    .filter(([key]) => !currentFindings.has(key))
    .map(([, finding]) => finding)
    .sort((a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] || a.host.localeCompare(b.host));

  const previousHosts = new Set([...previousFindings.values()].map((f) => f.host).filter(Boolean));
  const newHosts = [...new Set([...currentFindings.values()].map((f) => f.host).filter(Boolean))]
    .filter((host) => !previousHosts.has(host))
    .sort();

  // Template-level movement, independent of result ordering or dedupe.
  const previousStatus = new Map(previous.results.map((result) => [result.id, result.status]));
  const regressedTemplates: string[] = [];
  const fixedTemplates: string[] = [];
  for (const result of current?.results || []) {
    const was = previousStatus.get(result.id);
    if (was === 'Secure' && result.status === 'Vulnerable') regressedTemplates.push(result.title);
    else if (was === 'Vulnerable' && result.status === 'Secure') fixedTemplates.push(result.title);
  }

  const previousRiskScore = previous.totals?.riskScore ?? 0;
  const currentRiskScore = current.totals?.riskScore ?? 0;

  return {
    comparedTo: previous.finishedAt || previous.startedAt || null,
    previousRiskScore,
    riskDelta: currentRiskScore - previousRiskScore,
    newFindings,
    resolvedFindings,
    persisting,
    newHosts,
    regressedTemplates,
    fixedTemplates,
  };
}

// ─── Orchestrator ──────────────────────────────────────────────────────────

export interface RunDorkScanOptions {
  target: string;
  /** Raw client payload — sanitised before use. */
  dorks: unknown;
  /**
   * Operator keywords. Each keyword becomes its own `site:<target> "phrase"`
   * template *and* is matched against every fetched result body.
   */
  keywords?: unknown;
  /** Fetch each result URL and scan the body for exploits (default true). */
  probe?: boolean;
  /** Result URLs fetched per template (default 5, max 10). */
  probeLimit?: number;
  concurrency?: number;
  /** Delay between template starts (ms) to stay friendly to the proxy. */
  delayMs?: number;
  /**
   * Also generate the target-derived `site:*.<host>` sweep templates. This is
   * the part of the scan the static library cannot express.
   */
  auto?: boolean;
  /** Max auto-discovery templates (default 6, floor/cap enforced). */
  autoLimit?: number;
  /** Retries per template after a failed search (default 1, max 3). */
  retries?: number;
  /** Backoff step between retries, multiplied by the attempt (default 400ms). */
  retryDelayMs?: number;
  /** `severity` (default) runs the worst templates first; `library` keeps order. */
  order?: 'severity' | 'library';
  /** Previous report for the same target — enables `report.delta`. */
  previous?: DorkScanReport | null;
  num?: number;
  engine?: WebSearchOptions['engine'];
  signal?: AbortSignal;
  /** Injectable search (defaults to `webSearch`). */
  search?: (query: string, opts: WebSearchOptions) => Promise<WebSearchResponse | null>;
  /** Injectable error reader (defaults to `getLastWebSearchError`). */
  errorOf?: () => string | null;
  /** Injectable URL prober (defaults to `probeUrl`) — tests pass a stub. */
  prober?: ProbeManyOptions['prober'];
  onStart?: (meta: {
    target: string;
    total: number;
    concurrency: number;
    keywords: string[];
    probe: boolean;
    auto: boolean;
    retries: number;
  }) => void;
  onProgress?: (result: DorkResult, completed: number, total: number) => void;
}

/**
 * Parallel HTTP calls are fine on the SERP backend; the pooled Scraping
 * Browser page can only navigate one URL at a time.
 */
export function defaultConcurrency(backend: string | null = webSearchStatus().backend): number {
  return backend === 'serp' ? 4 : 1;
}

function skippedResult(template: DorkTemplate, target: string): DorkResult {
  return {
    id: template.id,
    title: template.title,
    category: template.category,
    severity: normalizeSeverity(template.severity),
    query: buildDorkQuery(target, template.query),
    status: 'Skipped',
    details: 'Scan stopped before this template ran.',
    resultsCount: 0,
    findings: [],
    score: 0,
    engine: null,
    backend: null,
    cached: false,
    probed: 0,
    contentHits: 0,
    attempts: 0,
    elapsedMs: 0,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Row for a template the run could not search at all — the backend rejected
 * every request (suspended zone, dead CDP socket), so the template is neither
 * clean nor skipped: it is unknown.
 */
function unavailableResult(template: DorkTemplate, target: string, reason: string): DorkResult {
  return {
    id: template.id,
    title: template.title,
    category: template.category,
    severity: normalizeSeverity(template.severity),
    query: buildDorkQuery(target, template.query),
    status: 'Error',
    details: `Search unavailable: ${reason}`,
    resultsCount: 0,
    findings: [],
    score: 0,
    engine: null,
    backend: null,
    cached: false,
    probed: 0,
    contentHits: 0,
    attempts: 0,
    elapsedMs: 0,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Run every template against the target and return a report shaped exactly like
 * the dashboard rows, plus totals/severity/hosts for the charts.
 */
export async function runDorkScan(opts: RunDorkScanOptions): Promise<DorkScanReport> {
  const status = webSearchStatus();
  const target = normalizeTarget(opts.target);
  if (!target) throw new Error(`Invalid target domain: ${String(opts.target ?? '')}`);

  const keywords = extractKeywords(opts.keywords);
  const libraryDorks = sanitizeDorks(opts.dorks);
  const seenIds = new Set(libraryDorks.map((d) => d.id));
  const keywordDorks = buildKeywordDorks(keywords).filter((d) => !seenIds.has(d.id));
  for (const dork of keywordDorks) seenIds.add(dork.id);
  // Auto-discovery is the target-derived half: `site:*.<host>` sweeps the
  // library can never contain because they depend on the domain.
  const autoDorks = (opts.auto ? buildAutoDorks(target, opts.autoLimit) : []).filter(
    (d) => !seenIds.has(d.id)
  );
  const dorks = [...libraryDorks, ...keywordDorks, ...autoDorks];
  if (!dorks.length) throw new Error('No dork templates supplied');

  const concurrency = Math.max(
    1,
    Math.min(8, Math.floor(opts.concurrency ?? defaultConcurrency(status.backend)))
  );
  const delayMs = Math.max(0, Math.min(10000, Math.floor(opts.delayMs ?? 0)));
  const retries = Math.max(0, Math.min(3, Math.floor(Number(opts.retries ?? 1) || 0)));
  const retryDelayMs = Math.max(0, Math.min(10000, Math.floor(Number(opts.retryDelayMs ?? 400) || 0)));
  const search = opts.search || ((query, options) => webSearch(query, options));
  const errorOf = opts.errorOf || getLastWebSearchError;

  // Content probing: read the body of every result URL so a leak that the
  // snippet hides is still caught. Off by explicit `probe: false`.
  const probe = opts.probe !== false;
  const probeLimit = Math.max(
    1,
    Math.min(10, Math.floor(opts.probeLimit ?? MAX_PROBES_PER_DORK))
  );

  // Worst-first scheduling: if the operator stops early (or the proxy dies),
  // the Critical and High templates have already run. The report is still
  // re-sorted into library order below, so rows never jump between scans.
  const schedule =
    opts.order === 'library'
      ? [...dorks]
      : dorks
          .map((template, index) => ({ template, index }))
          .sort(
            (a, b) =>
              SEVERITY_WEIGHT[normalizeSeverity(b.template.severity)] -
                SEVERITY_WEIGHT[normalizeSeverity(a.template.severity)] || a.index - b.index
          )
          .map((entry) => entry.template);

  const startedAt = new Date();
  opts.onStart?.({
    target,
    total: dorks.length,
    concurrency,
    keywords,
    probe,
    auto: !!opts.auto,
    retries,
  });

  const results: DorkResult[] = [];
  let cursor = 0;
  let completed = 0;

  /** One search + probe pass for a template; the caller handles retries. */
  const attemptTemplate = async (template: DorkTemplate): Promise<DorkResult> => {
    const query = buildDorkQuery(target, template.query);
    let response: WebSearchResponse | null = null;
    let failure: string | undefined;

    try {
      response = await search(query, { engine: opts.engine, num: opts.num ?? 8 });
      if (!response) failure = errorOf() || 'no response';
    } catch (error: any) {
      failure = error?.message || String(error);
    }

    const result = evaluateDork(template, target, response, failure);
    if (!probe || result.status !== 'Vulnerable' || !result.findings.length) return result;

    const urls = [...new Set(result.findings.map((f) => f.url))].slice(0, probeLimit);
    if (!urls.length) return result;

    const probes = await probeMany(urls, {
      keywords,
      limit: probeLimit,
      // The SERP backend is HTTP and parallel; keep probing gentler than the
      // search fan-out so a small site is not hammered.
      concurrency: 2,
      signal: opts.signal,
      prober: opts.prober,
    });

    return applyProbes(result, probes);
  };

  /**
   * A suspended zone or a dead CDP socket answers 403 for every query, so two
   * consecutive auth failures are enough to stop paying a browser connect per
   * template: the rest of the schedule is reported as "search unavailable"
   * with the real cause instead of eight identical stacks.
   */
  const FATAL_STREAK_LIMIT = 2;
  let fatalStreak = 0;
  let fatalReason = '';

  /**
   * Turn one template into a dashboard row, retrying a failed search with
   * linear backoff. A transient timeout/429 should not silently drop a
   * Critical template from the report; `attempts` records what it cost.
   * Auth failures are *not* transient — retrying them only costs another
   * connect, so they burn no retry budget.
   */
  const runTemplate = async (template: DorkTemplate): Promise<DorkResult> => {
    if (fatalStreak >= FATAL_STREAK_LIMIT) {
      return unavailableResult(template, target, fatalReason || 'search backend rejected the request');
    }
    let attempt = 0;
    for (;;) {
      attempt += 1;
      const result = await attemptTemplate(template);
      const failed = result.status === 'Error';
      const fatal = failed && isFatalSearchError(result.details);
      if (fatal) {
        fatalStreak += 1;
        fatalReason =
          summarizeSearchError(String(result.details).replace(/^Search failed:\s*/, '')) ||
          'search backend rejected the request';
      } else if (!failed) {
        fatalStreak = 0;
      }
      if (!failed || fatal || attempt > retries || opts.signal?.aborted) {
        return { ...result, attempts: attempt };
      }
      await sleep(retryDelayMs * attempt);
    }
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      if (opts.signal?.aborted) return;
      const index = cursor++;
      if (index >= schedule.length) return;
      if (delayMs && index > 0) await sleep(delayMs);
      if (opts.signal?.aborted) return;

      const result = await runTemplate(schedule[index]);
      if (opts.signal?.aborted) return;

      results.push(result);
      completed += 1;
      opts.onProgress?.(result, completed, dorks.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, schedule.length) }, () => worker()));

  const covered = new Set(results.map((r) => r.id));
  for (const template of dorks) {
    if (!covered.has(template.id)) results.push(skippedResult(template, target));
  }

  // Dashboard order must follow the library order, not completion order.
  const order = new Map(dorks.map((template, index) => [template.id, index]));
  results.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const finishedAt = new Date();
  const summary = summarizeScan(results);
  const report: DorkScanReport = {
    target,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    elapsedMs: finishedAt.getTime() - startedAt.getTime(),
    search: {
      enabled: status.enabled,
      backend: status.backend,
      engine: opts.engine || status.engine,
      // Present only when the backend rejected the run (suspended zone, 401).
      ...(fatalReason ? { error: fatalReason } : {}),
    },
    keywords,
    probe: { enabled: probe, urlsFetched: summary.totals.probed, limit: probeLimit },
    auto: { enabled: !!opts.auto, generated: autoDorks.length },
    retries: {
      max: retries,
      spent: results.reduce((sum, r) => sum + Math.max(0, (r.attempts || 1) - 1), 0),
    },
    delta: emptyDelta(),
    ...summary,
    results,
  };

  // Self-referential by nature: the delta needs the finished report.
  report.delta = diffScanReports(opts.previous, report);
  return report;
}

