#!/usr/bin/env bash
# =============================================================================
# tile-windows.sh — Organizes up to 6 open windows evenly across the screen,
# and provides cross-document search across all open text files.
#
# Usage:
#   ./tile-windows.sh                 # Tiles up to 6 TextEdit windows
#   ./tile-windows.sh search [query]  # Search all open text files
# =============================================================================

CMD="${1:-}"

if [[ "$CMD" == "search" || "$CMD" == "-s" || "$CMD" == "--search" ]]; then
  QUERY="${2:-}"
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  exec bash "$SCRIPT_DIR/search-open-text.sh" "$QUERY"
fi

TARGET_APP="${1:-TextEdit}"
MAX_WINDOWS="${2:-6}"

osascript <<EOF
set maxWindows to $MAX_WINDOWS

tell application "$TARGET_APP"
  activate
  set winList to every window whose visible is true
  set totalWins to count of winList
  if totalWins is 0 then
    display notification "No open windows found for $TARGET_APP" with title "Window Tiler"
    return "No windows"
  end if
end tell

tell application "Finder"
  set screenBounds to bounds of window of desktop
  set sX to item 1 of screenBounds
  set sY to item 2 of screenBounds + 28 -- menu bar allowance
  set sW to (item 3 of screenBounds) - sX
  set sH to (item 4 of screenBounds) - sY - 45 -- dock allowance
end tell

-- Restrict to at most maxWindows (default 6)
if totalWins > maxWindows then
  set tileCount to maxWindows
else
  set tileCount to totalWins
end if

-- Clean grid layout for up to 6 windows:
if tileCount is 1 then
  set numRows to 1
  set numCols to 1
else if tileCount is 2 then
  set numRows to 1
  set numCols to 2
else if tileCount is 3 then
  set numRows to 1
  set numCols to 3
else if tileCount is 4 then
  set numRows to 2
  set numCols to 2
else
  set numRows to 2
  set numCols to 3
end if

set cellW to round (sW / numCols)
set cellH to round (sH / numRows)

tell application "$TARGET_APP"
  -- Tile the top N (up to 6) windows
  repeat with i from 1 to tileCount
    set colIdx to (i - 1) mod numCols
    set rowIdx to (i - 1) div numCols
    set x1 to sX + (colIdx * cellW)
    set y1 to sY + (rowIdx * cellH)
    set x2 to x1 + cellW
    set y2 to y1 + cellH
    try
      set bounds of item i of winList to {x1, y1, x2, y2}
    end try
  end repeat

  -- Minimize any remaining windows beyond the 6th to keep the screen uncluttered
  if totalWins > tileCount then
    repeat with j from (tileCount + 1) to totalWins
      try
        set miniaturized of item j of winList to true
      end try
    end repeat
  end if
end tell
EOF
