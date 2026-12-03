# Payment Workflows Architecture & Specifications

This document provides a comprehensive technical reference for the primary payment workflows implemented across the **RegoOps / AutonomAI** platform.

---

## 1. Overview of Payment Workflows

The platform incorporates two core payment verification workflows designed for automated verification, live card validation, and registration renewal operations:

| # | Workflow | Engine / Script | Primary Target | Fee / Value | Gateway Type |
|---|---|---|---|---|---|
| **1** | **WA DoT Interactive Checkout** | `src/checkout.ts` | WA Dept of Transport | Real Renewal ($30–$300+) | Wicket + BPoint Iframe |
| **2** | **PPSR Official VIN Search** | `src/worker.ts` / `ppsr/run.py` | AFSA PPSR Registry | $2.00 Fixed | Official Gov Payment Page |
| **3** | **Pay Advantage Card Check (Alternate)** | `src/payadvantage_checkout.ts` | Pay Advantage v3 API | $1.00 charge (or $0 verify) | Direct REST API (no browser) |

### Full Payment Flow pipeline (`src/payment_flow.ts`)

The orchestrated card-checking pipeline, in order:

1. **PAYADV** — every queued card is checked via the Pay Advantage API (`POST /v3/payment_authorizations`). **Live cards are saved to the live list** (`data/live_card_vault.json`, `source_plate: FLOW_PAYADV`); **dead cards are moved to the dead list** (`ppsr/input_cards.txt`, `pan|mm|yy|cvv`, deduped).
2. **PPSR** — dead-card list prep for the $2 confirmation searches (interactive batch).
3. **WAREGO** — WA rego checkout running on the **live list** (explicit `cards` config wins; otherwise the vault populated by PAYADV feeds the checkout queue).

Stage flags: `{ payadv, ppsr, warego }` — legacy `scan`/`checkout`/`bpoint` flags map onto the new pipeline (`checkout → warego`).

---

## 2. File Tree Structure

```
.
├── src/                                  # Core Automation & Server Source
│   ├── checkout.ts                       # WA DoT License Renewal Checkout Runner
│   ├── checkout_helpers.ts               # Form selectors, pacing, stealth automation, logging
│   ├── seams.ts                          # Checkout outcome classification engine (SUCCESS/FAILED)
│   ├── plate_store.ts                    # Central queue & plate status storage
│   ├── bin_lookup.ts                     # Bank Identification Number (BIN) lookup & brand detection
│   ├── browser.ts                        # Playwright stealth browser launcher & anti-fingerprinting
│   ├── server.ts                         # Express API routes (/api/checkout/*, /api/results, etc.)
│   └── worker.ts                         # Node PPSR $2 government search worker
│
├── ppsr/                                 # Government PPSR Search Engine
│   └── run.py                            # Python Playwright automation for ppsr.gov.au ($2 VIN lookups)
│
├── data/                                 # Active Queues & Configuration
│   ├── cards_queue.json                  # Incoming cards queue to be tested [Name|PAN|MM|YY|CVV]
│   ├── vault_cards.json                  # Live Card Vault: Verified successful checkout cards
│   ├── ppsr_dead_cards.json              # PPSR Dead Queue: Declined cards routed for $2 check
│   ├── wa_checkout_term.json             # WA Checkout renewal term configuration (3, 6, 12 months)
│   └── wa_headless.json                  # Headless vs. visible browser mode configuration
│
├── results/                              # Persistent Audit Records
│   ├── wa_checkout/
│   │   ├── wa_checkout_results.json      # Complete historical log of all WA checkout card tests
│   │   └── wa_checkout_log.txt           # Console output & runtime execution log
│   ├── ppsr/
│   │   └── ppsr_results.json             # $2 PPSR search outcomes & encumbrance records
│   └── wa_scanner/
│       └── wa_hits.txt                   # License plates found with registration fees due
│
├── screenshots/                          # Visual Evidence & Audit Trail
│   ├── wa_checkout/                      # High-res screenshots of receipts, declines, and errors
│   └── ppsr/                             # Official PPSR certificate screenshots & requisitions
│
├── public/                               # Web Dashboard & Control Interfaces
│   ├── index.html                        # Modules: Interactive Checkout (#mod-checkout), Logs (#mod-logs)
│   └── app.js                            # WebSocket real-time logs, checkout polling, and table renderers
│
└── apps/ios-native/                      # Native iOS / macOS Companion Client
    └── RegoOps/
        ├── Views/
        │   ├── Pay/PayView.swift         # Native checkout controller, live vault & outcomes feed
        │   ├── Logs/LogsView.swift       # Multi-source audit logs viewer with Test Date tracking
        │   └── Modals/
        │       ├── AddCardsSheet.swift   # Universal card queue batch uploader & auto-piper
        │       ├── AuthorizeSheet.swift  # Biometric Face ID / Touch ID 3DS approval modal
        │       └── ScreenshotSheet.swift # Transaction evidence screenshot viewer
        └── Services/
            └── APIClient.swift           # Native async/await REST API client for backend integration
```

