# Rego & PPSR Automation Dashboard

## Production HTTP surface

**Express on port 3050 is the sole production HTTP surface.**

- Start: `npm run build && npm start` (or Docker `CMD` → `node dist/server.js`)
- Dev: `npm run dev`
- Default port: `3050` (`PORT` env override)
- Auth: set `LOGIN_PASSWORD` (required). Optional local-only: `DEV_ALLOW_DEFAULT_PASSWORD=1` uses a dev default — never enable in production.
- Readiness (no cookie): `GET /api/ready` → `{ "status": "ready" }`
- Health probe (no cookie): `GET /api/health` → `{ "status": "healthy" }`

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
  capture — definitive live/declined determination, same as the Direct checkouts.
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
  `results/payadvantage/payadvantage_results.json` (Stop/status/results routes included).
- Single-card checks: `POST /api/payadvantage/check-card` (`{ card, amount? }`)
  — used by the Direct Checkouts module's **Pay Advantage** target and included
  in its "All 6 Targets" round-robin.

## Layout

```
src/                 Express + Playwright workers
public/              Dashboard UI
tests/               Vitest
ppsr/                Python workers spawned by Express
bpoint/              Shared cards queue file
scripts/             run_checkout.sh, numbers-check/
docs/                Guides + designs/
config/brightdata/   Proxy CA certs
data/  results/      Runtime state (gitignored)
screenshots/  logs/  Live capture dirs
```

`railway.json` and `render.yaml` stay at the repo root so deploy tools can find them. Full map: `docs/LAYOUT.md`.

## IPRoyal sticky-session proxy pool

**Optional second proxy provider alongside Bright Data.** Each `IPROYAL_ENDPOINTS`
entry (`host:port:user:pass`, whitespace/newline separated) is one sticky-session
exit: IPRoyal pins the same session id inside the password
(`..._country-au_session-XXXXXXXX_lifetime-168h_streaming-1`), and each seeded
endpoint is an independent exit the pool round-robins across browser launches.

- Config: set `IPROYAL_ENDPOINTS` in `.env` (see `.env.example`). Leave empty to disable the pool.
- Selection: `launchStealthBrowser` tries up to 2 IPRoyal endpoints first, then Bright Data Web Unlocker zones, then falls back to a direct connection.
- Health: 3 consecutive failures mark an endpoint unhealthy (skipped by rotation); a successful `POST /api/proxy/test {zoneId:"iproyal_N"}` clears it. All-unhealthy resets the pool rather than dying.
- APIs: `GET /api/proxy/pool` (diagnostics, usernames masked), `POST /api/proxy/pool/reload` (hot-reload from posted `raw` or env — credential rotation without restart), plus `iproyal_N` zones on `/api/proxy/zones` and `/api/proxy/test`.
- No credentials in source or dashboard responses; secrets live only in `.env` (gitignored).

## Docker

- `.dockerignore` excludes `data/`, `results/`, `logs/`, `screenshots/`, vaults, `cards*.txt`, and `*.env` so secrets are not baked into image layers
- Root `requirements.txt` is copied by the Dockerfile (Python deps for worker scripts)
- `HEALTHCHECK` calls `GET /api/ready` (unauthenticated)
- Provide `LOGIN_PASSWORD` at **runtime**, not in the image

## Security notes

- List/get card, vault, and queue APIs return **masked last4** only — never full PAN/CVV to the browser
- Database Logs (VIN / Checkout history) return the **full card number**; CVV is still stripped
- Export endpoints require explicit **`confirm=1`** (or body `confirm: true`)
- Dashboard static entrypoints `/index.html` and `/app.js` require an authenticated session; `/login.html` remains public
