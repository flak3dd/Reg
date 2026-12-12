# Checkout Automation Scripts

Extracted scripts for **PPSR**, **WA Checkout**, and **BikeFacts**.

---

## File Index

| File | Lines | Role |
|---|---|---|
| `checkout.ts` | 976 | **WA DoT Checkout** — Playwright automation against `online.transport.wa.gov.au`. Scans verified plates, fills card details, classifies outcomes (SUCCESS/FAILED/NO_PAYMENT_REQUIRED), screenshots, routes live cards to vault and dead cards to `ppsr/input_cards.txt`. Entry point: `npx tsx src/checkout.ts`. Wrapped by `scripts/run_checkout.sh`. |
| `checkout_bikefacts.ts` | 1043 | **BikeFacts Checkout** — Playwright automation against `bikefacts.com.au` (PPSR bike-history report lane). VIN/Rego lookup → payment form → ASP.NET submit → receipt. Site-side 500s are handled via canary probes + retry ladder with cool-down. Entry: `npx tsx src/checkout_bikefacts.ts`. |
| `checkout_boatfacts.ts` | 934 | **BoatFacts Checkout** — Playwright automation against `boatfacts.com.au` (PPSR boat-history / HIN report lane). HIN lookup (via `hin_generator.py` or BOATFACTS_HIN env) → payment form → ASP.NET submit → receipt. Mirrors `checkout_bikefacts.ts` payment-form/outcome logic; differs in HIN vehicle-ID field and BOATFACTS_* config. Entry: `npx tsx src/checkout_boatfacts.ts`. |
| `checkout_helpers.ts` | 1849 | **Shared helpers** — form selectors, pacing, stealth automation, logging, card extraction/normalisation, mask/redact, file paths, screenshot/data dirs. Imported by `checkout.ts`, `checkout_bikefacts.ts`, and `checkout_boatfacts.ts` (and the server). Unit-testable without Playwright. |
| `run.py` | 933 | **PPSR VIN Search** — Python Playwright tool for `ppsr.gov.au` ($2.00 AUD/gov search). Generates Australian VINs (ISO 3779), personas, loads cards from `ppsr/input_cards.txt`, runs VIN search, records stolen/encumbrance/write-off results, downloads PDF certificates. CLI + interactive menu + `--batch` mode. |
| `wa_checkout_controller.py` | 934 | **WA Checkout Controller** — Python subprocess wrapper around `src/checkout.ts` (spawns `node_modules/.bin/tsx`). Start/stop/is_running, term config, fast mode, Numbers Check integration (`run_numbers_check`). Used by `scripts/numbers-check/check.py` and the dashboard. |

---

## Dependencies Between Files

```
checkout.ts ─────────────────────────────┐
checkout_bikefacts.ts ────────────────────┤
                                         ▼
                                checkout_helpers.ts  (selectors, pacing, card utils, paths)
                                         │
          ┌──────────────────────────────┼──────────────────────────────┐
          ▼                              ▼                              ▼
     run.py                   wa_checkout_controller.py         server.ts / dashboard
   (PPSR $2 search)          (spawns checkout.ts)              (API routes, workers)
```

- `checkout.ts`, `checkout_bikefacts.ts`, and `checkout_boatfacts.ts` all depend on `checkout_helpers.ts`.
- `wa_checkout_controller.py` spawns `checkout.ts` as a subprocess.
- `run.py` is independent (standalone PPSR worker).

---

## Quick Start

### WA DoT Checkout
```bash
cd /Users/adminuser/r
# ensure hits queue exists
: > results/wa_scanner/wa_hits.txt
# set term (1|3|6|12)
printf '{"term":3}\n' > data/wa_checkout_term.json
# run
npx tsx src/checkout.ts
# or via wrapper
bash scripts/run_checkout.sh
```

### BikeFacts Checkout
```bash
cd /Users/adminuser/r
# card queue: bpoint/cards_queue.txt (shared) or BIKEFACTS_CARDS_QUEUE
npx tsx src/checkout_bikefacts.ts
```

### BoatFacts Checkout
```bash
cd /Users/adminuser/r
# card queue: bpoint/cards_queue.txt (shared) or BOATFACTS_CARDS_QUEUE
# HIN: set BOATFACTS_HIN env, or let hin_generator.py generate one
npx tsx src/checkout_boatfacts.ts
```

### PPSR VIN Search
```bash
cd /Users/adminuser/r
# cards in ppsr/input_cards.txt (cc|mm|yy|cvv, one per line)
python3 ppsr/run.py           # interactive
python3 ppsr/run.py --batch --count 5 --headless   # dashboard batch
```

### WA Checkout Controller (Python side)
```python
import wa_checkout_controller as c
c.start_checkout(term=3, fast=True)
c.is_running()
c.stop_checkout()
```
