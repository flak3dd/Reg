"""
PPSR VIN search tool — combines:
  - Australian VIN generation (ISO 3779 / SAE J853)
  - Australian person/email generation
  - PPSR Quick VIN Search automation (Playwright, $2.00 AUD/search)
  - Interactive CLI menu + non-interactive --batch mode for dashboard

Usage (interactive):
    python ppsr/run.py

Batch mode (used by dashboard "Batch PPSR for list of cards"):
    python ppsr/run.py --batch --count 5 --headless

Card file: "ppsr/input_cards.txt"  (one card per line: cc|mm|yy|cvv)
Each batch search consumes one card from the head of the list, generates a fresh VIN + persona, and records the result.
"""

import argparse
import json
import os
import random
import re
import string
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from playwright.sync_api import sync_playwright, Page, TimeoutError as PWTimeout


# ═══════════════════════════════════════════════════════════════════════════════
# PATH CONFIGURATION
# ═══════════════════════════════════════════════════════════════════════════════
BASE_DIR = Path(__file__).parent.resolve()
ROOT_DIR = BASE_DIR.parent
CARDS_FILE = str(BASE_DIR / "input_cards.txt")
OUTPUT_FILE = str(ROOT_DIR / "results" / "ppsr" / "ppsr_results.json")
SCREENSHOTS_DIR = ROOT_DIR / "screenshots" / "ppsr"
SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)


# ═══════════════════════════════════════════════════════════════════════════════
# VIN GENERATOR
# ═══════════════════════════════════════════════════════════════════════════════

AUSTRALIAN_WMI = {
    "6FP": "Ford Australia (Falcon/Territory)",
    "6G1": "Holden (GM Australia)",
    "6G2": "Holden (GM Australia)",
    "6H8": "Holden Special Vehicles (HSV)",
    "6T1": "Toyota Australia",
    "6FU": "Ford Australia",
    "6G3": "Holden Commodore",
}

VIN_CHARS = string.digits + "ABCDEFGHJKLMNPRSTUVWXYZ"

CHAR_VALUES = {
    "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
    "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
    "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    **{str(i): i for i in range(10)},
}

POSITION_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]

YEAR_CODES = {
    2010: "A", 2011: "B", 2012: "C", 2013: "D", 2014: "E",
    2015: "F", 2016: "G", 2017: "H", 2018: "J", 2019: "K",
    2020: "L", 2021: "M", 2022: "N", 2023: "P", 2024: "R",
    2025: "S", 2026: "T",
}

PLANT_CODES = list("ABCDEFGHJKLMNPRSTUVWXYZ123456789")


def compute_check_digit(vin17: str) -> str:
    assert len(vin17) == 17, f"Expected 17 chars, got {len(vin17)}"
    total = sum(CHAR_VALUES[ch] * POSITION_WEIGHTS[i] for i, ch in enumerate(vin17))
    remainder = total % 11
    return "X" if remainder == 10 else str(remainder)


def random_vds() -> str:
    return "".join(random.choices(VIN_CHARS, k=6))


def random_sequence() -> str:
    return f"{random.randint(1, 999999):06d}"


def generate_vin(wmi: str = None, year: int = None) -> dict:
    if wmi is None:
        wmi = random.choice(list(AUSTRALIAN_WMI))
    if wmi not in AUSTRALIAN_WMI:
        raise ValueError(f"Unknown WMI '{wmi}'. Valid codes: {list(AUSTRALIAN_WMI)}")

    if year is None:
        year = random.choice(list(YEAR_CODES))
    if year not in YEAR_CODES:
        raise ValueError(f"Year {year} not supported. Range: {min(YEAR_CODES)}–{max(YEAR_CODES)}")

    vds = random_vds()
    year_code = YEAR_CODES[year]
    plant = random.choice(PLANT_CODES)
    seq = random_sequence()

    prefix = wmi + vds[:5]
    suffix = year_code + plant + seq
    placeholder = prefix + "0" + suffix
    check = compute_check_digit(placeholder)
    vin = prefix + check + suffix

    return {
        "vin": vin,
        "wmi": wmi,
        "manufacturer": AUSTRALIAN_WMI[wmi],
        "year": year,
        "vds": vds[:5],
        "check_digit": check,
        "plant_code": plant,
        "sequence": seq,
    }



