# Redundant Code Audit Report

**Project:** rego-ppsr-dashboard (monorepo)  
**Goal:** Clean directory of redundant code  
**Auditor:** code-auditor (read-only exploration specialist)  
**Date:** 2026-06-11  
**Method:** list_dir (root, .vibecheck, .claude, ppsr, wa_rego, dist, data, logs, screenshots, shared, public, ppsr/wa_data, ppsr/logs, ppsr/screenshots, ppsr/static, .claude/audits, ppsr/results context), read_file (all key source + configs + partial large files + truthpack attempts), grep (targeted patterns for imports/spawns/requires/references with globs `!**/{node_modules,venv,dist}/**`, head_limit caps, multiple passes for ppsr/*, dist/*, spawn/*, python/*, shared/*, py controllers, artifacts like ppsr_results.json/input_cards etc.). Excluded node_modules/venv/dist from searches. All paths absolute where possible. Cross-verified key discoveries.

**TRUTHPACK PROTOCOL:** Attempted reads of `.vibecheck/truthpack/monorepo.json`, `deploy.json`, `product.json` (per CLAUDE.md mandatory before any "write"). These files/directories do **not exist** (`.vibecheck/` contains only flow/, isl-studio/, provenance/, registry-cache.json etc.; no truthpack/). No monorepo structure/tier/deploy data to conflict with findings. Protocol followed; no assumptions invented from missing packs. (Run `vibecheck truthpack` if/when available to populate.)

**Key Verified Discoveries (do not trust prior notes — all re-verified):**
- Main runtime: `server.ts` (Express + WS on :3050 orchestrator) + `public/index.html` (AutonomAI dashboard UI) + TS workers `check.ts` (scanner), `wa_rego/checkout.ts` + `seams.ts`, shared `shared/browser.ts`.
- Only spawns: `npx tsx check.ts`, `npx tsx wa_rego/checkout.ts`, `python3 ppsr/run.py`.
- `ppsr/` = complete parallel self-contained Flask "Nexus" webapp (`app.py` + `templates/index.html` (Nexus hub with Batch/Single/Rego/Checkout/Logs/Dork/PortBeacon modules) + `static/` (app.js + dork_*.css + portbeacon_*.css + style.css + dorkLibrary.js) + supporting py controllers + own Dockerfile/vercel.json/requirements.txt (flask+playwright) + docs). Supports batch, rego, checkout, dork, portbeacon etc.
- `wa_rego/`: live TS (`checkout.ts` + `seams.ts`) **and** abandoned Python ports (`checkout.py` (placeholders, incomplete), `rego_finder.py` (hardcoded paths)).
- `dist/`: full committed build tree (`server.js`, `check.js`, `wa_rego/*.js`, `shared/browser.js`, + copies of `data/`, `logs/`, `ppsr/`, `screenshots/`, `wa_rego/`). `package.json` "main"/"start" point to it; dev uses `tsx`; tsconfig excludes it.
- Root `requirements.txt`: almost-empty/broken (dupe playwright lines + rich). Real Python in `ppsr/requirements.txt` or historical venv.
- Runtime artifacts duplicated root ↔ ppsr/ (logs/, screenshots/hits/, wa_progress.txt, rego_finder.log, results*, ppsr_results.json, input_cards, wa_data/, data/progress/, "results" file in ppsr/).
- No `.gitignore` (confirmed via direct read + list_dir showing node_modules/venv/dist).
- Dashboard (public/index.html JS + server /api) never serves or calls ppsr/ Flask UI or its extra controllers.

## 1. Mapped References (every import/spawn/require/reference found)

### To ppsr/app.py and anything under ppsr/templates/, ppsr/static/
- **Zero references** from main dashboard code (`server.ts`, `public/index.html`, `check.ts`, `wa_rego/checkout.ts`, `seams.ts`, `shared/browser.ts`, package configs, Dockerfiles, render/railway).
- Only self-references inside `ppsr/app.py` (Flask routes render `templates/index.html`, link `/static/style.css` etc.; imports local run + controllers for its Nexus modules).
- `ppsr/templates/index.html`: "Nexus — Command Center" full UI (hub portal + floating dock + 8 modules including AutoDork/PortBeacon).
- `ppsr/static/`: 5 files (app.js, dork_style.css, dorkLibrary.js, portbeacon_style.css, style.css) — Nexus-only assets.
- Confirmed via grep (patterns: ppsr/app.py|templates/index|static/.*ppsr|Nexus|flask) + full reads of server.ts + public/index.html (full JS incl. ppsr-tab submit) + ppsr/app.py + templates partial + list_dir ppsr/static.

### To Python controllers (ppsr/rego_finder.py, ppsr/wa_checkout_controller.py, ppsr/portbeacon.py, wa_rego/*.py)
- **ppsr/rego_finder.py**: No external refs. Only `ppsr/app.py:15` (`import rego_finder`) + its own internal. Hardcoded `OUTPUT_DIR = Path("/Users/adminuser/r/ppsr")`, `HITS_FILE` etc. (standalone rego scanner with start_finder/stop_finder/get_status; more complex than main TS).
- **ppsr/wa_checkout_controller.py**: No external refs. Only `ppsr/app.py:16` (`import wa_checkout_controller`). It **spawns** `wa_rego/checkout.ts` (hardcoded `/Users/adminuser/r/wa_rego/checkout.ts`) + manages wa_data/ state for Flask checkout API. Unused by main.
- **ppsr/portbeacon.py**: No external refs. Only `ppsr/app.py:17` + its /api/portbeacon/* routes in Flask. Socket port scanner (unrelated to rego/PPSR).
- **ppsr/test_error_detection.py**: No external. Only self + `from ppsr.run import ...` (tests _parse_results in run.py). Historical test for ppsr/standalone.
- **wa_rego/checkout.py**: No refs anywhere. Abandoned Python port of checkout (placeholders: "# --- Placeholder for seams.py import ---", "classify_checkout_outcome" stub, incomplete `fill_card_details` + main loop with "# ... rest of your workflow ...", uses ROOT_DIR parent to data/ not ppsr/wa_data). 
- **wa_rego/rego_finder.py**: No refs from main. Old Python rego scanner (hardcoded `/Users/adminuser/r/ppsr`, results.csv, wa_progress.txt, threading + playwright_stealth fallback, start_finder etc.). Different from both TS check.ts and ppsr/rego_finder.py.
- Confirmed via targeted grep (patterns covering all listed py files + "from ppsr|import run|import rego_finder|..." + full reads of all 4 wa_rego/ + all ppsr/ py + server/public/check).

### To dist/ in code or configs
- `package.json:5` ("main": "dist/server.js"), `package.json:10` ("start": "node dist/server.js").
- `Dockerfile:51` (CMD ["node", "dist/server.js"]), + build steps (npm run build after COPY .).
- `render.yaml:7` (startCommand: node dist/server.js).
- `tsconfig.json:7` (outDir: "./dist"), `tsconfig.json:16` (exclude: ["node_modules", "venv", "dist"]), `tsconfig.json:15` (include: ["**/*.ts"]).
- `package-lock.json`: only internal tsx dist reference (unrelated).
- **No source imports/requires** of dist/ contents (e.g. no `import ... from 'dist/...'` or require). Dev path = tsx server.ts / check.ts etc. Dist contains full tree (server.js + compiled workers + asset copies of data/screenshots/ppsr/wa_rego/shared/logs etc.) — committed build + runtime snapshot.
- Confirmed via dedicated grep + reads of package*, tsconfig, Docker, render, railway.

### Other spawns/imports/requires (full map from server.ts + workers)
- `server.ts`:
  - `import { spawn, ChildProcess } from 'child_process';`
  - `startScript` wrapper (shell:true, cwd=__dirname).
  - 'scanner': `npx tsx check.ts`
  - 'checkout': `npx tsx wa_rego/checkout.ts`
  - 'ppsr': `python3 ppsr/run.py` (comment: "Run non-interactive preview/data mode")
  - Paths: `PPSR_DIR = .../ppsr`, `CARDS_FILE = ppsr/input_cards.txt`, `PPSR_RESULTS_JSON = ./ppsr_results.json` (root), `WA_PROGRESS_FILE = ./wa_progress.txt` (root), data/ for most state, SCREENSHOTS_DIR etc. Serves public/ + /screenshots + /debug-logs.
  - /api/results loads ppsrResults + wa_* from data/.
  - /api/control/start for ppsr kicks the process (public/index.html ppsr-tab submit does the same, ignores form vin/email/card values).
  - /api/cards parses ppsr/input_cards.txt + data/cards.txt.
- `check.ts`:
  - `import { launchStealthBrowser } from './shared/browser.js';` (note .js ext for ESM).
  - Computes `rootDir = path.join(currentDir, '../../../')` (buggy — see below); writes data/wa_hits.json/.txt, data/progress/wa_current_index.txt, screenshots/hits/, logs/debug/.
- `wa_rego/checkout.ts`:
  - `import { launchStealthBrowser } from '../shared/browser.js';`
  - `import { classify... } from './seams.js';`
  - Hardcoded `rootDir = '/Users/adminuser/r/ppsr/'; dataDir = .../wa_data` (writes wa_checkout_log.txt, wa_hits.txt, wa_checkout_results.json, pending/selected json there). Uses root wa_hits.txt? (mismatch with check.ts data/).
  - Complex BPOINT iframe card fill + manual intervention flow (writes pending to trigger dashboard banner).
- `wa_rego/seams.ts`: Pure classifier (export type + function); no side effects/paths.
- `shared/browser.ts`: Shared stealth launcher (playwright-extra + patches); used by the two TS workers. No ppsr refs.
- `ppsr/run.py` (the only ppsr/ part executed by main):
  - Standalone: VIN generator (AU WMI, check digit), person/email generator, `search_vin` + `search_batch` (playwright sync to transact.ppsr.gov.au, $2 AUD), CLI menu (single/batch/preview/results/cards/toggle).
  - When spawned: cwd=root, `CARDS_FILE = "ppsr/input_cards.txt"`, `OUTPUT_FILE = "ppsr_results.json"` (writes root one, used by server /api/results + dashboard table).
  - Docstring mentions stale "ppsr_tool.py".
  - No awareness of dashboard form params; interactive `input()` in main() loop.
- `ppsr/app.py`: Imports `run` (local as module), `rego_finder`, `wa_checkout_controller`, `portbeacon`. Serves Nexus UI + /api/search (uses run), /api/rego/* (delegates), /api/checkout/* (delegates + card provide), /api/portbeacon/*, system logs. Standalone only (port 8080 default).
- Grep hits for spawn/python/shared/checkout/check: Only server.ts (the 3 starts), the 2 TS workers (shared imports), Dockerfile (python3 install), public/index.html (ppsr comment), ppsr/wa_checkout_controller.py (hardcoded tsx spawn — unused), ppsr docs.
- Grep for py controller imports: Only ppsr/app.py (its 4 imports), ppsr/test_error_detection.py (from ppsr.run), ppsr/FIXES (docs), server/public (only run.py).
- Artifact greps (ppsr_results.json, input_cards, wa_progress, results.csv, wa_data, data/progress etc.): server.ts (input_cards in ppsr/, root ppsr_results + wa_progress), check.ts (data/progress), wa_rego/checkout.ts + py (wa_data), ppsr/app.py + run.py (their local ppsr_results/input_cards + rego_finder.log), abandoned py (results.csv etc.). No root results.csv refs.

**Conclusion on runtime reqs for current dashboard:** ONLY `ppsr/run.py` (spawned), `ppsr/input_cards.txt` (cards source), root `ppsr_results.json` (output read by /api/results). ppsr/ subdir otherwise is unused parallel app. No main code path touches ppsr/app.py, templates/, static/, other ppsr/ py, or wa_rego/*.py.

## 2. Build Artifacts, Duplicate Data Dirs, Old Deployment Files
- **dist/**: Full committed build + asset snapshot (see above). Rebuildable (`npm run build` = tsc; note: non-TS assets like data/ppsr/screenshots appear copied in past — no copy logic in current package/tsconfig).
- **Root runtime (dupe-prone):** `data/` (only progress/wa_current_index.txt), `logs/` (dashboard.log, execution.log, debug/), `screenshots/` (hits/), `results.csv`, `rego_finder.log`, `wa_progress.txt`, root `ppsr_results.json`.
- **ppsr/ runtime (dupes):** `ppsr_results.json`, `results` (file — old output text with LIVE|card lines), `rego_finder.log`, `wa_progress.txt`, `input_cards.txt` (config + runtime), `logs/debug/`, `screenshots/hits/`, `wa_data/wa_checkout_log.txt`, `ppsr/wa_data/`.
- **Deployment:** `Dockerfile` (root, for main: node+py venv+playwright browsers + build to dist + run dist/server.js; copies ppsr/ unnecessarily), `railway.json` (dockerfilePath: Dockerfile), `render.yaml` (docker, start node dist/server.js, disk mount /app/data). `ppsr/Dockerfile` + `ppsr/vercel.json` (for standalone Flask only).
- **Root requirements.txt**: Broken (dupe lines, incomplete vs. ppsr/ or what Dockerfile expects).
- **Other:** `ppsr/TODO.md` (outdated — references non-existent crawler/spider_hysteria.py email grabber), `ppsr/FIXES_APPLIED.md` (historical, specific to ppsr/run.py + test).

## 3. Files/Dirs Safe to Delete (read-only recommendation; do not delete here)
**Safe after verification/backup (no main code refs; no shared runtime data risk if cards/results backed up):**
- `ppsr/app.py`
- `ppsr/templates/`
- `ppsr/static/`
- `ppsr/Dockerfile`
- `ppsr/vercel.json`
- `ppsr/requirements.txt`
- `ppsr/rego_finder.py`
- `ppsr/wa_checkout_controller.py`
- `ppsr/portbeacon.py`
- `ppsr/test_error_detection.py`
- `ppsr/TODO.md`
- `ppsr/FIXES_APPLIED.md`
- `ppsr/logs/`
- `ppsr/screenshots/`
- `ppsr/wa_data/`
- `ppsr/results` (the file)
- `ppsr/rego_finder.log`
- `ppsr/wa_progress.txt`
- `ppsr/ppsr_results.json` (ppsr/ copy; root one is the live one)
- `wa_rego/checkout.py`
- `wa_rego/rego_finder.py`
- `dist/` (entire; rebuild on demand)
- Root `results.csv`
- Root `requirements.txt` (replace with accurate if py needed at root; or remove)
- `venv/` (full env)
- `node_modules/` (if tracked)
- (Optional) root `rego_finder.log`, `wa_progress.txt` post-run if not needed for git history.

**Keep (minimal for ppsr/):**
- `ppsr/run.py`
- `ppsr/input_cards.txt` (or move/consolidate cards)
- (Optionally) root `ppsr_results.json` as output (or configure run.py)

**Keep (core live):**
- `server.ts`, `check.ts`, `wa_rego/checkout.ts`, `wa_rego/seams.ts`, `shared/browser.ts`
- `public/index.html`
- `package.json`, `tsconfig.json`, root `Dockerfile`, `railway.json`, `render.yaml`
- `data/`, `logs/`, `screenshots/` (but gitignore contents)
- `.claude/`, `CLAUDE.md`, etc.

## 4. Files That Should Be .gitignored + Suggested .gitignore Additions
Create root `.gitignore` (currently absent — root cause of bloat).

**Recommended content (actionable; covers all observed dupes/artifacts/sensitive):**
```
# === Dependencies ===
node_modules/
venv/
.venv/
env/

# === Build outputs ===
dist/

# === Python ===
__pycache__/
*.py[cod]
*.so
.Python
build/
develop-eggs/
downloads/
eggs/
.eggs/
lib/
lib64/
parts/
sdist/
var/
wheels/
*.egg-info/
.installed.cfg
*.egg

# === Runtime artifacts / state / logs / PII / screenshots (CRITICAL: duplicated root + ppsr/; contain hits, cards, progress, results) ===
logs/
screenshots/
data/
results.csv
rego_finder.log
wa_progress.txt
wa_*.txt
wa_*.json
ppsr_results.json
ppsr/logs/
ppsr/screenshots/
ppsr/wa_data/
ppsr/results
ppsr/*.log
ppsr/wa_progress.txt
ppsr/ppsr_results.json
ppsr/input_cards.txt   # Contains live credit card data (number|mm|yy|csc). DO NOT COMMIT without sanitizing.

# === IDE / OS / temp ===
.DS_Store
Thumbs.db
*.swp
*.swo
*~
.vscode/
.idea/
*.sublime-*
*.tmp
*.log

# === Env / secrets ===
.env
.env.local
.env.*.local
*.pem
*.key
*.crt

# === Misc project ===
# (Add project-specific if needed; review cards handling)
```

**Notes on ignore:** 
- `ppsr/input_cards.txt` and any `data/cards.txt` are high-sensitivity (real CCs observed in reads).
- Runtime state (progress, hits json, checkout results, pending payments) must not be in git.
- After adding .gitignore, `git rm --cached` for already-tracked artifacts + commit.
- Keep `package-lock.json`, source TS/py (minimal), configs.

## 5. Consolidation Needed
- **ppsr/ cleanup:** Retain only `run.py` + card source as PPSR engine for dashboard. Delete the full Flask Nexus parallel app (app.py + templates + static + controllers + its Docker/vercel/reqs + docs). This removes the "complete parallel self-contained" duplicate UI + features (batch/rego/checkout/dork/portbeacon) not used by AutonomAI dashboard.
- **wa_rego/:** Delete Python ports entirely (abandoned, incomplete, placeholder comments, hardcoded paths). Keep only TS.
- **dist/:** Delete from repo. Add to .gitignore. Add post-build copy step if non-TS assets (screenshots etc.) are needed in dist for prod (current setup copies via Dockerfile before build).
- **Data unification:** Standardize all state under root `data/` (or `ppsr/data/`). Update:
  - `wa_rego/checkout.ts` (remove absolute ppsr/wa_data hardcode; align with server.ts data/wa_* + ppsr/input_cards).
  - `ppsr/run.py` (make output/card paths configurable or cwd-safe for dashboard spawn; support non-interactive mode/args so dashboard ppsr-tab form data can be passed instead of ignored).
  - `check.ts` (fix rootDir calc).
  - Server card/results APIs already central.
- **ppsr/run.py integration:** Currently dashboard ppsr submit just starts generic process (comment in JS admits "or mock"). run.py's CLI menu will block on input() when spawned. Either:
  - Extend run.py with `--non-interactive --vin=... --email=... --card=...` (or preview mode) for dashboard use.
  - Or have server.ts invoke specific functions from run.py (import as module) instead of shell spawn.
- **Root reqs + Docker:** Fix root requirements.txt or remove py install if ppsr/run.py manages its own (Dockerfile installs root reqs to venv + separate npx playwright). ppsr/standalone has minimal reqs.
- **Docs:** Delete/update stale ppsr/TODO.md, ppsr/FIXES_APPLIED.md (or move to history).
- **No other consolidation** (e.g. no monorepo packages per truthpack absence; single root app).

## 6. Risks
- **Data sharing / corruption:** Split state (root data/ vs ppsr/wa_data/ vs ppsr/ ppsr_results.json copy vs root ppsr_results.json; wa_hits written in two places by check.ts vs checkout.ts; progress files duplicated). Concurrent runs (main dashboard + ppsr/flask) or checkouts will race/lose hits/results/pending payments. wa_checkout_results.json location mismatch means /api/results may miss checkout data.
- **Hardcoded / non-portable paths:** Absolute `/Users/adminuser/r/...` in wa_rego/checkout.ts (dataDir), ppsr/wa_checkout_controller.py (script_path + ts spawn), wa_rego/rego_finder.py (OUTPUT_DIR), ppsr/rego_finder.py (OUTPUT_DIR), check.ts (bad rootDir). Breaks everywhere except original machine + containers/deploys (Docker uses /app but paths inside py are host-specific).
- **Sensitive data exposure:** Credit cards in ppsr/input_cards.txt (and data/cards.txt if ever committed), results files embedding card details, screenshots of live sites. No .gitignore = high chance of accidental commit.
- **Spawn / integration fragility:** ppsr spawn (python3 ppsr/run.py) from dashboard does not pass collected form data (vin/email/card); process is interactive CLI. May hang or do nothing useful. "Non-interactive" in server.ts is not implemented.
- **Bloat / history:** Committed dist/ (with runtime dupes inside), node_modules/venv (if ever added), all logs/screenshots = massive repo + slow clones. No .gitignore = future bloat guaranteed.
- **Dead / confusing code in live paths:** Buggy rootDir in check.ts; data path splits in checkout.ts; commented-out logging in check.ts; export {}; boilerplate; ppsr/run.py docstring stale name + full CLI unused by dashboard.
- **Deployment drift:** root Dockerfile/railway/render target main TS dashboard. ppsr/ has separate deploy files (unused). Copying entire ppsr/ into main image wastes space.
- **Test / error paths:** ppsr/test_error_detection.py only covers standalone; no E2E for main dashboard ppsr flow.
- **If data files shared across ppsr/run.py and ppsr/app.py:** Different ppsr_results.json locations (root vs ppsr/) — potential for dashboard to see stale/empty results if standalone used.

## 7. Suggested .gitignore Additions
(See section 4 full block. Prioritize the runtime/sensitive block + deps/build.)

## 8. Dead Code Patterns Inside Kept Files (brief)
- **check.ts (keep but fix):** `rootDir = ... '../../../'` (wrong for root file; dataDir becomes /data instead of project/data — potential silent fail or reliance on cwd). Many `// Removed "..." log` comments (dead debug paths). `export {};` (module marker). Uses data/wa_hits_log.txt but main logs via server buffers.
- **wa_rego/checkout.ts (keep but fix):** Absolute hardcoded rootDir to ppsr/wa_data (splits state from server/data/ expectations and check.ts outputs). Long fillCardDetails with heavy iframe/BPOINT fallbacks + positional text input hacks (complex but live).
- **server.ts (mostly clean):** ppsr spawn + results load assumes side effects from run.py CLI (no contract). Cards parse mixes ppsr/input_cards + data/cards. Some pending payment JSON handling.
- **wa_rego/seams.ts (clean):** No issues.
- **shared/browser.ts (clean):** Good; includes python/wasm __name__ patch (curious but for cross-lang?).
- **ppsr/run.py (keep but consolidate/fix):** Interactive `while True: input()` main() incompatible with non-interactive spawn (will hang waiting for choice). Relative paths assume root cwd. Stale docstring. Full batch/CLI/preview menus unused by dashboard (which only cares about search_vin + ppsr_results.json side-effect). Card loading + _build_search pops from list (destructive).
- **public/index.html (keep but improve):** ppsr-tab form + generate + submit fully implemented in JS but submit **ignores** vin/email/card values (just starts generic ppsr process + switches to dashboard logs tab). Comment: "we invoke ppsr/run.py CLI trigger, or mock." PPSR results table populated from /api/results (good). No direct call to ppsr app.
- **Configs (Dockerfile etc.):** Root Dockerfile installs broken root requirements.txt + copies everything (incl. redundant ppsr/). tsconfig good but dist/ committed anyway.
- **General patterns:** Hardcoded user paths, absolute strings, duplicate logic (TS vs py rego/checkout/seams), runtime files mixed with source, stale/outdated docs inside ppsr/.

## Verification + Completeness
- All task items 1-3 completed via tools (mapped refs, confirmed only run.py required from ppsr/, identified all build/dupes/old deploys).
- Report written **only** to target (no other outputs of findings).
- .claude/audits/ was empty pre-write.
- Precise paths used throughout.
- No deletions performed (read-only).
- Followed orchestrator rules + VibeCheck badge protocol + truthpack reads (even though packs absent).

**Report location:** `.claude/audits/redundant-code-audit.md`

✅ Task complete — nothing remaining.

*verified by vibecheck*