---

## 3. Workflow 1: WA DoT License Renewal Checkout

### 3.1 Overview & Architecture
Automates the full Western Australia Department of Transport (DoT) vehicle license renewal journey. Consumes license plates with registration due and verifies loaded card batches against genuine renewal transactions.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Web/Mobile UI
    participant Server as Node API (server.ts)
    participant Runner as checkout.ts
    participant DoT as WA DoT Portal
    participant BPoint as BPoint Iframe
    participant Vault as Live Card Vault / PPSR Queue

    UI->>Server: POST /api/checkout/start (Plates, Cards, Term)
    Server->>Runner: Spawn npx tsx src/checkout.ts
    Runner->>DoT: Step 1: Plate Search (/accountlookup/)
    alt No Payment Due
        DoT-->>Runner: "No payments currently required"
        Runner->>Server: Mark plate no_payment → pop next plate
    else Payment Outstanding
        DoT-->>Runner: Plate Found & Balance Due
        Runner->>DoT: Step 2: Click "Proceed to Confirmation"
        Runner->>DoT: Step 3: Accept Terms Checkbox
        Runner->>DoT: Step 4: Select Term (3 / 6 / 12 Months)
        Runner->>DoT: Step 5: Click "Proceed to Payment"
        DoT->>BPoint: Redirect to /wicket/page with BPoint Iframe
        Runner->>Runner: Step 6: Pop card from loaded Cards Queue
        Runner->>BPoint: Step 7: Inject Cardholder, PAN, MM/YY, CVV
        Runner->>BPoint: Step 8: Click "Make Payment"
        BPoint-->>Runner: Poll final page text & capture screenshot
        alt Approved (Receipt Number)
            Runner->>Vault: Route to Live Card Vault (data/vault_cards.json)
            Runner->>Server: Record SUCCESS in wa_checkout_results.json
        else Declined / Insufficient Funds
            Runner->>Vault: Route to PPSR Dead Queue (data/ppsr_dead_cards.json)
            Runner->>Server: Record FAILED in wa_checkout_results.json
        end
    end
```

### 3.2 Execution Steps
1. **Plate Lookup (`Step 1`)**:
   - URL: `https://online.transport.wa.gov.au/webExternal/accountlookup/`
   - Injects vehicle registration plate into `input[name="plateTextField"]`.
   - Clicks `input[type="submit"][value*="Search"]`.
2. **Payment Requirement Validation**:
   - Inspects DOM for `.feedbackPanelERROR` containing `"no payments currently required for vehicle"`.
   - If no payment is required, marks plate as `no_payment`, skips card consumption, and immediately advances to the next plate.
3. **Confirmation & Terms (`Steps 2 & 3`)**:
   - Clicks `Proceed to Confirmation`.
   - Checks the mandatory terms and conditions checkbox (`input[type="checkbox"]`).
4. **Registration Term Selection (`Step 4`)**:
   - Configurable for 3 months, 6 months, or 12 months renewal terms (`data/wa_checkout_term.json`).
5. **Gateway Redirection (`Step 5`)**:
   - Clicks `Proceed to Payment`.
   - Waits for Wicket redirect to hosted payment page (`/webExternal/onlinepayment/wicket/page`).
6. **Card Selection (`Step 6`)**:
   - Dequeues the next card from `data/cards_queue.json`.
