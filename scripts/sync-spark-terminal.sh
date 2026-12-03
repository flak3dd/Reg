#!/usr/bin/env bash
set -euo pipefail

SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BITDEER_DIR="/Users/adminuser/bitdeer"

echo "=================================================================="
echo "⚡ SYNCING ENHANCED SPARK TERMINAL TO BITDEER"
echo "=================================================================="

# 1. Copy enhanced scripts to /Users/adminuser/bitdeer
cp "$SCRIPTS_DIR/spark-terminal.mjs" "$BITDEER_DIR/spark-terminal.mjs"
cp "$SCRIPTS_DIR/spark-upgrades.mjs" "$BITDEER_DIR/spark-upgrades.mjs"
cp "$SCRIPTS_DIR/spark-terminal.sh" "$BITDEER_DIR/spark-terminal.sh"
chmod +x "$BITDEER_DIR/spark-terminal.mjs" "$BITDEER_DIR/spark-terminal.sh" "$SCRIPTS_DIR/spark-terminal.sh" "$SCRIPTS_DIR/spark-terminal.mjs"

# 2. Also copy to ~/.spark-client if present
if [[ -d "$HOME/.spark-client" ]]; then
  cp "$SCRIPTS_DIR/spark-terminal.mjs" "$HOME/.spark-client/spark-terminal.mjs"
  cp "$SCRIPTS_DIR/spark-upgrades.mjs" "$HOME/.spark-client/spark-upgrades.mjs"
fi

# 3. Update candidateHosts in spark-repl.mjs in bitdeer if needed
if [[ -f "$BITDEER_DIR/spark-repl.mjs" ]]; then
  sed -i '' "s/'192.168.4.101', '100.94.45.77'/'192.168.4.103', '192.168.4.101', '100.94.45.77'/g" "$BITDEER_DIR/spark-repl.mjs" 2>/dev/null || true
fi

# 4. Kill any zombie port 8000 processes locally if stuck
lsof -ti :8000 | xargs kill -9 2>/dev/null || true

echo "✔ Fixed! DGX Spark LAN IP (192.168.4.103), workspace spawner, and 404 auto-router synced to:"
echo "  • $BITDEER_DIR/spark-terminal.sh"
echo "  • $BITDEER_DIR/spark-terminal.mjs"
echo "  • $BITDEER_DIR/spark-upgrades.mjs"
echo "  • $HOME/.spark-client/spark-terminal.mjs"
echo "  • $HOME/.spark-client/spark-upgrades.mjs"
echo "=================================================================="
