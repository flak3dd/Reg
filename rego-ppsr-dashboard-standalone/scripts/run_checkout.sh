#!/usr/bin/env bash
# Isolated WA checkout runner — works from any cwd.
# Usage:
#   /Users/adminuser/r/scripts/run_checkout.sh
#   /Users/adminuser/r/run_checkout.sh   # stub → this script
#   ./scripts/run_checkout.sh
#   bash /Users/adminuser/r/scripts/run_checkout.sh --help
#
# Env (optional):
#   BPOINT_* / BRIGHTDATA_* / AI_*  — same as the TS module
#   HEADLESS=false                  — force visible browser
#   CHECKOUT_TERM=12                — write data/wa_checkout_term.json (1|3|6|12)
#   SKIP_INSTALL=1                  — skip npm install check

set -euo pipefail

# Resolve absolute project root even when invoked via symlink or relative path
SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
ROOT_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"
CHECKOUT_TS="$ROOT_DIR/src/checkout.ts"

if [[ ! -f "$CHECKOUT_TS" ]]; then
  echo "error: checkout entry not found: $CHECKOUT_TS" >&2
  exit 1
fi

if [[ ! -f "$ROOT_DIR/package.json" ]]; then
  echo "error: package.json missing under $ROOT_DIR" >&2
  exit 1
fi

# Always operate relative to project root so node_modules + data paths resolve
cd "$ROOT_DIR"

# Required runtime dirs (checkout.ts paths are rooted via import.meta.url)
mkdir -p \
  "$ROOT_DIR/data" \
  "$ROOT_DIR/data/progress" \
  "$ROOT_DIR/results/wa_scanner" \
  "$ROOT_DIR/results/wa_checkout" \
  "$ROOT_DIR/screenshots/wa_checkout" \
  "$ROOT_DIR/logs/debug"

# Optional term override for this run (do not use shell TERM — that is the tty type)
if [[ -n "${CHECKOUT_TERM:-}" ]]; then
  case "$CHECKOUT_TERM" in
    1|3|6|12)
      printf '%s\n' "{\"term\": $CHECKOUT_TERM}" > "$ROOT_DIR/data/wa_checkout_term.json"
      echo "[run_checkout] term set to $CHECKOUT_TERM months"
      ;;
    *)
      echo "error: CHECKOUT_TERM must be 1, 3, 6, or 12 (got: $CHECKOUT_TERM)" >&2
      exit 1
      ;;
  esac
fi

# Optional headless override (portable: avoid bash-4 ${var,,})
if [[ -n "${HEADLESS:-}" ]]; then
  headless_lc="$(printf '%s' "$HEADLESS" | tr '[:upper:]' '[:lower:]')"
  case "$headless_lc" in
    0|false|no|off)
      printf '%s\n' '{"headless": false}' > "$ROOT_DIR/data/wa_headless.json"
      echo "[run_checkout] browser: visible"
      ;;
    1|true|yes|on)
      printf '%s\n' '{"headless": true}' > "$ROOT_DIR/data/wa_headless.json"
      echo "[run_checkout] browser: headless"
      ;;
  esac
fi

# Load .env if present (does not override already-exported vars)
if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

# Ensure dependencies
if [[ ! -d "$ROOT_DIR/node_modules" || ! -x "$ROOT_DIR/node_modules/.bin/tsx" ]]; then
  if [[ "${SKIP_INSTALL:-0}" == "1" ]]; then
    echo "error: node_modules/tsx missing and SKIP_INSTALL=1" >&2
    exit 1
  fi
  echo "[run_checkout] installing npm dependencies..."
  npm install --prefix "$ROOT_DIR"
fi

# Prefer local tsx binary (no reliance on global PATH)
TSX_BIN="$ROOT_DIR/node_modules/.bin/tsx"
if [[ ! -x "$TSX_BIN" ]]; then
  echo "error: tsx not found at $TSX_BIN after install" >&2
  exit 1
fi

# Preflight: hits queue used by checkout.ts
HITS_FILE="$ROOT_DIR/results/wa_scanner/wa_hits.txt"
if [[ ! -f "$HITS_FILE" ]]; then
  echo "warning: $HITS_FILE missing — creating empty file" >&2
  : > "$HITS_FILE"
fi
HIT_COUNT="$(grep -cve '^\s*$' "$HITS_FILE" 2>/dev/null || true)"
echo "[run_checkout] root=$ROOT_DIR"
echo "[run_checkout] entry=$CHECKOUT_TS"
echo "[run_checkout] plates in queue=$HIT_COUNT"
echo "[run_checkout] results → $ROOT_DIR/results/wa_checkout/"
echo "[run_checkout] screenshots → $ROOT_DIR/screenshots/wa_checkout/"

export NODE_PATH="$ROOT_DIR/node_modules${NODE_PATH:+:$NODE_PATH}"

# Run with absolute path so import.meta / isMain detection is stable from any cwd
exec "$TSX_BIN" "$CHECKOUT_TS" "$@"
