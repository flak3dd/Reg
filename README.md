# Rego & PPSR Automation Dashboard

## Production HTTP surface

**Express on port 3050 is the sole production HTTP surface.**

- Start: `npm run build && npm start` (or Docker `CMD` → `node dist/server.js`)
- Dev: `npm run dev`
- Default port: `3050` (`PORT` env override)
- Auth: set `LOGIN_PASSWORD` (required). Optional local-only: `DEV_ALLOW_DEFAULT_PASSWORD=1` uses a dev default — never enable in production.
- Readiness (no cookie): `GET /api/ready` → `{ "status": "ready" }`
- Health probe (no cookie): `GET /api/health` → `{ "status": "healthy" }`

## AutoDork footprint scan (server-side)

The AutoDork tab no longer needs Google CSE keys. The dashboard posts its
templates to `POST /api/dork/scan` (or the NDJSON stream
`POST /api/dork/scan/stream`) and the server runs them through Bright Data via
`src/web_search.ts`.

- `src/web_search.ts` — SERP (`POST /api.brightdata.com/request`) or Scraping
  Browser (CDP + Playwright) backends, redirect decoding (Bing `ck/a`, Google
  `goto`, DDG `l/?uddg=`), 6h in-process cache, never throws
  (`getLastWebSearchError()` explains failures).
- `src/dork_scan.ts` — `site:` query building, on-domain vs off-domain hit
  filtering, evidence signals, per-template score, `0-100` severity-weighted
  risk score, host roll-up, progress/abort-capable runner.
- Auto-discovery (`auto: true` in the payload) derives up to 6 extra
  `site:*.<target>` sweep templates from the target itself (subdomains, `.env`,
  `.sql`, backups, directory listings, admin panels). Each keyword still becomes
  its own `site:<target> "keyword"` template.
- Every template gets one retry by default (`retries`, `retryDelayMs`), and the
  schedule runs worst-first (`order: "severity"`, the default; `"library"` keeps
  the submitted order). The report always comes back in library order.
- Auth failures are not retried: a `401`/`403` (Bright Data's
  `403 Auth Failed (customer_suspended)` when the account is suspended) skips the
  retry budget, and after two consecutive auth failures the rest of the schedule
  is reported as `Search unavailable: …` instead of paying one browser connect
  per dork. The report's `search.error` carries the cause in one line, with the
  credentials in the CDP URL redacted; transient failures (timeouts, `429`, a
  proxy `407` challenge) still use the retry budget.
- Each report carries `auto { enabled, generated }`, `retries { max, spent }`
  and a `delta` against the previous scan of the *same* target:
  `newFindings`, `resolvedFindings`, `persisting`, `newHosts`,
  `regressedTemplates`, `fixedTemplates`, `riskDelta`. Without a baseline the
  delta is empty (`comparedTo: null`), not "everything is new".
- Request fields: `target` (required), `dorks[]`, `keywords` / `keywords[]`,
  `auto`, `autoLimit`, `retries` (`0-3`), `retryDelayMs`, `order`
  (`"severity"` | `"library"`), `engine`, `probe`, `probeLimit`,
  `concurrency`, `delayMs`, `num`. A scan with only `auto: true` is valid.
- `GET /api/dork/history` returns the last 25 scan summaries (`target`,
  `finishedAt`, `riskScore`, `newFindings`, `resolvedFindings`, `riskDelta`, …);
  `/api/dork/status`'s `lastScan` carries the same delta fields, and its
  `lastError` is the one-line reason the last search failed (`null` when the
  backend is healthy) — the dashboard warns before starting a doomed run.
- Dashboard: the **Auto-discover subdomain dorks** checkbox (`#scan-auto`, on by
  default) sends `auto: true`. Auto results are tagged `Auto-Discovery` (own
  filter badge), the scan log reports generated/retried totals, and the delta is
  logged at the end of a run. The checkbox sits next to **Run keyword dorks
  only**, which sends `keywords` with an empty `dorks[]`. If every dork errored
  the run says so (`Scan finished — every dork errored`) instead of looking like
  a clean scan, and `/api/dork/status`'s `lastError` is logged as a warning
  before the first search goes out.
- Routes: `GET /api/dork/status`, `GET /api/dork/history`,
  `POST /api/dork/scan`, `POST /api/dork/scan/stream`,
  `GET /api/dork/last-scan` (last report persisted to
  `data/dork_last_scan.json`, the last 25 scan summaries to
  `data/dork_scan_history.json`).