# ═══════════════════════════════════════════════════════════════════════════════
# PERSON GENERATOR
# ═══════════════════════════════════════════════════════════════════════════════

FIRST_NAMES_MALE = [
    "Liam", "Noah", "Oliver", "Jack", "William", "James", "Thomas", "Lucas",
    "Henry", "Mason", "Ethan", "Logan", "Benjamin", "Samuel", "Alexander",
    "Dylan", "Jayden", "Ryan", "Nathan", "Lachlan", "Caleb", "Joshua",
    "Connor", "Hunter", "Finn", "Archie", "Leo", "Charlie", "Harrison",
]

FIRST_NAMES_FEMALE = [
    "Olivia", "Charlotte", "Amelia", "Isla", "Mia", "Ava", "Grace", "Sophia",
    "Chloe", "Emily", "Sophie", "Zoe", "Isabella", "Ella", "Harper",
    "Lily", "Ruby", "Scarlett", "Madison", "Aria", "Evelyn", "Hannah",
    "Layla", "Natalie", "Sienna", "Violet", "Zara", "Stella", "Aurora",
]

LAST_NAMES = [
    "Smith", "Jones", "Williams", "Brown", "Wilson", "Taylor", "Johnson",
    "White", "Martin", "Anderson", "Thompson", "Harris", "Robinson", "Walker",
    "Young", "Allen", "King", "Scott", "Green", "Baker", "Adams", "Nelson",
    "Hill", "Mitchell", "Campbell", "Roberts", "Evans", "Turner", "Phillips",
    "Parker", "Collins", "Edwards", "Stewart", "Morris", "Murphy", "Cook",
    "Rogers", "Morgan", "Cooper", "Peterson", "Bailey", "Reed", "Kelly",
    "Howard", "Nguyen", "Patel", "Singh", "Zhang", "Lee", "Chen",
]

EMAIL_DOMAINS = [
    "gmail.com", "outlook.com", "hotmail.com", "yahoo.com.au",
    "icloud.com", "bigpond.com", "optusnet.com.au", "live.com.au",
]


def _make_email(first: str, last: str) -> str:
    domain = random.choice(EMAIL_DOMAINS)
    style = random.randint(0, 3)
    sep = random.choice([".", "_", ""])
    num = str(random.randint(1, 999)) if random.random() < 0.4 else ""
    if style == 0:
        local = f"{first.lower()}{sep}{last.lower()}{num}"
    elif style == 1:
        local = f"{first[0].lower()}{sep}{last.lower()}{num}"
    elif style == 2:
        local = f"{first.lower()}{num}"
    else:
        local = f"{last.lower()}{sep}{first[0].lower()}{num}"
    return f"{local}@{domain}"


def generate_person(gender: str = None) -> dict:
    if gender is None:
        gender = random.choice(["male", "female"])
    if gender == "male":
        first = random.choice(FIRST_NAMES_MALE)
    elif gender == "female":
        first = random.choice(FIRST_NAMES_FEMALE)
    else:
        raise ValueError("gender must be 'male', 'female', or None")

    last = random.choice(LAST_NAMES)
    email = _make_email(first, last)
    return {"first_name": first, "last_name": last, "email": email, "gender": gender}



# ═══════════════════════════════════════════════════════════════════════════════
# PPSR SEARCH
# ═══════════════════════════════════════════════════════════════════════════════

ENTRY_URL = "https://transact.ppsr.gov.au/ppsr/QuickVINSearch?si=3"


@dataclass
class CardDetails:
    number: str
    holder: str
    expiry_month: str
    expiry_year: str
    csc: str


