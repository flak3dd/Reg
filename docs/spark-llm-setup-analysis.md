# Spark LLM Setup Analysis

**Machine:** admins-MacBook-Pro.local (`691f10f8-7f1a-4d85-9d1b-068b124138e4`)  
**Analysed:** 2026-10-01 (Australia/Melbourne, UTC+10)  
**Scope:** How Spark is configured for LLMs (providers, models, env refs without secret values, endpoints, client scripts). No credential-stuffing or attack tooling; `.env` values not printed.

---

## 1. What Spark is in this setup

Spark here is a **local Mac client + ops toolkit** for an **NVIDIA DGX Spark (GB10) box** (SSH aliases `flak3dd` / `gx10`), not a cloud OpenAI/Anthropic product. The Mac talks to OpenAI-compatible HTTP APIs on the Spark host—primarily **vLLM chat on `:8000`**, plus image (`:7860`), ComfyUI (`:8188`), and a controller (`:17325`)—via LAN IP, mDNS, Tailscale-style addresses, or an auto SSH tunnel. Models are local “abliterated / heretic” Qwen and GPT-OSS recipes served as named tags (e.g. `qwen-abliterated`). Separately, the `r/` PPSR dashboard has an optional `AI_*` helper and a `SUPERSERVE_API_KEY` for Firecracker sandboxes; those are **not** the Spark LLM path.

---

## 2. Config map

### 2.1 Primary files

| Path | Role |
|------|------|
| `~/.local/bin/spark` | PATH launcher: sets `SPARK_HOST` from env or `~/.spark_config.json`, then runs Node terminal (or Python `--py`) |
| `~/.spark-client/spark-terminal.mjs` | **Installed** interactive Node client (what `spark` runs) |
| `~/.spark-client/spark-upgrades.mjs` | Workspace / agent / bash upgrades loaded by terminal |
| `~/.spark-client/spark_core.py` | Fallback Python REPL; **does** read `~/.spark_config.json` |
| `~/.spark-client/spark` | Thin wrapper → Node only (no config host logic) |
| `~/.spark_config.json` | Host/ports/model prefs (stale; Node client largely ignores it) |
| `~/.spark-client/upgrade-state.json` | Session workspace state (currently corrupted) |
| `~/.spark-client/history.jsonl` | Journal of workspace/bash events |
| `/Users/adminuser/r/scripts/spark-terminal.mjs` | **Newer source** (~Sep 18) vs installed (~Sep 16) |
| `/Users/adminuser/r/scripts/spark-upgrades.mjs` | Newer upgrades (remote `/workspace` spawn, etc.) |
| `/Users/adminuser/r/scripts/sync-spark-terminal.sh` | Copies scripts → `bitdeer/` and `~/.spark-client/` |
| `/Users/adminuser/r/scripts/setup-spark-client.sh` (+ `.ps1`, `public/setup-spark.*`) | Installer / bootstrap |
| `/Users/adminuser/r/scripts/spark-image-terminal.mjs` | Image-gen CLI (port 7860) |
| `/Users/adminuser/r/docker-compose.qwen-flash-next.yml` | Compose for Qwen NVFP4+MTP served as `qwen-abliterated` |
| `/Users/adminuser/bitdeer/*` | Ops: gateway, reconnect, stop-all, CLI variants |
| `/Users/adminuser/Desktop/DGX Spark Terminal.command` | Desktop launcher: `SPARK_HOST=192.168.4.103` + `spark` |
| `/Users/adminuser/abliterated/daemon/vllmControl.js` | Optional hot-deploy controller (imported by `/deploy`) |
| `/Users/adminuser/rork-spark-ai-client/` | Separate “Sovereign Spark” iOS/web apps (Rork), not the Mac CLI |

### 2.2 Env vars (names only; set status)

**Shell profiles** (`.zshrc`, `.bashrc`, `.bash_profile`, `.profile`):

| Var | Status |
|-----|--------|
| `SPARK_HOST` | **SET** to `192.168.4.103` |

**Referenced by Spark clients / scripts (not necessarily set):**

| Var | Used by | Status observed |
|-----|---------|-----------------|
| `SPARK_HOST` | Launchers, terminal candidate list | SET in profiles / Desktop `.command` |
| `SPARK_SSH_ALIAS` | Terminal SSH/tunnel/deploy (default `flak3dd`) | UNSET (default used) |
| `SPARK_WORKSPACES_ROOT` | Newer `spark-upgrades.mjs` (default `~/workspaces`) | UNSET |
| `CURATED_MODELS` | Mentioned in terminal (catalog is hardcoded) | UNSET |
| `CURATED_IMAGE_MODELS` | Image terminal | UNSET |

**`/Users/adminuser/r/.env` (dashboard; secret values not shown):**

