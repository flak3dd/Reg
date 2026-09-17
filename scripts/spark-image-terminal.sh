#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
chmod +x "$DIR/spark-image-terminal.mjs" 2>/dev/null || true

exec node "$DIR/spark-image-terminal.mjs" "$@"