@dataclass
class SearchResult:
    vin: str
    success: bool
    raw_text: str
    interests: list
    stolen: Optional[bool]
    written_off: Optional[bool]
    error: Optional[str]
    screenshot: Optional[str] = None


def _accept_terms(page: Page) -> None:
    # If already on the form page, continue button is not needed
    try:
        if page.is_visible("#ctl00_ctl00_m_cpContent_txtVinNumber"):
            return
    except Exception:
        pass
    try:
        btn = page.wait_for_selector("#ctl00_ctl00_m_cpContent_btnContinue", state="visible", timeout=8000)
        if btn:
            btn.click()
            page.wait_for_selector("#ctl00_ctl00_m_cpContent_txtVinNumber", state="visible", timeout=12000)
    except Exception:
        pass


import platform as _platform

_SELECT_ALL_MOD = "Meta" if _platform.system() == "Darwin" else "Control"


def _type_field(page: Page, selector: str, value: str) -> None:
    """Click, select-all, then type — fires real JS input/change events."""
    page.wait_for_selector(selector, state="visible", timeout=10000)
    page.click(selector)
    page.keyboard.press(f"{_SELECT_ALL_MOD}+A")
    page.keyboard.type(value, delay=20)


def _fill_search_form(page: Page, vin: str, email: str, card: CardDetails) -> None:
    vin_sel = "#ctl00_ctl00_m_cpContent_txtVinNumber"
    email_sel = "#ctl00_ctl00_m_cpContent_txtEmail1"
    page.wait_for_selector(vin_sel, state="visible", timeout=10000)
    page.fill(vin_sel, vin.strip().upper())
    page.wait_for_selector(email_sel, state="visible", timeout=5000)
    page.fill(email_sel, email.strip())

    holder = (card.holder or "").strip()
    if not holder:
        holder = "Valued Customer"

    _type_field(page, "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtCreditCardNumber", card.number)
    _type_field(page, "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtCardHolder", holder)
    _type_field(page, "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtExpiryMonth", card.expiry_month)
    _type_field(page, "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtExpiryYear", card.expiry_year)

    amex_visible = page.is_visible(
        "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtCscAmex"
    )
    csc_id = (
        "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtCscAmex"
        if amex_visible
        else "#ctl00_ctl00_m_cpContent_ucCreditCardDetails_txtCsc"
    )
    _type_field(page, csc_id, card.csc)
    page.check(
        "#ctl00_ctl00_m_cpContent_ucDeclarationCheckboxAndContent_cbDeclaration"
    )


def _parse_results(page: Page, vin: str) -> SearchResult:
    body = page.inner_text("body")
    lower = body.lower()

    # Specific payment-declined message should take priority over the generic
    # "error"+"payment" check below, otherwise a page that says both "error" and
    # "payment declined" gets misclassified as a generic payment error.
    if "declined" in lower:
        return SearchResult(
            vin=vin, success=False, raw_text=body,
            interests=[], stolen=None, written_off=None,
            error="Payment declined",
        )

    if "invalid" in lower or "not found" in lower:
        return SearchResult(
            vin=vin, success=False, raw_text=body,
            interests=[], stolen=None, written_off=None,
            error="VIN not found or invalid",
        )

    # Check for a payment error on the results page. False positives from the
    # form page are prevented by the navigation-verification in search_vin —
    # _parse_results is only reached after a confirmed page transition.
    if "error" in lower and "payment" in lower:
        return SearchResult(
            vin=vin, success=False, raw_text=body,
            interests=[], stolen=None, written_off=None,
            error="Payment error",
        )

    interests = re.findall(r"Registration number[:\s]+([A-Z0-9]+)", body, re.IGNORECASE)

    stolen = None
    if "stolen" in body.lower():
        stolen = "not recorded as stolen" not in body.lower()

    written_off = None
    if "written" in body.lower():
        written_off = "not recorded as written" not in body.lower()

    return SearchResult(
        vin=vin, success=True, raw_text=body,
        interests=interests, stolen=stolen, written_off=written_off, error=None,
    )