| Var | Status |
|-----|--------|
| `PORT` | SET |
| `NODE_ENV` | SET |
| `LOGIN_PASSWORD` | SET |
| `DEV_ALLOW_DEFAULT_PASSWORD` | SET |
| `SUPERSERVE_API_KEY` | SET |

**Absent from `r/.env` (documented in `.env.example` / `ai_helper.ts`):**  
`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_ENABLED`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, Bright Data vars.

**Spark LLM path:** no API key env vars. Chat/image calls use plain HTTP JSON (no `Authorization` / Bearer).

### 2.3 Models / providers

**Provider model:** self-hosted **OpenAI-compatible** HTTP on the DGX Spark box (vLLM), not cloud vendor SDKs.

**Curated chat models** (`CURATED_MODELS` in `spark-terminal.mjs`):

| id | Display | Notes |
|----|---------|-------|
| `qwen-abliterated` | Qwen 3.6 35B-A3B | Default / flagship; NVFP4 + MTP; compose serves this name |
| `gpt-oss-120b-abliterated` | GPT-OSS 120B Abliterated | Via `/deploy gpt-oss` |
| `AEON-7/Qwen3.6-35B-A3B-heretic-NVFP4` | AEON-7 Qwen Heretic | Catalog entry; may need separate serve |
| `GreyManul/MiniMax-M2.7-Abliterated-Heretic-GGUF-UD` | MiniMax M2.7 Heretic | Catalog entry |

**Image models** (image terminal): `krea2-raw-fp8`, `flux2-klein-9b`, `z-image-turbo-nsfw-nvfp4`, `qwen-image-2512-fp8`, `krea2-turbo`, `dolphin-mistral-24b`, …

**Dashboard AI helper** (`src/ai_helper.ts`): OpenAI-compatible cloud/local via `AI_BASE_URL` + `AI_API_KEY` — **unconfigured** (no keys in `.env`).

**Superserve:** `@superserve/sdk` sandboxes via `SUPERSERVE_API_KEY` — unrelated to Spark GPU chat.

### 2.4 Endpoints / ports

| Port | Service |
|------|---------|
| 8000 | vLLM `/v1/models`, `/v1/chat/completions` |
| 7860 | Image `/v1/images/generations` (tunnelled with chat) |
| 8188 | ComfyUI |
| 17325 | Controller / telemetry |
| 8001 / 8080 | Documented in `bitdeer/reconnect-spark-endpoints.sh` (specialist vLLM / gateway); not in `~/.spark_config.json` ports |

**Configured / hardcoded hosts:**

- Env / Desktop: `192.168.4.103`
- Node default candidates (if `SPARK_HOST` unset): `192.168.4.103`, `192.168.4.101`, `gx10-d0e7.local`, `127.0.0.1`, `100.94.45.77`
- `~/.spark_config.json`: `sparkHost` `192.168.4.103`; `candidateHosts` **without** `.103`; `host` `127.0.0.1`
- SSH `Host flak3dd` / `gx10`: `HostName 100.67.13.78` (mesh); LAN aliases → `gx10.local`

**Reachability at analysis time (TCP ~0.8s):** all of `192.168.4.103:{8000,7860,8188,17325}`, `192.168.4.101:8000`, `127.0.0.1:8000`, `100.94.45.77:8000`, `100.67.13.78:{22,8000}` → **closed/timeout**. Spark GPU stack and SSH mesh appear offline or off-LAN from this Mac right now.

### 2.5 How the client starts

1. User runs `spark` (PATH → `~/.local/bin/spark`) or Desktop `DGX Spark Terminal.command`, or `r/scripts/spark-terminal.sh`.
2. Launcher exports `SPARK_HOST` (env → config `sparkHost` → default `192.168.4.103`).
3. Prefers `node ~/.spark-client/spark-terminal.mjs` (unless `--py`).
4. Terminal probes candidate hosts on `:8000`; if unreachable, SSH `-L` tunnel for `8000` and `7860` via alias `flak3dd`.
5. Chat POSTs to `http://{host}:8000/v1/chat/completions` with curated/default model id.
6. `/deploy <recipe>` tries `abliterated/daemon/vllmControl.js`, else SSH `docker compose -f …` under `/home/flak3dd/spark`.

---

## 3. Findings

### Correctness (highest impact)

1. **Installed client is behind repo source**  
   `~/.spark-client/spark-terminal.mjs` (2026-09-16) ≠ `r/scripts/…` (2026-09-18); different MD5s; repo adds ~112 lines (fresh remote workspace spawn, `/spark-bash`, richer `/workspace`). `sync-spark-terminal.sh` exists but was not run after the Sep 18 edits — Desktop/`spark` still runs the older install.

