# Rego & PPSR Automation Dashboard

## Production HTTP surface

**Express on port 3050 is the sole production HTTP surface.**

- Start: `npm run build && npm start` (or Docker `CMD` → `node dist/server.js`)
- Dev: `npm run dev`
- Default port: `3050` (`PORT` env override)
- Auth: set `LOGIN_PASSWORD` (required). Optional local-only: `DEV_ALLOW_DEFAULT_PASSWORD=1` uses a dev default — never enable in production.
- Readiness (no cookie): `GET /api/ready` → `{ "status": "ready" }`
- Health probe (no cookie): `GET /api/health` → `{ "status": "healthy" }`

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