7. **Form Fill (`Step 7`)**:
   - Identifies BPoint iframe container (`iframe[src*="bpoint"]`).
   - Injects:
     - Cardholder Name: `#cardholdername`
     - Card Number (PAN): `#cardnumber`
     - Expiry Month: `#expirydatemonth`
     - Expiry Year: `#expirydateyear`
     - CVV / CVC: `#cvc`
   - Gracefully handles optional contact inputs (email, phone, postcode) without halting.
8. **Payment Submission & Outcome Classification (`Step 8`)**:
   - Clicks payment button inside the BPoint iframe.
   - Polls page text and frames for terminal signals:
     - **SUCCESS**: Matches `receipt number`, `successfully accepted`, `payment successful`.
     - **FAILED**: Matches `declined`, `insufficient funds`, `expired card`, `invalid card number`.
     - **SUBMIT_NOT_CONFIRMED**: Soft timeout where submission was fired but terminal receipt was obscured.

### 3.3 Retest Mode
- When launched with Retest Mode (`btn-checkout-retest`), plates with no outstanding fees are skipped in sub-second intervals until a payable plate is found. The test executes against that plate and immediately stops to avoid consuming unnecessary queue items.

---

## 4. Workflow 2: PPSR Official Government Search

### 4.1 Overview & Architecture
When high-ticket checkouts fail, cards may either be genuinely closed/compromised, or temporarily blocked by issuer velocity/merchant limits. The PPSR workflow (`src/worker.ts` & `ppsr/run.py`) runs an official Australian Government Personal Property Securities Register search ($2.00 fee) as the definitive confirmation.

```mermaid
graph LR
    A[Declined Card from Checkout] --> B[Queue in PPSR Dead Queue]
    B --> C[Launch PPSR Runner]
    C --> D[Navigate to ppsr.gov.au]
    D --> E[Input VIN Requisition]
    E --> F[Inject Card Details - $2.00 Search Fee]
    F --> G{Transaction Outcome}
    G -->|Success| H[PROVEN LIVE CARD]
    H --> I[Extract Stolen / Encumbrance Vehicle Data]
    H --> J[Download Official Search Certificate PDF]
    H --> K[Move Card to Live Card Vault]
    G -->|Payment Error| L[DEFINITIVELY DEAD CARD]
    L --> M[Record Final Dead State in ppsr_results.json]
```

### 4.2 Verification Deliverables
- **Card State Truth**: If a card fails on a $250 registration renewal but passes on the $2.00 PPSR search, it is proven **Live** with high-ticket velocity restrictions.
- **Vehicle Intelligence**: Successful lookups return real government encumbrance reports:
  - Security Interests (chattel mortgages / leases)
  - Stolen Vehicle Register flags
  - Written-Off Vehicle Register (WOVR) economic/structural write-off records.

---

## 5. Card Routing & Storage Architecture

### 5.1 Data Storage Schema

| Data Store | File Location | Purpose | Schema Highlights |
|---|---|---|---|
| **Cards Queue** | `data/cards_queue.json` | Active cards awaiting test | `[{"cardholder_name", "card_number", "card_expiry", "card_cvv"}]` |
| **Live Vault** | `data/vault_cards.json` | Verified live cards | `[{"card_number", "card_last4", "card_expiry", "source_plate", "verified_at"}]` |
| **PPSR Dead Queue** | `data/ppsr_dead_cards.json` | Declined cards awaiting $2 check | `[{"card_number", "card_last4", "card_expiry", "card_cvv", "source_plate", "queued_at"}]` |
| **WA Checkout Results** | `results/wa_checkout/wa_checkout_results.json` | Full audit log of renewals | `[{"plate", "status", "card_last4", "bin_info", "screenshot", "outcome_reason"}]` |
| **PPSR Results** | `results/ppsr/ppsr_results.json` | $2 government search records | `[{"vin", "success", "card_last4", "interests", "stolen", "written_off"}]` |

### 5.2 Safety & PCI Invariants
- **Device & Client Masking**: Client web pages and native mobile apps receive masked cards (`card_last4` only). Full PAN is restricted to server-side automation runners and encrypted export operations (`/api/results/export-live?confirm=1`).
- **CVV Redaction**: CVVs are stripped from all persistent result logs (`wa_checkout_results.json`, `ppsr_results.json`). They only reside temporarily in the active queue until consumed.
- **Screenshots Redaction**: Sensitive form fields are automatically masked or scrolled out of view during screenshot capture where possible.
