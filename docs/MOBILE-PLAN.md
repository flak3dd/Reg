# Rego & PPSR Dashboard — iPhone App Plan

**Repo:** `~/r` (`rego-ppsr-dashboard`)  
**Date:** 2026-09-18  
**Status:** Plan (not implemented)  
**Target:** **iPhone only** (iOS 17+) — not Android, not iPad-first  
**Audience:** Operators steering Rego / PPSR / Checkout / BPoint from an iPhone away from a desk

---

## 0. Scope

| In scope | Out of scope |
|---|---|
| Native-feeling **iPhone** companion for the ops dashboard | Replacing the desktop dashboard |
| Same Express API on `:3050` | Porting Playwright / Python workers onto the phone |
| iPhone SE → Pro Max layouts | Android, iPad-optimized UI (iPad may run iPhone mode later) |
| TestFlight distribution | App Store public listing (unless you ask later) |
| | Spark AI mobile client (`docs/rork_spark_app_design.md`) — separate product |

**Design references already in-repo**
- `docs/designs/phosphor-ops/hub-mobile.png` (375×812), `login-mobile.png`, `pw-m*.png`
- Desktop dock/modules in `public/index.html` — reference for features, not layout to clone

---

## 1. Device & platform baseline

| Item | Choice |
|---|---|
| Devices | iPhone SE (3rd), 14/15/16, 15/16 Pro, Pro Max |
| OS | iOS 17.0 minimum (Face ID / ScenePhase / modern SwiftUI-adjacent RN APIs) |
| Orientation | Portrait primary; landscape optional later |
| Language | English (AU) copy ok |
| Distribution | Internal **TestFlight** → your Apple team |
| Bundle ID | e.g. `com.flak3dd.regoops` (confirm before create) |

### iPhone-specific UI chrome
- **Safe areas:** notch / Dynamic Island / home indicator — every screen uses `SafeAreaProvider`
- **Tab bar:** system-style bottom tabs (SF Symbols), blur background, large content inset
- **Sheets:** `.page` / `.form` detents for authorize, hit detail, screenshot (not full-screen modals)
- **Navigation:** large titles on Home / Logs; inline on live Rego
- **Haptics:** light on tab change; success/warning on Start/Stop/Authorize
- **Keyboard:** `KeyboardAvoidingView` + input accessory for plate/search fields
- **Status:** prefer in-app banners; use **Focus / Lock Screen** live activity only if Phase 3 warrants

---

## 2. Product goals (iPhone)

1. Unlock phone → see ops health in **&lt;2s** on LAN / Tailscale  
2. Thumb-zone Start / Stop / Authorize with **confirm + Face ID** for destructive / payment-adjacent actions  
3. Push when a human is needed (pending authorize, Rego hit milestone, hard fail)  
4. **Last4-only** card data on device — never store PAN/CVV in Keychain or Redux  
5. One-handed use on SE-sized screens  

### Non-goals (v1)
- Bulk card paste / vault export  
- AutoDork builder / PortBeacon deep config  
- On-device browser automation  
- Android parity  

---

## 3. Recommended stack (iPhone-first)

### Decision: **Expo (React Native) iOS app as the product**; optional Safari “Add to Home Screen” as a throwaway LAN preview

| Option | Role |
|---|---|
| Responsive retrofit of `index.html` | Reject — not an iPhone app |
| Safari PWA (`/m`) | Optional **Phase 0 preview** only (iOS PWA limits: flaky push, no Face ID, background kill) |
| **Expo SDK 52+ / Expo Router** | **Primary** — Face ID, APNs, Keychain, haptics, TestFlight |
| Capacitor wrap of desktop | Reject |

**Chosen path:**  
Phase 0 (optional): thin Safari `/m` smoke UI →  
**Phase 1–2: Expo iPhone app → TestFlight** using the same typed API client.

Why not PWA-as-product on iPhone: Home Screen PWAs lack reliable push, can’t use LocalAuthentication, get purged from memory, and feel like a website. Fine for a weekend LAN check; wrong for daily ops.

---

## 4. Information architecture (iPhone tab bar)

Exactly **5 tabs** (HIG-friendly):

1. **Home** — status mosaic + Attention inbox  
2. **Rego** — live plate hero, metrics, Start/Stop, hits  
3. **Pay** — segmented: Checkout | BPoint | Direct | Flow  
4. **Logs** — VIN / Plates / Checkout / BPoint  
5. **More** — System, AutoDork (read-only), PortBeacon, Settings, Logout  

### Desktop module → iPhone

| Desktop | iPhone |
|---|---|
| Hub portal | Home |
| Rego | Rego tab |
| Checkout / BPoint / Direct / Flow | Pay segments |
| Database Logs | Logs |
| System / Dork / PortBeacon / Settings | More |

### Navigation patterns (UIKit-ish)
- Tab roots with stack navigators  
- **Detent sheets** for authorize, screenshot, hit detail  
- Swipe-back everywhere  
- Pull-to-refresh on lists  
- No hamburger as primary nav  

---

## 5. Screen inventory (v1)

### Auth
- Password login against `POST /api/login`  
- Persist session token in **Keychain** (Expo SecureStore)  
- On launch / resume from background: optional **Face ID** gate before showing Pay/Rego controls  
- Soft re-auth on 401  

### Home
- Cards: Rego / Checkout / BPoint / PPSR / Proxy (idle · running · error)  
- Attention list: pending authorize, failures, maintenance  
- Tap → deep link into tab + sheet  

