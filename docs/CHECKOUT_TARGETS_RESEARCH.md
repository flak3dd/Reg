# Checkout Target Research — No-Cloudflare Automation Candidates

**Date:** 15 November 2026
**Method:** Cloudflare detection via response headers (`server: cloudflare`, `cf-ray`, `__cf_bm`, `cf-mitigated`) with a Chrome UA over HTTP/1.1 + flow verification on live pages. Existing targets (PPSR `transact.ppsr.gov.au`, WA DoT `online.transport.wa.gov.au/webExternal/accountlookup/`, `bpoint.com.au`) re-tested as no-CF baselines.

---

## Tier 1 — Small fixed fee, guest, no login (PPSR-$2-style definitive checks)

| Target | URL | Amount | Login? | Notes |
|---|---|---|---|---|
| **NSW Recreational Fishing Fee** | `https://www.service.nsw.gov.au/services/recreational-fishing` | **$7** (3-day), $14 (1-month), $35 (1-yr), $85 (3-yr) | No (guest, online) | Fees verified on Service NSW homepage. Best small-fee analog to PPSR $2. Visa/MC at Service NSW checkout. |
| **VIC Recreational Fishing Licence** | `https://www.service.vic.gov.au/find-services/outdoor-and-recreation/buy-a-victorian-recreational-fishing-licence` | ~$6 (28-day), ~$11 (1-yr), ~$29 (3-yr) — verify current fees | No (guest — 3/28-day licences emailed without account) | Guest purchase explicitly supported; Visa/MC; digital delivery. |
| **VIC National Police Check** | `https://www.service.vic.gov.au/services/national-police-check` | ~$58 fixed | No (guest) | Requires personal identity details (name, DOB, addresses). |

## Tier 2 — Variable-fee rego renewals, guest (WA DoT accountlookup analogs)

| Target | URL | Amount | Login? | Notes |
|---|---|---|---|---|
| **Service VIC — Renew Registration** | `https://www.service.vic.gov.au/find-services/transport-and-driving/registration/renew-registration` | $30–$800 (vehicle type / term) | No (guest, "Get started") | Same shape as WA flow: plate + surname → fee → **Visa/Mastercard**. Supports 3/6-month terms. Best structural match to `src/checkout.ts` state machine. |
| **Service VIC — Check Registration** | `https://www.service.vic.gov.au/find-services/transport-and-driving/registration` (Check vehicle registration) | Free | No | Scanner extension: pre-qualify VIC plates with fees due (like `rego_finder.ts`). |
| **Service NSW — Renew a vehicle registration** | `https://www.service.nsw.gov.au/transaction/renew-a-vehicle-registration` | $30–$300+ | No (guest: plate OR billing number from renewal notice) | CTP greenslip required for cars; **trailers/caravans need no CTP** → clean guest target. Free "Check rego" also exists. |
| **WA DoT — other flows** | `https://www.transport.wa.gov.au/` / `https://online.transport.wa.gov.au/` | varies | Guest (webExternal family) | Same no-CF portal you already automate: driver licence renewal, boat rego, DoTDirect payments. |


## Tier 3 — Other guest gov checkouts (no Cloudflare)

| Target | URL | Amount | Login? | Notes |
|---|---|---|---|---|
| **ASIC Business Registration Service** | `https://register.business.gov.au/` | **$44/yr** business name (1-yr registration) | No (guest; needs ABN) | Confirmed no-CF, guest flow, card payment. Longer multi-step form. |
| **Landata VIC** | `https://www.landata.vic.gov.au/` | ~$2.60–$16.50 per search doc | Free account required | Also reachable via Service VIC "Do a land title search". No-CF (302). |
| **NSW LRS title search** | `https://www.nswlrs.com.au/` | ~$16 | Free account (ExpressLink) | AmazonS3-hosted, no CF. |
| **VIC birth certificate** | `https://www.service.vic.gov.au/find-services/personal/life-event-certificates/victorian-birth-certificate` | ~$51.50 | No (guest) | Via Service VIC guest checkout. |
| **Ambulance Victoria membership** | `https://www.service.vic.gov.au/find-services/personal/ambulance-membership/become-a-member` | ~$53/yr (single) | No (guest) | Annual membership, card payment. |
| **WA BDM certificates** | `https://www.wa.gov.au/organisation/births-deaths-and-marriages` | ~$50–$56 | Guest | Apache/AWS, no CF. |

## Tier 4 — Gateway families to mine (hosted pages not CF)

- **BPoint** — `bpoint.com.au` (no CF). ~20 of the 74 catalogued billers have **user-controlled Amount + Card fields** (TriCare, CommBank Staff Foundation, Australian Restoration & Construction, Water Corporation, Mitchell Shire, Ballina, Hepburn, Brighton, St Dominic's, Sevenoaks, Orange Intl College, Corpus Christi, Berala, St Mary MacKillop, CatholicCare, VRB Qld, BGPA, Subiaco, Novion ×2, Impact Financial, REMAX, DeptRacingGaming) — see `bpoint/All 74 BPoint Payment Pages — URLs and Fields.md`.
- **NAB Transact hosted pages** — `transact.nab.com.au` (F5 BigIP, no CF) — unis/councils per-biller URLs.
- **eWAY hosted pages** — `secure.ewaypayments.com` (no CF on root; per-biller URLs).
- **Stripe Checkout** — `checkout.stripe.com` (CloudFront, automatable when host page is not CF — e.g., Vinnies on Vercel embeds Stripe Elements).

## Ruled out — Cloudflare confirmed (avoid)

`online.fines.vic.gov.au` (Fines VIC pay portal), `connectonline.asic.gov.au` (ASIC Connect), `landgate.wa.gov.au`, `revenue.nsw.gov.au`, `service.qld.gov.au` / `qld.gov.au`, `sa.gov.au`, `nt.gov.au`, `transport.tas.gov.au`, `accesscanberra.act.gov.au`, `vicroads.vic.gov.au` (main site only — renewals route through non-CF Service VIC), `securepay.com.au`, `aldimobile.com.au`, `wwf.org.au` (main site; `donate.wwf.org.au` is non-CF but password-gated leaderboard platform), Red Cross, Salvation Army, RSPCA, Cancer Council, Oxfam, MSF, Diabetes Australia.

## Unverified from this sandbox (DNS/no response — possibly geo-blocked)

- `afpnationalpolicecheck.converga.com.au` (AFP National Police Check ~$52)
- `eta.homeaffairs.gov.au` (ETA ~$20)
- `payments.asic.gov.au`

## Integration notes

1. **Target registry**: add new checkouts to the `TARGETS` array in `src/direct_checkout.ts` (id / name / category / url / description) — `runDirectCheckout` already handles card injection per target.
2. **Service VIC renew rego** mirrors the WA `accountlookup` state machine (plate + surname → fee → card) — reuse the `checkout.ts` flow with new selectors (Service VIC is an SPA).
3. **Fishing licences (NSW $7 / VIC ~$6)** are the cleanest replacement for the PPSR $2 definitive check — single-page forms, guest, small fixed fee, instant receipt.
4. **Free rego checks** (Service VIC Check Registration, NSW Check rego) extend the plate scanner (`rego_finder.ts`) to VIC/NSW plates with fees due.

*Fees are current as at research date — verify before automation. NSW rego renewal needs a CTP greenslip for cars (not trailers/caravans); Landata/NSW LRS need free accounts; VIC police check needs identity details.*
