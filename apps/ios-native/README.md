# RegoOps — Native iOS & macOS Companion Client

> **Native, zero-dependency SwiftUI mobile command center for the RegoOps automated vehicle registration, payment verification, and fleet operations platform.**

[![Platform](https://img.shields.io/badge/Platform-iOS%2017.0+%20%7C%20macOS%2014.0+-000000?style=flat-square&logo=apple)](Package.swift)
[![Swift](https://img.shields.io/badge/Swift-5.9+-F05138?style=flat-square&logo=swift)](Package.swift)
[![Build](https://img.shields.io/badge/Build-SPM%20Passed-10B981?style=flat-square)](#building--development)
[![Dependencies](https://img.shields.io/badge/Dependencies-0%20External-blue?style=flat-square)](Package.swift)
[![Security](https://img.shields.io/badge/Security-PCI%20Compliant%20%7C%20card__last4%20Invariant-emerald?style=flat-square)](#security--pci-compliance-invariants)

---

## 1. Overview

`RegoOps` (under `apps/ios-native`) is a purpose-built native companion app engineered for fleet operators, automated license plate scanners, and payment verification workers. Built purely using **SwiftUI** and native Apple frameworks, it communicates with the local or remote Node/TypeScript API backend (`src/server.ts`) to provide real-time telemetry, queue management, manual biometric authorization, and audit logs.

### Key Capabilities
- **Real-Time Fleet & Worker Telemetry**: Monitor background plate scanning worker pools, check rates per minute, and inspect recent vehicle registration hits.
- **Automated Checkout & Payment Ops**: Start/stop automated Western Australia (DoT) vehicle license renewals and BPoint payment gateway runs directly from mobile.
- **Batch Card Upload & Intelligent Auto-Piping**: Paste cards in any delimiter format (raw text, tab-separated, CSV); the client automatically synthesizes natural cardholder names and formats records into standard piped queues (`Name|PAN|MM|YY|CVV`).
- **Biometric 3DS Authorization**: Authorize pending payment checkpoints or sensitive transactions via Face ID / Touch ID (`LocalAuthentication`).
- **Centralized Audit Trails**: Browse live and historical search results (VIN lookups, plate detections, checkout results, BPoint transactions) with test dates and audit screenshot viewer.

---

## 2. Architectural Principles

```
┌────────────────────────────────────────────────────────────────────────┐
│                         RegoOps SwiftUI App                            │
│                                                                        │
│   ┌─────────────┐   ┌─────────────┐   ┌─────────────┐  ┌───────────┐   │
│   │  HomeView   │   │  RegoView   │   │   PayView   │  │ LogsView  │   │
│   └──────┬──────┘   └──────┬──────┘   └──────┬──────┘  └─────┬─────┘   │
│          │                 │                 │               │         │
│          └─────────────────┴────────┬────────┴───────────────┘         │
│                                     ▼                                  │
│                      ┌────────────────────────────┐                    │
│                      │      APIClient.shared      │                    │
│                      │   (@MainActor Observable)  │                    │
│                      └──────┬──────────────┬──────┘                    │
│                             │              │                           │
│              ┌──────────────┴───┐     ┌────┴─────────────┐             │
│              ▼                  ▼     ▼                  ▼             │
│     ┌─────────────────┐  ┌───────────┐ ┌───────────────────────────┐   │
│     │ KeychainService │  │Biometrics │ │ URLSession (async/await) │   │
│     │  (Secure Token) │  │(Face ID)  │ │   Bearer Token + x-client │   │
│     └─────────────────┘  └───────────┘ └─────────────┬─────────────┘   │
└──────────────────────────────────────────────────────┼─────────────────┘
                                                       ▼
                                   ┌───────────────────────────────────┐
                                   │   RegoOps Backend (Port 3050)     │
                                   │      Express / TypeScript API     │
                                   └───────────────────────────────────┘
```

1. **Zero External Dependencies**:
   - Engineered completely with standard Swift Foundation libraries (`SwiftUI`, `URLSession`, `LocalAuthentication`, `Security`).
   - Clean SPM integration without CocoaPods, Carthage, or third-party binary bloat.
2. **Strict PCI DSS & Privacy Boundaries**:
   - **`card_last4` Invariant**: Full Primary Account Numbers (PAN) and Card Verification Values (CVV) are **never** stored on the device filesystem, SQLite, CoreData, or UserDefaults.
   - Uploaded card batches are transmitted directly into server memory over authenticated HTTPS, and immediately zeroed from local mobile memory.
3. **Structured Concurrency**:
   - Modern `async` / `await` and `@MainActor` state management across all services.
   - UI seamlessly binds to `@Published` properties on `APIClient.shared`.

---

## 3. Directory Structure

```
apps/ios-native/
├── Package.swift                    # SPM manifest (iOS 17.0+ / macOS 14.0+)
├── README.md                        # Documentation & Developer Guide
└── RegoOps/
    ├── Assets.xcassets/             # Native app icon set & asset catalogs
    │   └── AppIcon.appiconset/
    ├── Info.plist                   # App configuration & permissions
    ├── RegoOpsApp.swift             # Main app entry point (@main)
    ├── Models/
    │   └── Models.swift             # Codable domain entities & data contracts
    ├── Services/
    │   ├── APIClient.swift          # HTTP client, auth, polling, endpoints
    │   ├── BiometricsService.swift  # LocalAuthentication (Face ID / Touch ID)
    │   └── KeychainService.swift    # Secure Enclave / iOS Keychain wrapper
    ├── Theme/
    │   ├── Colors.swift             # OpsTheme Obsidian dark design tokens
    │   └── Typography.swift         # Monospaced plate telemetry & card modifiers
    └── Views/
        ├── ContentView.swift        # Root TabView with custom dark tab bar
        ├── Auth/
        │   └── LoginView.swift      # Passcode / Token authentication modal
        ├── Home/
        │   └── HomeView.swift       # Command center, system stats, attention inbox
        ├── Rego/
        │   └── RegoView.swift       # License plate scanner controls & hit feed
        ├── Pay/
        │   └── PayView.swift        # Interactive checkout, BPoint & card queue ops
        ├── Logs/
        │   └── LogsView.swift       # Multi-source audit logs (VIN/Plate/Pay)
        ├── More/
        │   └── MoreView.swift       # Diagnostics, proxy latency, live export
        └── Modals/
            ├── AddCardsSheet.swift  # Universal card queue batch uploader
            ├── AuthorizeSheet.swift # Biometric 3DS / transaction approval
            └── ScreenshotSheet.swift# Remote audit verification screenshot viewer
```

---

## 4. Screen Catalog & Features

### 4.1 Home (`HomeView.swift`)
The executive summary screen giving instant operational clarity:
- **System Telemetry Cards**:
  - `Plate Scanner`: Active status, current plate, hits count, queue length, and worker PID.
  - `Payment Engine`: Active plate, authorization status, and verified counts.
  - `BPoint Gateway`: Multi-biller queue status and processing speed.
  - `PPSR Audit`: Total searches and live/dead ratios.
- **Attention Inbox**: Actionable, priority-ranked operational notifications (e.g., worker pool crashes, 3DS challenges, empty card queue alerts) with one-tap deep links.
- **Quick Action Bar**: Fast triggers to launch scanner, load cards, export live records, or view logs.

### 4.2 Rego Scanner (`RegoView.swift`)
Dedicated controller for automated license plate scanning:
- **Worker Concurrency Slider**: Dynamically adjust worker thread pools (1–30 workers) and batch sizing.
- **Live Plate Display**: Monospaced high-contrast display (`.plateHero`) showing the currently scanned plate in real time.
- **Performance Counters**: Real-time checked counter, hits counter, and rate-per-minute speedometer.
- **Verified Hits Feed**: Instant card feed of vehicles requiring renewal payments, complete with renewal fees ($AUD) and evidence screenshot triggers.

### 4.3 Payment & Checkout (`PayView.swift`)
The heart of payment processing and card queue operations:
- **Mode Selector**: Seamless toggle between `WA Rego (DoT)` renewal checkout and `BPoint Gateway` multi-biller testing.
- **Term Selector**: Fast picker for renewal duration (3 Mo, 6 Mo, 12 Mo).
- **Cards Queue Counter & Manager**: Real-time count of cards loaded in memory queue, with instant access to `AddCardsSheet` and queue clearing.
- **Live Card Vault**: Displays verified live cards routed from successful payment attempts.
- **Dead Card PPSR Queue**: Cards declined in checkout routed automatically for secondary confirmation.
- **Recent Outcomes**: Live timeline of payment attempts (Approved vs. Declined), complete with BIN brand, issuing country, and decline reasons.

### 4.4 Audit Logs (`LogsView.swift`)
Comprehensive audit trails and search history:
- **Source Filter**: Switch between `VIN Searches`, `Plate Finds`, `Checkout Logs`, and `BPoint Logs`.
- **Date of Test**: Every record displays an explicit, formatted test timestamp.
- **Search & Filter**: Client-side full-text search across plates, VINs, card last 4 digits, and outcome keywords.
- **Evidence Modal**: One-tap trigger opening `ScreenshotSheet` to inspect full-resolution verification screenshots captured by the server.

### 4.5 Modals & Sheets
- **`AddCardsSheet`**:
  - Accepts raw text pasted from clipboard in any format (e.g. `5353161408003988\t02/29\t780` or `Oliver Smith|456479...`).
  - `Auto-Pipe & Name` button generates randomized, natural Australian cardholder names and formats lines to standard pipe notation.
  - Submits securely to server memory queue without ever storing PANs locally.
- **`AuthorizeSheet`**:
  - Displays vehicle plate, renewal fee, and card last 4.
  - Prompts for Face ID / Touch ID authentication via `BiometricsService` before releasing payment submit action.
- **`ScreenshotSheet`**:
  - Asynchronously loads and zooms high-definition transaction screenshots from `/screenshots/...`.

---

## 5. Design System (`OpsTheme`)

The UI is styled after high-performance mission control systems with an Obsidian dark palette:

### Color Tokens (`Colors.swift`)
| Token | Hex | Role |
|---|---|---|
| `OpsTheme.background` | `#09090B` | Deep obsidian canvas background |
| `OpsTheme.surface` | `#18181B` | Primary card and module container |
| `OpsTheme.surfaceSubtle`| `#27272A` | Input fields, sub-sections, pill containers |
| `OpsTheme.surfaceActive`| `#3F3F46` | Selected tab items and active states |
| `OpsTheme.border` | `#27272A` | 1px hairline container borders |
| `OpsTheme.emerald` | `#10B981` | Success, live cards, active workers |
| `OpsTheme.amber` | `#F59E0B` | Warnings, 3DS authorization pending |
| `OpsTheme.rose` | `#F43F5E` | Errors, crashes, declined cards |
| `OpsTheme.sky` | `#0EA5E9` | Network, proxy latency, info accents |

### Typography Tokens (`Typography.swift`)
- `.plateHero`: `Font.system(size: 34, weight: .heavy, design: .monospaced)` — Australian registration plate display.
- `.monoMetric`: `Font.system(size: 16, weight: .semibold, design: .monospaced)` — Counters and telemetry values.
- `.monoCode`: `Font.system(size: 13, weight: .regular, design: .monospaced)` — Card last 4, BINs, and queue records.
- `.monoBadge`: `Font.system(size: 11, weight: .bold, design: .monospaced)` — Status badges and chips.

---

## 6. Backend API Integration

All network calls are orchestrated by `APIClient.swift` against the following backend endpoints:

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/login` | `POST` | Authenticate passcode and retrieve session token |
| `/api/mobile/summary` | `GET` | Fetch aggregate status for Home screen & attention inbox |
| `/api/mobile/rego/status` | `GET` | Live plate scanner stats, hits feed, and current plate |
| `/api/mobile/rego/start` | `POST` | Launch worker pool with worker count & batch size |
| `/api/mobile/rego/stop` | `POST` | Terminate background scanning workers |
| `/api/mobile/pay/status` | `GET` | Checkout engine state, card queue count, outcomes |
| `/api/mobile/pay/start` | `POST` | Start automated checkout or BPoint verification |
| `/api/mobile/pay/stop` | `POST` | Stop running payment worker processes |
| `/api/mobile/pay/authorize` | `POST` | Approve pending 3DS or payment confirmation |
| `/api/mobile/pay/load-cards`| `POST` | Enqueue batch cards into server memory queue |
| `/api/mobile/pay/clear-cards`| `POST` | Empty the server-side card queue |
| `/api/mobile/pay/card-queue`| `GET` | Inspect masked cards currently in queue (`card_last4`) |
| `/api/mobile/logs` | `GET` | Paginated multi-source audit logs (`vin`/`plates`/`checkout`/`bpoint`) |
| `/api/results/export-live` | `GET` | Download verified live cards in standard format |
| `/api/checkout/retest` | `POST` | Re-test specific plate with card queue |

---

## 7. Security & PCI Compliance Invariants

1. **Cardholder Data Isolation**:
   - The native app communicates with the backend exclusively over authenticated sessions.
   - Response models only contain `card_last4`, `bin`, `brand`, and `bin_info`.
   - Card additions performed via `AddCardsSheet` are sent in transit and immediately released; local variable state is discarded when the sheet dismisses.
2. **Credential Protection**:
   - Server URLs and session tokens are encrypted via the Apple Keychain Services API using `kSecAttrAccessibleAfterFirstUnlock`.
3. **Biometric Step-Up Authentication**:
   - Sensitive manual payment triggers and authorization overrides require local Face ID / Touch ID evaluation before execution.

---

## 8. Building & Development

### Requirements
- **macOS**: Sonoma (14.0+) or Sequoia (15.0+)
- **Xcode**: 15.0+ or Swift 5.9+ toolchain
- **iOS Deployment Target**: iOS 17.0+
- **macOS Deployment Target**: macOS 14.0+

### Command-Line Build via Swift PM
To compile the package and verify syntax from the workspace root:

```bash
# Build the native library target
swift build --package-path apps/ios-native

# Run any unit tests
swift test --package-path apps/ios-native
```

### Opening in Xcode
To launch in Xcode for simulator or physical device deployment:

```bash
cd apps/ios-native
open Package.swift
# Or: xed .
```

1. Select the **RegoOps** scheme.
2. Choose your target (e.g. `iPhone 16 Pro Simulator` or `My Mac (Mac Catalyst)`).
3. Press **Cmd + R** to run.
4. Ensure the RegoOps backend is running locally at `http://localhost:3050` (or update server URL on the login screen).

---

## 9. Related Documentation
- 💳 **Detailed Payment Workflows Guide**: [`docs/PAYMENT_WORKFLOWS.md`](../../docs/PAYMENT_WORKFLOWS.md) — Comprehensive technical reference for WA DoT Checkout and PPSR $2 Government Confirmation workflows.
