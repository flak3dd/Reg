# Numbers “Check” Quick Action → WA Checkout

Select card cells in **Numbers**, run **Check**, and the tool:

1. Reads the selection (`pan | expiry | cvv`, etc.)
2. Loads the card into `data/wa_card_queue.json` via `wa_checkout_controller`
3. Starts `src/checkout.ts` with **term = 3 months** (headless by default)
4. Waits for **one** plate result
5. Shows a dialog + macOS notification and appends  
   `~/Documents/Numbers_WA_Check_Results.txt`

## Layout accepted from selection

| Cells | Example |
|-------|---------|
| 3 | `4304570000044245` · `08/27` · `823` |
| 4 | `4304570000044245` · `08` · `27` · `823` |
| 4–5 | `Name` · `pan` · `08/27` · `823` |
| 1 | `pan\|08/27\|cvv` (pipe-separated) |

## Prerequisites

- Project at `/Users/adminuser/r` with `npm install` done and Playwright browsers installed
- Plates in `results/wa_scanner/wa_hits.txt` **or** Found rows in `results/ppsr/results.csv`
- `python3` + `psutil` (`pip install psutil` if needed)
- Node 18+ on `PATH` (`npx tsx` used by checkout)

## CLI

```bash
cd /Users/adminuser/r

# Parse only
python3 scripts/numbers-check/check.py --dry-run 4304570000044245 08/27 823

# Live check (3-month term, 1 plate, headless, FAST mode)
python3 scripts/numbers-check/check.py 4304570000044245 08/27 823

# Visible browser, full waits (slow / debug)
python3 scripts/numbers-check/check.py --slow --visible 4304570000044245 08 27 823
```

### Speed (FAST mode — default)

Check runs with **`CHECK_FAST=1`** by default:

- Spawn `node_modules/.bin/tsx` directly (skips slow `npx`)
- Shorter Playwright sleeps / form polls
- Skip step screenshots
- Faster result polling (~0.35s)
- Plate queue restored after run (not wiped)

Use `--slow` or `CHECK_FAST=0` for full dashboard-style waits.

### Env

| Var | Default | Meaning |
|-----|---------|---------|
| `CHECK_TERM` | `3` | 1 / 3 / 6 / 12 |
| `CHECK_HEADLESS` | `1` | `0` = visible |
| `CHECK_TIMEOUT` | `240` | seconds for one result |
| `CHECK_MAX_PLATES` | `1` | plates this run |
| `CHECK_FAST` | `1` | shorter waits / no screenshots |
| `CHECK_NOTIFY` | `1` | macOS notification |
| `CHECK_BUBBLE` | `1` | result bubble widget |
| `CHECK_LOG` | `~/Documents/Numbers_WA_Check_Results.txt` | append log |

## Install Numbers service (Automator Quick Action)

```bash
bash /Users/adminuser/r/scripts/numbers-check/install_service.sh
```

This installs:

| Path | Role |
|------|------|
| `~/Library/Services/Check.workflow` | Automator Quick Action (Services menu) |
| `~/Library/Scripts/NumbersCheck/Check.scpt` | Compiled AppleScript (reads selection, runs check, notifies) |
| `scripts/numbers-check/Check.workflow` | Project copy of the same package |

If **Check** does not appear under Services:

1. **System Settings → Keyboard → Keyboard Shortcuts → Services** → enable **Check**
2. Quit and reopen **Numbers**
3. Or log out/in once after first install

### Use

1. Open a Numbers sheet with card rows  
2. Select cells:
   - **One card:** `pan · 08/27 · cvv` (one row)
   - **Several cards (sequential batch):** select multiple rows of the same columns  
3. Right-click → **Services** → **Check**  
4. You get:
   - Immediate banner: **Numbers Check / Running…**
   - Final banner: **Numbers Check — STATUS** with plate + card last4 (Glass sound)
   - Results dialog (Open Log / OK)

Manual test (Numbers must be open with a selection):

```bash
osascript ~/Library/Scripts/NumbersCheck/Check.scpt
```

Notifications use Notification Center. Allow **Script Editor** / **osascript** / **Automator** banners in  
**System Settings → Notifications** if they do not appear.

### Result bubble

After a check finishes, a small **HTML expanding bubble** opens (Chrome app window if available, else default browser) — no tkinter required:

- **Collapsed:** status glyph (✓ / !)  
- **Click / –** expand or collapse  
- **✕** close  

```bash
# Preview the widget
python3 scripts/numbers-check/result_bubble.py --demo
```

Disable: `CHECK_BUBBLE=0` · write only: `CHECK_BUBBLE_OPEN=0`

### Multi-card sequential batch (option A)

Select **several rows** (same 3 or 4 columns). Check runs **one after another** (not in parallel):

```bash
# dry-run shows all parsed cards
python3 scripts/numbers-check/check.py --dry-run \
  4304570000044245 08/27 823 \
  4111111111111111 01/28 111
```

- Needs **one free plate per card** in `results/wa_scanner/wa_hits.txt`
- Notification: `batch 2/3` style summary  
- Bubble lists each card’s outcome  
- Unused plates are left in the queue; used plates stay consumed by checkout  

## Integration map

```
Numbers selection
    → Check.applescript
        → scripts/numbers-check/check.py
            → ppsr/wa_checkout_controller.py
                → parse_card_cells / set_card_queue / start_checkout(term=3)
                    → npx tsx src/checkout.ts
                        → results/wa_checkout/wa_checkout_results.json
            → stdout + notification + Documents log
```

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| “No plates in queue” | Fill `results/wa_scanner/wa_hits.txt` or run rego finder |
| Parse error | Select pan + expiry + cvv only |
| Node / tsx not found | Install Node; ensure `/opt/homebrew/bin` on PATH |
| Hangs | Check `results/wa_checkout/wa_checkout_log.txt`; raise `CHECK_TIMEOUT` |
| Wrong term | `CHECK_TERM=3` is forced by the AppleScript env prefix |
