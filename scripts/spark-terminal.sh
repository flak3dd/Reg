#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
chmod +x "$DIR/spark-terminal.mjs" 2>/dev/null || true

# If --repl or repl flag is passed and spark-repl.mjs exists, launch Node REPL engine
if [[ "${1:-}" == "--repl" ]] || [[ "${1:-}" == "repl" ]]; then
  shift
  if [[ -f "$DIR/spark-repl.mjs" ]]; then
    exec node "$DIR/spark-repl.mjs" "$@"
  elif [[ -f "/Users/adminuser/bitdeer/spark-repl.mjs" ]]; then
    SPARK_HOST="${SPARK_HOST:-192.168.4.103}" exec node "/Users/adminuser/bitdeer/spark-repl.mjs" "$@"
  fi
fi

# Pass active IP fallback 192.168.4.103 if not explicitly set
export SPARK_HOST="${SPARK_HOST:-192.168.4.103}"
exec node "$DIR/spark-terminal.mjs" "$@"
