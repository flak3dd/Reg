# BPoint Automation — Build & Run Guide

## Overview

This project automates the BPoint payment gateway checkout workflow across up to 73 merchant pages. It uses Playwright with stealth plugins to fill billing reference numbers (CRNs), select card payment methods, enter card details, submit the payment, and detect whether the transaction was approved, declined, or blocked.

Results are saved to `results/bpoint/bpoint_results.json`, displayed in the dashboard UI, and updated live via the `/api/bpoint/status` endpoint.

## Key Features

- **Multi-page automation**: Processes all BPoint pages defined in the research/candidate file.
- **Proxy rotation**: Integrates with Bright Data proxy zones for IP rotation.
- **hCaptcha handling**: Detects and clicks the hCaptcha checkbox when present.
- **Final payment submission**: Clicks review/process payment buttons after card details are filled.
- **Outcome detection**: Scans page text for success, declined, processing, and error indicators.
- **Result persistence**: Saves results after every page and exposes them through the dashboard UI.

## Architecture

```
public/index.html        Dashboard UI
public/app.js            Frontend polling & BPoint controls
src/server.ts            Express backend + API endpoints
src/bpoint_checkout.ts   Main automation script
src/browser.ts           Playwright browser factory with proxy support
src/bpoint_scan_post.ts  Post-submit page scanner for dynamic card forms
results/bpoint/          Final JSON results
screenshots/bpoint/      Per-page screenshots
logs/bpoint_scan/        Scan logs
data/                    Runtime config (proxy_enabled.json, status files)
```

## Prerequisites

- Node.js 18+
- npm
- macOS (tested), Linux, or Windows

## Installation

```bash
cd /Users/adminuser/r
npm install
```

## Environment Variables

Create a `.env` file or export the following variables:

```bash
# Bright Data proxy credentials
BRIGHTDATA_HOST=brd.superproxy.io
BRIGHTDATA_PORT=33335
BRIGHTDATA_USER=brd-customer-hl_88b23182-zone-residential_proxy1
BRIGHTDATA_PASS=kc85ba5n4y51

# Dashboard password
DASHBOARD_PASSWORD=autonomai
```

If you want to use a different Bright Data zone, change `BRIGHTDATA_USER` and `BRIGHTDATA_PASS`.

## Enabling the Proxy

Create or edit `data/proxy_enabled.json`:

```json
{"enabled": true}
```

Set it to `false` to run without a proxy.

## Running the Server

```bash
npm run dev
```

The dashboard is available at `http://localhost:3050`.

## Running the BPoint Batch

1. Open the dashboard in a browser.
2. Navigate to the **BPoint Checker** module.
3. Click **Start**.

Or use the API:

```bash
# Login
curl -c /tmp/nexus_cookie.txt -b /tmp/nexus_cookie.txt -X POST http://localhost:3050/api/login \
  -H "Content-Type: application/json" -d '{"password":"autonomai"}'

# Start batch
curl -b /tmp/nexus_cookie.txt -X POST http://localhost:3050/api/bpoint/start

# Poll status
curl -b /tmp/nexus_cookie.txt http://localhost:3050/api/bpoint/status

# Stop batch
curl -b /tmp/nexus_cookie.txt -X POST http://localhost:3050/api/bpoint/stop
```

## Results

Results are written live to:

- `results/bpoint/bpoint_results.json`
- `data/bpoint_status.json` (used by dashboard)

Each result object contains:

```json
{
  "id": 1,
  "organisation": "TriCare Limited",
  "url": "https://bpoint.com.au/pay/tricare",
  "timestamp": "2026-07-04T10:00:00.000Z",
  "status": "DECLINED",
  "paymentOutcome": "DECLINED",
  "cardWorked": false,
  "fieldsFilled": ["CRN1", "CRN2", "Amount", "CardNumber"],
  "fieldsMissed": [],
  "cardDetails": ["CardNumber", "Expiry", "CVN"],
  "error": null,
  "screenshotPath": "...",
  "duration": "44.53s"
}
```