def search_vin(vin: str, email: str, card: CardDetails, headless: bool = True) -> SearchResult:
    """Run a single PPSR VIN search. Charges $2.00 AUD to the supplied card."""
    result = SearchResult(
        vin=vin, success=False, raw_text="",
        interests=[], stolen=None, written_off=None,
        error="Unknown error",
    )
    browser = None
    page = None

    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(headless=headless)
            context = browser.new_context(
                user_agent=(
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/124.0.0.0 Safari/537.36"
                )
            )
            page = context.new_page()

            page.goto(ENTRY_URL, wait_until="domcontentloaded", timeout=15000)

            # Fast maintenance & outage detection (<1s)
            title = (page.title() or "").lower()
            content = (page.content() or "").lower()
            if "maintenance" in content or "routine maintenance" in content or "currently undergoing" in content or "ppsr notification" in title:
                result = SearchResult(
                    vin=vin, success=False, raw_text=content[:500],
                    interests=[], stolen=None, written_off=None,
                    error="PPSR Portal Unavailable: Scheduled Routine Maintenance (Wednesdays 9:00pm–11:59pm AEST)",
                )
                return result

            _accept_terms(page)
            _fill_search_form(page, vin, email, card)

            # Click "Pay Now" and verify we actually navigate to a results page.
            # Previously this was wrapped in `except: pass`, which silently
            # swallowed failures and then parsed the *form* page as a result,
            # producing a false "Payment error" because the form page itself
            # contains the words "payment" and "error".
            pay_btn_sel = "#ctl00_ctl00_m_cpContent_btnPayNow"
            url_before = page.url
            nav_ok = False
            try:
                page.wait_for_selector(pay_btn_sel, state="visible", timeout=10000)
                with page.expect_navigation(wait_until="domcontentloaded", timeout=20000):
                    page.click(pay_btn_sel, timeout=8000)
                nav_ok = True
            except Exception:
                pass

            url_after = page.url
            if not nav_ok and url_after == url_before:
                # Still on the form page — don't parse it as a result page.
                try:
                    btn_disabled = page.is_disabled(pay_btn_sel, timeout=2000)
                except Exception:
                    btn_disabled = False
                raw = ""
                try:
                    raw = page.inner_text("body")[:500]
                except Exception:
                    pass
                result = SearchResult(
                    vin=vin, success=False, raw_text=raw,
                    interests=[], stolen=None, written_off=None,
                    error=(
                        "Pay Now button disabled — form incomplete (check card details / declaration)"
                        if btn_disabled
                        else "Form submission failed — Pay Now click did not navigate"
                    ),
                )
                # finally block will capture the error screenshot
                return result

            result = _parse_results(page, vin)

            # Capture result page screenshot
            try:
                shot_path = SCREENSHOTS_DIR / f"ppsr_{vin}.png"
                page.screenshot(path=str(shot_path), full_page=True)
                result.screenshot = f"ppsr/ppsr_{vin}.png"
            except Exception:
                pass

        except PWTimeout as e:
            error_msg = str(e)
            if page:
                try:
                    c = (page.content() or "").lower()
                    if "maintenance" in c or "routine maintenance" in c or "currently undergoing" in c or "notification" in c:
                        result = SearchResult(
                            vin=vin, success=False, raw_text=c[:500],
                            interests=[], stolen=None, written_off=None,
                            error="PPSR Portal Unavailable: Scheduled Routine Maintenance (Wednesdays 9:00pm–11:59pm AEST)",
                        )
                        return result
                except Exception:
                    pass
            if "btnPayNow" in error_msg or "not enabled" in error_msg:
                error_str = "Pay Now button not clickable — form may be incomplete or button disabled"
            elif "btnContinue" in error_msg:
                error_str = "PPSR Portal Unavailable: Scheduled Routine Maintenance (Wednesdays 9:00pm–11:59pm AEST)"
            else:
                error_str = f"Timeout: {e}"
                
            result = SearchResult(
                vin=vin, success=False, raw_text="",
                interests=[], stolen=None, written_off=None,
                error=error_str,
            )
        except Exception as e:
            result = SearchResult(
                vin=vin, success=False, raw_text="",
                interests=[], stolen=None, written_off=None,
                error=str(e),
            )
        finally:
            try:
                if page and not getattr(result, 'screenshot', None):
                    shot_path = SCREENSHOTS_DIR / f"ppsr_{vin}_error.png"
                    page.screenshot(path=str(shot_path), full_page=True)
                    result.screenshot = f"ppsr/ppsr_{vin}_error.png"
            except Exception:
                pass
            # Keep browser open in visible mode for debugging
            if not headless and browser:
                print("  [info] Browser window will stay open for 30 seconds for inspection...")
                import time
                time.sleep(30)
            if browser:
                try:
                    browser.close()
                except Exception:
                    pass

    return result



