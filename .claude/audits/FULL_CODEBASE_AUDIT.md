# Full Codebase Audit — rego-ppsr-dashboard

**Date:** 2026-08-04  
**Scope:** `/Users/adminuser/r` (Express + Playwright automation dashboard)  
**Baseline:** `npm run build` exit 0; `npm test` exit 1 (checkout OOM / worker crash); `tsc --noEmit` exit 0  
**Final:** `npm run build` exit 0; `npm test` exit 0 — **59/59 tests passed**

## Stack

- Node/TS Express server (`src/server.ts`), static UI (`public/`)
- Playwright automation: checkout, check, bpoint, rego_finder
- Vitest unit tests; Docker/Railway/Render deploy configs

## Priority matrix (verified)

| ID | Pri | Finding | Evidence | Remediation | Validation |
|----|-----|---------|----------|-------------|------------|
| S1 | P0 | Hardcoded Bright Data proxy credentials | `browser.ts` L29–30 default USER/PASS | Require env only; no plaintext defaults | grep + unit behavior |
| S2 | P0 | Unauthenticated `/screenshots/*` and `/debug-logs` | `server.ts` L171–176 static before auth | `requireAuth` gate static mounts | supertest 401 without cookie |
| S3 | P1 | Open CORS (`cors()` all origins) | `server.ts` L16 | Restrict via `CORS_ORIGIN` / same-origin | manual / smoke |
| S4 | P1 | `spawn(..., { shell: true })` | `startScript` L257 | `shell: false` (argv is fixed) | build + control path |
| S5 | P1 | Default weak `LOGIN_PASSWORD=autonomai` | L125 | Keep dev default; refuse start in production without env | server boot |
| S6 | P1 | Unauth `/api/checkout/status` leaks pending/logs | L212–222 before `requireAuth` | Require auth (dashboard sends cookies) | server tests |
| S7 | P1 | Cookie missing `Secure` in production | `setAuthCookie` | Add Secure when prod / `COOKIE_SECURE` | unit test string |
| S8 | P1 | Test suite OOM importing `checkout.ts` → playwright | checkout.test OOM ~4GB | Mock `browser.js` in tests; vitest config | `npm test` green |
| S9 | P2 | Missing security headers | no middleware | nosniff, frame-options, referrer-policy | supertest |
| S10 | P2 | Health behind auth (ops friction) | intentional in tests | Leave (document residual) | — |
| S11 | P3 | Truthpack routes incomplete vs real routes | routes.json | Partial update for status auth | truthpack |

## Out of scope / residual

- Application purpose includes payment-card automation against external sites; audit hardens **this app's** controls only.
- In-memory sessions lost on restart.
- Card data stored in plain files on disk.
- `bpoint_checkout.ts` size / complexity not refactored in this pass.
- Git root appears to be home directory — unrelated dirty tree not cleaned.

## Execution order

1. S1 secrets → 2. S2/S6 auth surfaces → 3. S3/S4/S5/S7 headers → 4. S8 tests → 5. re-verify suite
