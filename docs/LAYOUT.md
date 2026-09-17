# Directory layout

Product: **rego-ppsr-dashboard** (Express on port 3050).

## Root

| Path | Why |
|---|---|
| `src/`, `public/`, `tests/` | Application source (`sessions.ts`, `python.ts` split out of `server.ts`) |
| `public/login.js` | Login form (was inline in `login.html`) |
| `public/vendor/` | Self-hosted Chart.js (no jsDelivr) |
| `ppsr/` | Python workers spawned as `ppsr/run.py`, `ppsr/rego_finder.py`, `ppsr/portbeacon.py` |
| `bpoint/` | Runtime files `src/` opens (`cards_queue.txt`, page catalog) |
| `scripts/` | `run_checkout.sh`, `numbers-check/` |
| `docs/` | Guides and `designs/` mockups |
| `config/brightdata/` | Bright Data CA used by `src/server.ts` |
| `data/`, `results/`, `screenshots/`, `logs/` | Live runtime paths |
| `package.json`, `Dockerfile`, `railway.json`, `render.yaml` | Tooling looks here |
| `dist/`, `node_modules/`, `venv/` | Build / deps |

Root `run_checkout.sh` forwards to `scripts/run_checkout.sh`.

## Removed (redundant)

- `archive/` — old captures, Flask Nexus UI, wa-standalone fork
- `tools/bpoint/` — unused Python helpers (TS workers in `src/` remain)
- `src/generators/` — unused JS, not imported
- Nested `ppsr/.git` / `.vercel` / empty stub result files