def run_batch_mode(count: int = 5, headless: bool = True):
    """Non-interactive batch for dashboard: uses up to N cards from the list.
    Each search gets a fresh generated VIN + persona + one card.
    Progress and results are printed to stdout (captured by dashboard WS logs).
    """
    cards = load_cards(CARDS_FILE)
    if not cards:
        print("  [error] No cards available in", CARDS_FILE)
        return

    num = min(count, len(cards))
    print(f"\n[ Batch PPSR — {num} searches using cards from list ]\n")
    print(f"  {len(cards)} card(s) available. Running for {num}.")

    searches = []
    for i in range(num):
        built = _build_search(cards)
        if built:
            searches.append(built)

    results = []
    used_cards = []
    for i, (vin, email, card) in enumerate(searches, 1):
        print(f"\n[{i}/{len(searches)}] Searching {vin} ...", end=" ", flush=True)
        r = search_vin(vin, email, card, headless=headless)
        results.append(r)
        used_cards.append(card)
        status = "LIVE" if r.success else "DEAD"
        interests = len(r.interests)
        flags = ""
        if r.stolen is not None:
            flags += f"stolen={r.stolen} "
        if r.written_off is not None:
            flags += f"written-off={r.written_off}"
        print(f"{status}|{card.number}|{card.expiry_month}/{card.expiry_year}|{card.csc} interests={interests} {flags}".strip())

    if results:
        _save_results(results, used_cards)

    # Write remaining cards back to the queue file so consumed cards are not
    # retried on the next batch run. Previously cards were only popped from the
    # in-memory list, so an interrupted batch would reuse the same cards.
    remaining_lines = [
        f"{c.number}|{c.expiry_month}|{c.expiry_year}|{c.csc}" for c in cards
    ]
    try:
        Path(CARDS_FILE).write_text(
            ("\n".join(remaining_lines) + "\n") if remaining_lines else ""
        )
        print(f"  {len(remaining_lines)} card(s) remaining in queue.")
    except Exception as e:
        print(f"  [warn] Could not update card queue: {e}")

    print("\nBatch complete. Results available in dashboard.")


# ═══════════════════════════════════════════════════════════════════════════════
# CLI MENU
# ═══════════════════════════════════════════════════════════════════════════════


def _clear():
    os.system("cls" if os.name == "nt" else "clear")


def _header():
    print("=" * 56)
    print("   PPSR Quick VIN Search  |  AUS VIN + Person Generator")
    print("=" * 56)


def _pause():
    input("\nPress Enter to continue...")


def load_cards(path: str = CARDS_FILE) -> list:
    cards = []
    try:
        for line in Path(path).read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split("|")
            if len(parts) != 4:
                print(f"  [warn] skipping malformed line: {line!r}")
                continue
            number, month, year, csc = (p.strip() for p in parts)
            cards.append(CardDetails(
                number=number, holder="",
                # Normalize to 2-digit month/year (PPSR form fields are maxlength=2).
                expiry_month=month.zfill(2),
                expiry_year=year[-2:].zfill(2),
                csc=csc,
            ))
    except FileNotFoundError:
        print(f"  [error] {path} not found.")
    return cards