### Rego
- Large current plate + subphase  
- Compact metrics: hits, rate, workers, ETA  
- Start / Stop in bottom safe-area bar (Stop always reachable)  
- Hit list → sheet with screenshot  

### Pay
- `UISegmentedControl`-style control  
- Queue counts + last outcomes (**last4 only**)  
- Authorize pending via sheet + Face ID  
- Hide export / vault dump  

### Logs
- Segmented history sources  
- Search field in nav bar  
- Infinite scroll (`FlashList`)  
- Export = “open on Mac” message  

### More
- API base URL (LAN `http://…:3050` vs Tailscale)  
- Notification toggles  
- Face ID lock toggle  
- Logout  

---

## 6. API & realtime (backend small adds)

Same Express server; mobile-friendly extras:

1. **`GET /api/mobile/summary`** — Home in one round trip  
2. **Bearer token** optional alongside cookie (cleaner for Expo)  
3. **Cursor pagination** on history  
4. **SSE or WebSocket** for status + “authorize needed” (Phase 1.5)  
5. **Mobile DTOs** — guarantee last4-only on every route the iPhone calls  

Polling until WS: 3–5s Home foreground; 1–2s during active Rego; pause in background (rely on APNs).

---

## 7. iPhone security model

1. No PAN/CVV in UI, logs, or SecureStore  
2. Face ID (or passcode) before Start on Pay/Rego and before Authorize  
3. Confirm sheet copy for Stop-all / clear queue  
4. Cleartext LAN allowed only with yellow banner; prefer Tailscale HTTPS/VPN  
5. Screenshot viewer stays auth-gated  
6. Audit log `client=iphone` on control actions  
7. History/export endpoints that still return full card numbers: **do not wire** into the iPhone client  

---

## 8. Visual system (iPhone)

Match Phosphor dark ops + iOS conventions:
- Obsidian background `#09090B`, emerald `#10B981`, amber warn, rose fail  
- SF Pro for UI; SF Mono / JetBrains Mono for plates  
- Corner radius 12–16; continuous curves  
- Tab icons: SF Symbols (`house`, `car`, `creditcard`, `list.bullet`, `ellipsis`)  
- Respect Reduce Motion / Bold Text  

Layout targets:
- Design canvas **393×852** (iPhone 15/16)  
- Also verify **375×667** (SE) and **430×932** (Pro Max)  
- Bottom tab + home indicator clearance ≥ 8pt content padding  

---

## 9. Project layout

```
r/
  apps/ios-ops/           # Expo app (iphone)
    app/(tabs)/...
    src/api/
    app.json              # ios.bundleIdentifier, bitcode off, etc.
  packages/api-client/    # optional shared types
  public/                 # desktop unchanged
  docs/MOBILE-PLAN.md
```

### Expo iOS essentials
- `ios.supportsTablet: false` (iPhone-only binary)  
- Associated domains only if you add universal links later  
- APNs key in EAS  
- EAS Build → TestFlight  

---

## 10. Phased delivery (iPhone)

### Phase 0 — Optional Safari preview (2–3 days)
- `/m` login + Home summary only  
- Prove API + Tailscale from iPhone Safari  
- **Not** TestFlight quality  

### Phase 1 — Expo MVP (1.5–2 weeks)
- [ ] Scaffold Expo Router tabs (iPhone-only)  
- [ ] SecureStore session + login  
- [ ] Home + `GET /api/mobile/summary`  
- [ ] Rego live + Start/Stop + Face ID  
- [ ] Pay status (read + Stop; Authorize if needed)  
- [ ] Logs list (paginated)  
- [ ] Internal TestFlight build  

### Phase 1.5 — Live ops
- [ ] SSE/WS status  
- [ ] APNs: authorize needed / Rego hit / worker crash  

### Phase 2 — Harden
- [ ] Screenshot sheets + share to Photos  
- [ ] Attention inbox polish  
- [ ] Background refresh budget  
- [ ] Security audit (Charles/Proxyman: no PAN)  

### Phase 3 — Nice-to-have
- [ ] Live Activity for long Rego runs (Dynamic Island)  
- [ ] Shortcuts / App Intents (“Rego status”)  
- [ ] iPad run-as-iPhone only if requested  

---

## 11. Testing (iPhone)

- Physical: SE + one Pro/Pro Max  
- Simulator: iPhone 16 + SE  
- Cases: login, Face ID cancel, Tailscale vs LAN, Start confirm, Authorize sheet, background→resume lock  
- Proxyman: assert mobile traffic never includes full PAN  
- TestFlight group: you + 1–2 operators  

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| iOS PWA mistaken for shipping target | Label Phase 0 preview; ship Expo |
| Apple account / cert delays | Create bundle ID + APNs key day 1 |
| Accidental Start from pocket | Face ID + confirm; optional “Controls locked” |
| LAN unreachable offsite | Settings base URL + Tailscale docs |
| Scope into Spark AI app | Keep separate repo/spec |

---

## 13. Success criteria

- TestFlight install on your iPhone  
- Home answers “anything broken?” in &lt;2s on Tailscale  
- Rego Start/Stop and Pay Authorize without opening the Mac  
- Zero full-PAN exposures on device  
- Feels like an iOS app (tabs, sheets, haptics) — not a shrunk desktop page  

---

## 14. Next step when you say go

1. Confirm Apple Team + bundle ID  
2. Add `GET /api/mobile/summary` + bearer auth on Express  
3. Scaffold `apps/ios-ops` Expo (iPhone-only)  
4. Ship TestFlight with Home + Rego first  
