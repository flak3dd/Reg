#!/usr/bin/env bash
# ==============================================================================
# SYNC SPARK MOBILE ASSETS TO ABLITERATED VITE SERVER
# ==============================================================================
set -e

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="/Users/adminuser/abliterated/public"

echo "Syncing Spark Mobile assets to ${TARGET_DIR}..."
mkdir -p "${TARGET_DIR}" 2>/dev/null || true

cp "${SOURCE_DIR}/public/spark-mobile.html" "${TARGET_DIR}/spark-mobile.html"
cp "${SOURCE_DIR}/public/spark-sw.js" "${TARGET_DIR}/spark-sw.js"
cp "${SOURCE_DIR}/public/setup-spark.sh" "${TARGET_DIR}/setup-spark.sh"
cp "${SOURCE_DIR}/public/setup-spark.ps1" "${TARGET_DIR}/setup-spark.ps1"
cp "${SOURCE_DIR}/public/spark.ps1" "${TARGET_DIR}/spark.ps1"
cp "${SOURCE_DIR}/public/rork_spark_app_design.md" "${TARGET_DIR}/rork_spark_app_design.md"

echo "✔ Successfully synced:"
echo "  • ${TARGET_DIR}/spark-mobile.html"
echo "  • ${TARGET_DIR}/spark-sw.js"
echo "  • ${TARGET_DIR}/setup-spark.sh"
echo "  • ${TARGET_DIR}/setup-spark.ps1"
echo "  • ${TARGET_DIR}/spark.ps1"
echo "  • ${TARGET_DIR}/rork_spark_app_design.md"
echo ""
echo "Mobile Console URL:  http://192.168.4.50:5173/spark-mobile.html"
echo "Rork Design Doc URL: http://192.168.4.50:5173/rork_spark_app_design.md"
echo "Bash Setup URL:      curl -sSL http://192.168.4.50:5173/setup-spark.sh | bash"
echo "PowerShell Setup:    irm http://192.168.4.50:5173/setup-spark.ps1 | iex"
echo "Instant REPL URL:    irm http://192.168.4.50:5173/spark.ps1 | iex"