def _build_search(cards: list):
    if not cards:
        print("  [error] No cards available.")
        return None

    vin_data = generate_vin()
    person = generate_person()
    card = cards.pop(0)
    card.holder = f"{person['first_name']} {person['last_name']}"

    vin = vin_data["vin"]
    email = person["email"]

    print(f"\n  VIN    : {vin}  ({vin_data['manufacturer']}, {vin_data['year']})")
    print(f"  Person : {card.holder} <{email}>")
    print(f"  Card   : {'*' * (len(card.number) - 4)}{card.number[-4:]}  "
          f"{card.expiry_month}/{card.expiry_year}")

    return vin, email, card



def _save_results(results: list, cards: list = None, path: str = OUTPUT_FILE):
    cards = cards or []
    out_path = Path(path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    new_entries = []
    for i, r in enumerate(results):
        c = cards[i] if i < len(cards) else None
        num = c.number if c else None
        exp = f"{c.expiry_month}/{c.expiry_year}" if c else None
        cvv = c.csc if c else None
        new_entries.append({
            "vin": r.vin,
            "success": r.success,
            "card_number": num,
            "expiry": exp,
            "cvv": cvv,
            "interests": r.interests,
            "stolen": r.stolen,
            "written_off": r.written_off,
            "error": r.error,
            "screenshot": r.screenshot,
            "timestamp": int(time.time() * 1000)
        })

    existing = []
    if out_path.exists():
        try:
            loaded = json.loads(out_path.read_text())
            if isinstance(loaded, list):
                existing = loaded
        except Exception:
            existing = []

    combined = existing + new_entries
    # Keep most recent 1000 searches
    if len(combined) > 1000:
        combined = combined[-1000:]

    tmp_path = out_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(combined, indent=2))
    tmp_path.replace(out_path)
    print(f"\n  Saved {len(results)} result(s) → {path}")


def run_single_card(
    card_str: str,
    holder: Optional[str] = None,
    vin: Optional[str] = None,
    email: Optional[str] = None,
    headless: bool = True,
    output_json: bool = False
):
    parts = [p.strip() for p in card_str.split("|")]
    if len(parts) < 4:
        err_res = {
            "vin": vin or "UNKNOWN",
            "success": False,
            "card_number": card_str,
            "expiry": None,
            "cvv": None,
            "interests": [],
            "stolen": None,
            "written_off": None,
            "error": f"Malformed card line: {card_str}",
            "screenshot": None,
            "timestamp": int(time.time() * 1000)
        }
        if output_json:
            print(f"__RESULT_JSON__:{json.dumps(err_res)}", flush=True)
        return

    num = parts[0]
    mm = parts[1]
    yy = parts[2]
    csc = parts[3]

    if "/" in mm and not yy:
        mm_parts = mm.split("/")
        mm = mm_parts[0]
        yy = mm_parts[1]

    person = generate_person()
    card_holder = (holder or "").strip()
    if not card_holder:
        card_holder = f"{person['first_name']} {person['last_name']}"

    search_email = (email or "").strip()
    if not search_email:
        search_email = person["email"]

    search_vin_val = (vin or "").strip()
    if not search_vin_val:
        vin_data = generate_vin()
        search_vin_val = vin_data["vin"]

    card = CardDetails(
        number=num,
        holder=card_holder,
        expiry_month=mm.zfill(2),
        # PPSR form's txtExpiryYear has maxlength=2. Always send the last 2
        # digits — a 4-digit year like "2029" would be truncated to "20" by
        # the field, making the card appear expired (year 20 not 29).
        expiry_year=yy[-2:].zfill(2),
        csc=csc
    )

    try:
        r = search_vin(search_vin_val, search_email, card, headless=headless)
        _save_results([r], [card])
    except Exception as e:
        r = SearchResult(
            vin=search_vin_val,
            success=False,
            raw_text="",
            interests=[],
            stolen=None,
            written_off=None,
            error=f"PPSR search crashed: {e}",
        )
        _save_results([r], [card])

    res_dict = {
        "vin": r.vin,
        "success": r.success,
        "card_number": card.number,
        "expiry": f"{card.expiry_month}/{card.expiry_year}",
        "cvv": card.csc,
        "interests": r.interests,
        "stolen": r.stolen,
        "written_off": r.written_off,
        "error": r.error,
        "screenshot": r.screenshot,
        "timestamp": int(time.time() * 1000)
    }
    if output_json:
        print(f"__RESULT_JSON__:{json.dumps(res_dict)}", flush=True)