2. **`~/.spark_config.json` is stale and mostly unused by the Node path**  
   - `updatedAt`: 2026-09-12; `sshAvailable: false`; `candidateHosts` omit `192.168.4.103` while `sparkHost` is `.103`.  
   - Node terminal does **not** load this file; only `~/.local/bin/spark` (for `SPARK_HOST`) and `spark_core.py` use it. Prefs like `activeModelId` / `temperature` / `systemPreset` are not authoritative for the daily CLI.

3. **Host / mesh mismatch vs live network**  
   Profiles and Desktop force `SPARK_HOST=192.168.4.103`, but SSH config points `flak3dd` at `100.67.13.78`. At probe time **neither** LAN chat ports nor SSH `:22` on the mesh IP accepted connections — so chat and auto-tunnel will fail until the box/network is back.

4. **Corrupted `upgrade-state.json` / workspace paths**  
   `sparkWorkspaceDir` contains an ANSI “GX10 AUTONOMOUS AI NODE” banner plus a malformed path `/home/flak3dd/~/workspaces/chat_…`. Recent `history.jsonl` entries show the same pattern. Remote bash/workspace commands can target a nonsense directory when state is reused.

5. **Deploy compose name drift**  
   Fallback deploy uses `docker-compose.qwen-abliterated.yml` / `docker-compose.gpt-oss-120b-abliterated.yml` on the remote `~/spark` tree. Local repo documents `docker-compose.qwen-flash-next.yml` serving the same `qwen-abliterated` name — easy to deploy the wrong/missing file if remote naming differs.

6. **Many parallel copies** (`r/scripts`, `~/.spark-client`, `bitdeer/`, numerous `abliterated-wt-*` trees, `rork-spark-ai-client`) increase the chance of editing one tree and running another.

### Security (key handling)

1. **Spark LLM APIs are unauthenticated** — client sends no API key. Fine on a locked LAN; risky if `:8000`/`:7860` are reachable beyond trust boundary (Tailscale/LAN exposure).

2. **`r/.env` is mode `0644`** and holds `SUPERSERVE_API_KEY` + `LOGIN_PASSWORD`. Prefer `0600`. `.gitignore` correctly ignores `.env`.

3. **No cloud LLM keys configured** for the dashboard helper — reduces leak surface; Superserve key is the main third-party secret in this repo’s env.

4. **Public setup scripts** under `r/public/` did not show embedded API key material in a quick scan (good). Installers still document LAN endpoints.

5. **History / upgrade-state** world-readable (`0644`); may record remote paths/commands — low sensitivity but tighten if shared Mac users exist.

### Maintainability

1. **Three launchers** (`~/.local/bin/spark`, `~/.spark-client/spark`, `r/scripts/spark-terminal.sh`) with slightly different host defaults and feature sets.

2. **Hardcoded absolute paths** (`/Users/adminuser/abliterated/daemon/vllmControl.js`, `/home/flak3dd/spark`, `/Users/adminuser/bitdeer`) couple the client to one machine layout.

3. **Config split-brain:** JSON config vs env vs hardcoded candidate list vs SSH config HostName — four sources of truth for “where is Spark?”

4. **`bitdeer/reconnect-spark-endpoints.sh` documents ports 8001/8080** not reflected in `~/.spark_config.json` or the Node terminal’s default port set — ops docs and daily client diverge.

5. **Dashboard `AI_*` vs Spark:** two LLM integration styles in one monorepo; only Spark is wired for day-to-day GPU chat.

---

## 4. Gaps / next steps

1. **Restore connectivity** — confirm DGX Spark is on, LAN `192.168.4.103` and/or Tailscale `100.67.13.78` / `gx10.local`, then `ssh flak3dd` and `curl http://$SPARK_HOST:8000/v1/models`.
2. **Run** `r/scripts/sync-spark-terminal.sh` (or manually copy) so `~/.spark-client` matches `r/scripts`.
3. **Rewrite** `~/.spark_config.json`: align `candidateHosts` with `sparkHost`, refresh `sshAvailable`/`tunneled`, optionally add mesh IP; or teach Node client to read the file once.
4. **Reset** `upgrade-state.json` `sparkWorkspaceDir` to a clean `~/workspaces/...` path (strip MOTD/ANSI from remote capture).
5. **Align deploy compose filenames** on the box with what `/deploy` and `docker-compose.qwen-flash-next.yml` expect.
6. **`chmod 600`** on `r/.env` (and consider same for config/history if multi-user).
7. If LAN is not fully trusted: put vLLM behind auth, SSH-only tunnels, or Tailscale ACLs — client today assumes open HTTP.
8. Only if needed for PPSR AI helper: set `AI_*` in `.env` per `.env.example` (keep out of git).
9. Optional: single “source of truth” doc listing active host, ports, compose file, and which launcher is canonical — reduce `bitdeer` vs `r` vs `~/.spark-client` drift.

---

*Secret values intentionally omitted. Env vars listed by name and set/empty only.*
