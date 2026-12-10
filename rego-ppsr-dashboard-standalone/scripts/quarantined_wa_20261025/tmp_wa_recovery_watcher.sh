#!/bin/bash
# WA site recovery watcher — probes the search form every 5 minutes and
# launches the retest checkout as soon as a search submit is accepted again.
cd /Users/adminuser/r
LOG=/tmp/wa_recovery_watcher.log
echo "[$(date '+%H:%M:%S')] watcher started (probe plate 1BMP799, 5min interval)" >> "$LOG"
while true; do
  OUT=$(node_modules/.bin/tsx scripts/tmp_wa_search_diag.ts 1BMP799 2>/dev/null | grep -v PROXY)
  if echo "$OUT" | grep -qE '"hasResults": true|"hasNoPay": true'; then
    echo "[$(date '+%H:%M:%S')] site recovered — search submit accepted; launching checkout" >> "$LOG"
    echo "$OUT" >> "$LOG"
    nohup node_modules/.bin/tsx src/checkout.ts > /tmp/checkout_test_5594_final.log 2>&1 &
    echo "[$(date '+%H:%M:%S')] checkout launched (pid $!)" >> "$LOG"
    exit 0
  else
    echo "[$(date '+%H:%M:%S')] still rejecting searches: $(echo "$OUT" | tr -d '\n ' | head -c 120)" >> "$LOG"
  fi
  sleep 300
done