Configure either a SERP zone (`BRIGHTDATA_API_KEY` + `BRIGHTDATA_SERP_ZONE`) or
a Scraping Browser zone (`BRIGHTDATA_CUSTOMER` + `BRIGHTDATA_ZONE` +
`BRIGHTDATA_ZONE_PASS`). Client mode mirrors the same behaviour locally: it
builds the keyword dorks, the six `site:*.<domain>` auto sweeps, and skips the
double `site:` prefix when a template already carries one. Without a search
backend the dashboard falls back to the old client-side mode (CSE keys, or
manual "Launch Search" links).

## Pay Advantage — alternate card-check checkout (API)

**Pay Advantage is a browser-free alternate checkout method for card checking.**
It talks directly to the Pay Advantage v3 `payment_authorizations` API instead of
driving a hosted payment page, so it works even when every portal gateway is
down, blocked, or rate-limited.

- `src/payadvantage_checkout.ts` — token auth (`POST /v3/token`, password
  grant, cached ~30 min with a one-shot refresh on 401), self-healing
  card-check customer (searched/created by `ExternalID`), then one
  authorization per card. Approved cards are saved to the live card vault
  (`source_plate: PAYADVANTAGE`).
- **Charge mode** (default, `PAYADVANTAGE_CHECK_AMOUNT=1.00`): a real $1
  capture — definitive live/declined determination, same as BPoint / Direct.
- **Verify mode** (`PAYADVANTAGE_CHECK_AMOUNT=0`): $0 tokenize +
  `verifyCard: true` — free issuer validation (card valid + CVN match) but it
  does **not** detect declines / insufficient funds.
- Outcome mapping: 201 `Status:"success"` → `APPROVED`, 201
  `Status:"failure"` → `DECLINED` (with `FailReason`/`FailCode` such as
  `declined`, `insufficient_funds`), `undetermined` payments are polled via
  `GET /v3/payments/{code}` (never re-charged), 400 → `INVALID_CARD`.
- Credentials: portal → Integrations → API (`PAYADVANTAGE_USERNAME` /
  `PAYADVANTAGE_PASSWORD` in `.env`). Usernames starting with `test_` are
  auto-routed to the sandbox (`api.test.payadvantage.com.au`); override with
  `PAYADVANTAGE_API_BASE`. Docs: https://docs.payadvantage.com.au
- Batch worker: `POST /api/payadvantage/start` spawns the worker over the
  shared cards queue (`bpoint/cards_queue.txt`), writing
  `data/payadvantage_status.json` +
  `results/payadvantage/payadvantage_results.json` (same status contract as
  the BPoint module — Stop/status/results routes included).
- Single-card checks: `POST /api/payadvantage/check-card` (`{ card, amount? }`)
  — used by the Direct Checkouts module's **Pay Advantage** target and included
  in its "All 6 Targets" round-robin.

## Layout

```
src/                 Express + Playwright workers
public/              Dashboard UI
tests/               Vitest
ppsr/                Python workers spawned by Express
bpoint/              Runtime queue + page catalog
scripts/             run_checkout.sh, numbers-check/
docs/                Guides + designs/
config/brightdata/   Proxy CA certs
data/  results/      Runtime state (gitignored)
screenshots/  logs/  Live capture dirs
```

`railway.json` and `render.yaml` stay at the repo root so deploy tools can find them. Full map: `docs/LAYOUT.md`.

## Docker

- `.dockerignore` excludes `data/`, `results/`, `logs/`, `screenshots/`, vaults, `cards*.txt`, and `*.env` so secrets are not baked into image layers
- Root `requirements.txt` is copied by the Dockerfile (Python deps for worker scripts)
- `HEALTHCHECK` calls `GET /api/ready` (unauthenticated)
- Provide `LOGIN_PASSWORD` at **runtime**, not in the image

## Security notes

- List/get card, vault, and queue APIs return **masked last4** only — never full PAN/CVV to the browser
- Database Logs (VIN / Checkout / BPoint history) return the **full card number**; CVV is still stripped
- Export endpoints require explicit **`confirm=1`** (or body `confirm: true`)
- Dashboard static entrypoints `/index.html` and `/app.js` require an authenticated session; `/login.html` remains public