def _menu_single_search(headless: bool):
    _clear(); _header()
    print("\n[ Single Search ]\n")
    cards = load_cards()
    if not cards:
        _pause(); return

    built = _build_search(cards)
    if not built:
        _pause(); return
    vin, email, card = built

    print("\n  Submitting...", flush=True)
    r = search_vin(vin, email, card, headless=headless)
    status = "LIVE" if r.success else "DEAD"
    print(f"\n  {status}|{card.number}|{card.expiry_month}/{card.expiry_year}|{card.csc}")
    _pause()


def _menu_batch_search(headless: bool):
    _clear(); _header()
    print("\n[ Batch Search ]\n")
    cards = load_cards()
    if not cards:
        _pause(); return

    print(f"  {len(cards)} card(s) loaded.")
    try:
        count = int(input(f"  How many searches? (1–{len(cards)}): ").strip())
    except ValueError:
        print("  Invalid number."); _pause(); return

    if count < 1 or count > len(cards):
        print(f"  Must be between 1 and {len(cards)}."); _pause(); return

    print(f"\n  Cost: ${count * 2}.00 AUD")
    if input("  Confirm? (y/n): ").strip().lower() != "y":
        print("  Cancelled."); _pause(); return

    searches = []
    for i in range(count):
        print(f"\n[{i+1}/{count}]")
        built = _build_search(cards)
        if built:
            searches.append(built)

    results = []
    used_cards = []
    for i, (vin, email, card) in enumerate(searches, 1):
        print(f"\nSearching [{i}/{len(searches)}] {vin} ...", end=" ", flush=True)
        r = search_vin(vin, email, card, headless=headless)
        results.append(r)
        used_cards.append(card)
        status = "LIVE" if r.success else "DEAD"
        print(f"{status}|{card.number}|{card.expiry_month}/{card.expiry_year}|{card.csc}")

    if results:
        _save_results(results, used_cards)
    _pause()


def _menu_preview():
    _clear(); _header()
    print("\n[ Preview Generated Data  —  no search, no charge ]\n")
    cards = load_cards()

    vin_data = generate_vin()
    person = generate_person()

    print(f"  VIN        : {vin_data['vin']}")
    print(f"  Manufacturer: {vin_data['manufacturer']}")
    print(f"  Year       : {vin_data['year']}")
    print(f"  First name : {person['first_name']}")
    print(f"  Last name  : {person['last_name']}")
    print(f"  Email      : {person['email']}")
    print(f"  Gender     : {person['gender']}")

    if cards:
        c = cards[0]
        print(f"\n  Next card  : {'*' * (len(c.number) - 4)}{c.number[-4:]}  "
              f"{c.expiry_month}/{c.expiry_year}")
        print(f"  Cards left : {len(cards)}")
    else:
        print("\n  No cards loaded.")
    _pause()


def _menu_view_results():
    _clear(); _header()
    print(f"\n[ Results  —  {OUTPUT_FILE} ]\n")
    try:
        data = json.loads(Path(OUTPUT_FILE).read_text())
        if not data:
            print("  File is empty.")
        for i, r in enumerate(data, 1):
            status = "LIVE" if r["success"] else "DEAD"
            print(f"  [{i:>3}] {status}|{r.get('card_number', '?')}|{r.get('expiry', '?')}|{r.get('cvv', '?')}")
    except FileNotFoundError:
        print(f"  {OUTPUT_FILE} not found. Run a batch search first.")
    except json.JSONDecodeError:
        print("  Could not parse results file.")
    _pause()