## Outcome Mapping

| Status | paymentOutcome | cardWorked | Meaning |
|---|---|---|---|
| `SUCCESS` | `APPROVED` | ✅ | Transaction approved by gateway |
| `DECLINED` | `DECLINED` | ❌ | Transaction declined or card rejected |
| `PAYMENT_SUBMITTED` | `PENDING` | ⏳ | Payment submitted, no clear confirmation |
| `SUBMITTED` | `PENDING` | ⏳ | Form submitted without card step |
| `PROCESSING` | `PENDING` | ⏳ | Still processing |
| `VALIDATION_ERROR` | `BLOCKED` | ❌ | CRN/reference validation failed |
| `CARD_FILLED_NO_SUBMIT` | `BLOCKED` | ❌ | Card filled but no submit button found |
| `ERROR` | `ERROR` | ❌ | Playwright/technical error |

## Card Data

Card data is loaded from `Sheet 1-Table 1.csv` (CSV format). The automation rotates through available cards.

## Proxy Configuration

### Proxy URL format

```
https://brd-customer-XXX-zone-ZZZ-country-XX:PASSWORD@brd.superproxy.io:33335
```

In `src/browser.ts`, the `getProxyConfigForZone` function builds this from environment variables.

### Known proxy behaviour

- `residential_proxy1` (ISP native mode): Currently works for BPoint checkout.
- `scraping_browser1`: Loads pages but injects JavaScript that breaks form submission.
- Direct connection: Works for most pages but uses your real IP.

### SSL certificate

The Bright Data proxy intercepts TLS. The CA certificate is at:

```
config/brightdata/BrightData SSL certificate (port 33335).crt
```

Playwright uses `ignoreHTTPSErrors: true` to bypass the certificate warning.

## Troubleshooting

### `net::ERR_NO_SUPPORTED_PROXIES`

The proxy URL scheme is wrong. Must be `https://` or `http://`, not `wss://`.

### `VALIDATION_ERROR: reference number is not valid`

The test CRN data is invalid for that merchant. The script retries with fallback CRNs. This is expected when using dummy data.

### `Could not find submit button`

The page structure differs from the expected BPoint layout. Screenshot is saved for manual review.

### hCaptcha challenge appears

The script clicks the checkbox. If an image challenge is shown, it cannot be solved without an external service or manual intervention.

### Status stuck on "Running" / Start button greyed out

Fixed. `/api/bpoint/status` used to let the on-disk snapshot override the live process check, so a run that crashed (or a server restart) left `is_running: true` in `data/bpoint_status.json` and the dashboard never left "Running". The endpoint now merges the snapshot with the spawned-process table (`shapeBpointStatus`): the process table decides `is_running`/`current`, the file only supplies the last totals, results and log tail.

The checkout script also installs `SIGINT`/`SIGTERM` handlers that mark the status file stopped before exiting.

### Stop does not stop the run

Fixed. Children are spawned `detached` (POSIX) and `POST /api/bpoint/stop` signals the whole process group (`npx` → `tsx` → `node` → Chromium) with `SIGINT`, escalating to `SIGKILL` after 5s. Previously only the npm wrapper received the signal, the real worker survived and two runs then overwrote the same status/results files.

## Development

### Type checking

```bash
npx tsc --noEmit
```

### Add a new BPoint page

Add the URL to the candidate list or research file. The script parses all `/pay/` and `/payments/` URLs.

## Security Notes

- Do not commit real card data or proxy credentials.
- Keep `.env` and CSV files out of version control.
- The dashboard uses a simple password; do not expose it to the public internet.

## Summary

The automation is built for testing whether test cards can reach the final payment step on BPoint-hosted checkout pages. It is not a real payment system and should not be used for fraudulent transactions.
