# rego-ppsr-dashboard-standalone

A self-contained, bare-metal copy of the **rego-ppsr-dashboard** ("Nexus" Command Center). It runs entirely from this directory — Express dashboard server + WebSocket status feeds + CLI, with every checkout/scan pipeline included. Nothing here depends on the original repo at runtime; there is no symlink back to `/Users/adminuser/r`.

## What's included (all checkouts)

- **Dashboard server** (`src/server.ts`) — Express + WebSocket hub on port 3050. Serves the public UI (hub portal → module cards) and a large REST API surface: status/ping, deck & card management, WA rego plate scan control, WAREGO checkout, Pay Advantage, BikeFacts, BoatFacts, PPSR, bin lookup, handoff flow, payment flow, portbeacon, receipts, etc. Plus live SSE/WebSocket status broadcasts.
- **WA Rego finder** (`src/rego_finder.ts`) — Playwright plate scanner against `online.transport.wa.gov.au` account lookup. Writes hits to `results/wa_scanner/wa_hits.txt`.
- **WAREGO checkout** (`src/checkout.ts`, `src/checkout_helpers.ts`, `src/seams.ts`, `src/browser.ts`) — Playwright card checkout with card live/dead classification, screenshots, card queue, live card vault, and routing to PPSR dead-card queue (`ppsr/input_cards.txt`).
- **Direct checkout (Top 5)** (`src/direct_checkout.ts`) — WA DoT rego gateway + BPoint direct portals (TriCare, St John, CommBank, Restoration).
- **BikeFacts checkout** (`src/checkout_bikefacts.ts`) — bikefacts.com.au PPSR bike-history report card-check lane (real browser checkout against the payment form).
- **BoatFacts checkout** — **shares the same BikeFacts worker**. The server's `/api/boatfacts/*` routes proxy to the same `bikefacts` process. There is no dedicated boatfacts worker. Stimulus: ⛵ hub card in the UI (PPSR boat-history report via HIN). Set `BIKEFACTS_BASE_URL` for both.
- **Pay Advantage** (`src/payadvantage_checkout.ts`) — REST-only card check via `payment_authorizations` v3 API (charge or $0 verify mode).
- **BIN lookup / card intelligence** (`src/bin_lookup.ts`) — BIN prefix database + PAN intelligence, transaction enrichment.
- **Orchestrators** — `src/payment_flow.ts` (PAYADV → PPSR → WAREGO pipeline), `src/handoff_flow.ts` (PPSR→BikeFacts, and PPSR→WA Rego→BikeFacts handoff).
- **Process runner** (`src/process_runner.ts`) + **superserve_runner** (`src/superserve_runner.ts`) for spawning Playwright/Python workers (incl. `@superserve/sdk` microVMs, optional).
- **Fingerprint rotation** (`src/fingerprint.ts`) + **stealth browser** (`src/browser.ts`) with Bright Data proxy pool, anti-detect context patches.
- **CLI** (`src/cli.ts`) — first-class commands: `checkout`, `stop`, `status`, `flow:start/stop/status`, `scan`.
- **Public UI** (`public/`) — `index.html` hub portal, `app.js` dashboard, styles, assets, Chart.js vendor.
- **Data skeleton** — `data/`, `results/`, `screenshots/`, `ppsr/`, `logs/`, `bpoint/` directories pre-created (empty). Real runs populate these.
- **Tests** — not copied (standalone is a runnable artifact; tests remain in the original repo).

## Quick start (from this directory)

```bash
npm install
npm run build            # tsc → dist/
npm start                # node dist/server.js  (port 3050)
```

Or watch-mode dev:

```bash
npm run dev              # tsx watch src/server.ts
```

Then open `http://localhost:3050`. Login with the password from `.env` (default bootstrap uses `DEV_ALLOW_DEFAULT_PASSWORD=1` → `autonomai`).

CLI examples (no server required):

```bash
npx tsx src/cli.ts checkout --plates "1BOG659\n1BOG801" --term 12
npx tsx src/cli.ts scan --start --workers 5
npx tsx src/cli.ts flow:start --cards "Harry Anderson|4631770080000000|12|28|000"
npx tsx src/cli.ts flow:status
npx tsx src/cli.ts flow:stop
```

## BikeFacts vs BoatFacts — both checkout lanes now in standalone

- **BikeFacts (`bikefacts.com.au` / `www.bikefacts.com.au`)** — `src/checkout_bikefacts.ts` worker, `BIKEFACTS_BASE_URL` (default `https://www.bikefacts.com.au`). Real browser checkout against the payment form. Hub card 🚲. Server routes: `/api/bikefacts/*`.
- **BoatFacts (`boatfacts.com.au`)** — ⛵ hub card, "Live single-card checkout to boatfacts.com.au — PPSR boat-history report (HIN)". **Shares the same `bikefacts` worker** (no separate worker). Server routes: `/api/boatfacts/*` proxy to the same `bikefacts` process — same status/results files, same shared cards queue (`bpoint/cards_queue.txt`). Only one `bikefacts` process runs at a time. With `BIKEFACTS_BASE_URL=https://www.bikefacts.com.au`, both `www.bikefacts.com.au` and `boatfacts.com.au` card checkout run through this worker. Set `BIKEFACTS_BASE_URL` to a different base if you want BoatFacts to target elsewhere. Site errors (HTTP 500 on payment submit) surface `SITE ERROR` badge with boatfacts.com.au outage wording — card NOT tested, re-run when the site recovers.

## Env / secrets

The shipped `.env` is a bootstrap with no real secrets. Populate your own credentials (Pay Advantage username/password, Bright Data, SUPERSERVE_API_KEY, BIKEFACTS_BASE_URL if you want live checkout) before running checkout flows. The real repo's `.env.example` is a good template.

## Build note

The server is the entry point. `npm run build` emits `dist/*.js` via `tsc` (module: NodeNext). Workers/scripts (`checkout.ts`, `rego_finder.ts`, `checkout_bikefacts.ts`, etc.) are launched at runtime via `tsx` from `node_modules/.bin/tsx` (see `src/server.ts` `TSX` path and `src/cli.ts`).

## Origin

This is a verbatim copy of `src/*.ts` + `public/` + support files from `/Users/adminuser/r` (the `rego-ppsr-dashboard` repo) into an independent directory. No symlinks, no runtime dependency on the original tree.