def _menu_toggle_headless(headless: bool) -> bool:
    headless = not headless
    mode = "headless (background)" if headless else "visible (browser window shown)"
    print(f"\n  Browser mode set to: {mode}")
    _pause()
    return headless


def _menu_cards_status():
    _clear(); _header()
    print(f"\n[ Cards  —  {CARDS_FILE} ]\n")
    cards = load_cards()
    if not cards:
        print("  No cards loaded.")
    else:
        for i, c in enumerate(cards, 1):
            masked = "*" * (len(c.number) - 4) + c.number[-4:]
            print(f"  [{i}] {masked}  exp {c.expiry_month}/{c.expiry_year}")
    _pause()


def main():
    headless = True

    while True:
        _clear()
        _header()
        mode_label = "headless" if headless else "visible"
        cards = load_cards()
        print(f"\n  Browser: {mode_label}")
        print(f"  Cards  : {len(cards)} loaded from {CARDS_FILE}\n")
        print("  [1]  Single search")
        print("  [2]  Batch search")
        print("  [3]  Preview generated data (free)")
        print("  [4]  View saved results")
        print("  [5]  Card status")
        print(f"  [6]  Toggle browser ({mode_label} → {'visible' if headless else 'headless'})")
        print("  [0]  Exit\n")

        choice = input("  Choose: ").strip()

        if choice == "1":
            _menu_single_search(headless)
        elif choice == "2":
            _menu_batch_search(headless)
        elif choice == "3":
            _menu_preview()
        elif choice == "4":
            _menu_view_results()
        elif choice == "5":
            _menu_cards_status()
        elif choice == "6":
            headless = _menu_toggle_headless(headless)
        elif choice == "0":
            print("\n  Bye.\n")
            sys.exit(0)
        else:
            print("  Invalid choice.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="PPSR VIN search tool (interactive, single card, or batch for dashboard)")
    parser.add_argument("--batch", action="store_true", help="Run non-interactive batch using cards from ppsr/input_cards.txt")
    parser.add_argument("--count", type=int, default=1, help="Number of batch searches (consumes that many cards)")
    parser.add_argument("--card", type=str, default=None, help="Direct card details: cc|mm|yy|cvv")
    parser.add_argument("--card-holder", type=str, default=None, help="Optional cardholder name")
    parser.add_argument("--vin", type=str, default=None, help="VIN to search (or WMI code if --generate-vin)")
    parser.add_argument("--email", type=str, default=None, help="Notification email")
    parser.add_argument("--output-json", action="store_true", help="Print __RESULT_JSON__ line to stdout")
    parser.add_argument("--headless", action="store_true", default=True, help="Run browser headless (default)")
    parser.add_argument("--visible", action="store_true", help="Run with visible browser window (overrides --headless)")
    parser.add_argument("--generate-vin", action="store_true", help="Print a generated VIN as JSON and exit")
    parser.add_argument("--generate-person", action="store_true", help="Print a generated persona as JSON and exit")
    parser.add_argument("--wmi", type=str, default=None, help="WMI code for VIN generation")
    parser.add_argument("--year", type=int, default=None, help="Year for VIN generation")
    parser.add_argument("--gender", type=str, default=None, help="Gender for persona generation (male/female)")
    args = parser.parse_args()

    headless = not args.visible

    if args.generate_vin:
        print(json.dumps(generate_vin(wmi=args.wmi, year=args.year)))
    elif args.generate_person:
        print(json.dumps(generate_person(gender=args.gender)))
    elif args.card:
        run_single_card(
            card_str=args.card,
            holder=args.card_holder,
            vin=args.vin,
            email=args.email,
            headless=headless,
            output_json=args.output_json
        )
    elif args.batch:
        run_batch_mode(count=args.count, headless=headless)
    else:
        main()
