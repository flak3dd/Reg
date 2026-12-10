import subprocess
import os
import json
import psutil
from pathlib import Path

# Paths
_PPSR_DIR = Path(__file__).resolve().parent
_ROOT_DIR = _PPSR_DIR.parent
DATA_DIR = _ROOT_DIR / "data"
SCANNER_RESULTS_DIR = _ROOT_DIR / "results" / "wa_scanner"
CHECKOUT_RESULTS_DIR = _ROOT_DIR / "results" / "wa_checkout"
WA_HITS_FILE = SCANNER_RESULTS_DIR / "wa_hits.txt"
REGO_RESULTS_CSV = _ROOT_DIR / "results" / "ppsr" / "results.csv"
PENDING_PAYMENT_FILE = DATA_DIR / "wa_pending_payment.json"
SELECTED_CARD_FILE = DATA_DIR / "wa_selected_card.json"
CHECKOUT_LOG_FILE = CHECKOUT_RESULTS_DIR / "wa_checkout_log.txt"
CHECKOUT_RESULTS_FILE = CHECKOUT_RESULTS_DIR / "wa_checkout_results.json"
TERM_CONFIG_FILE = DATA_DIR / "wa_checkout_term.json"

# Ensure dirs exist
DATA_DIR.mkdir(parents=True, exist_ok=True)
CHECKOUT_RESULTS_DIR.mkdir(parents=True, exist_ok=True)
SCANNER_RESULTS_DIR.mkdir(parents=True, exist_ok=True)

# State
class CheckoutState:
    def __init__(self):
        self.process = None

state = CheckoutState()

def is_running():
    if state.process is None:
        return False
    if state.process.poll() is not None:
        state.process = None
        return False
    return True

def start_checkout(term=12, fast=None):
    """Start checkout.ts. Prefer local node_modules/.bin/tsx over slow `npx`."""
    if is_running():
        return False

    try:
        term = int(term)
        if term not in (1, 3, 6, 12):
            term = 12
    except (ValueError, TypeError):
        term = 12

    # Save term config
    try:
        TERM_CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(TERM_CONFIG_FILE, "w") as f:
            json.dump({"term": term}, f)
    except OSError as e:
        print(f"[checkout] Failed to write term config: {e}", flush=True)
        return False

    if not (_ROOT_DIR / 'src' / 'checkout.ts').exists():
        print("[checkout] src/checkout.ts not found", flush=True)
        return False

    # Resolve fast mode (Numbers Check sets CHECK_FAST / CHECKOUT_FAST)
    if fast is None:
        env_fast = os.environ.get("CHECKOUT_FAST") or os.environ.get("CHECK_FAST") or ""
        fast = env_fast.lower() in ("1", "true", "yes", "on")
    try:
        with open(DATA_DIR / "wa_check_fast.json", "w") as f:
            json.dump({"fast": bool(fast)}, f)
    except OSError:
        pass

    # Prefer project-local tsx (avoids npx cold-start ~1–3s)
    tsx_bin = _ROOT_DIR / "node_modules" / ".bin" / "tsx"
    if tsx_bin.exists():
        cmd = [str(tsx_bin), "src/checkout.ts"]
    else:
        cmd = ["npx", "--no-install", "tsx", "src/checkout.ts"]

    env = os.environ.copy()
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + env.get("PATH", "")
    if fast:
        env["CHECKOUT_FAST"] = "1"
        env["CHECK_FAST"] = "1"

    try:
        state.process = subprocess.Popen(
            cmd,
            cwd=str(_ROOT_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        return True
    except Exception as e:
        print(f"[checkout] Failed to spawn checkout: {e}", flush=True)
        state.process = None
        return False

def stop_checkout():
    if not is_running():
        return False
    
    # Kill the process and its children
    try:
        parent = psutil.Process(state.process.pid)
        for child in parent.children(recursive=True):
            child.kill()
        parent.kill()
    except psutil.NoSuchProcess:
        pass
    
    state.process = None
    return True

def set_plates(plates_text):
    if not isinstance(plates_text, str):
        plates_text = "\n".join(str(p) for p in plates_text) if hasattr(plates_text, '__iter__') else str(plates_text)
    try:
        WA_HITS_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(WA_HITS_FILE, "w") as f:
            f.write(plates_text)
    except OSError as e:
        print(f"[checkout] Failed to write plates: {e}", flush=True)

def get_plates():
    if WA_HITS_FILE.exists():
        return WA_HITS_FILE.read_text()
    return ""

def load_from_history(max_count=None):
    """Load 'Found' plates from the rego history CSV into the WA hits queue (for checkout).
    Only loads plates with status 'Found' (unpaid regos). Excludes plates already
    processed in checkout results (SUCCESS or NO_PAYMENT_REQUIRED).
    Returns (loaded_count, total_in_queue).
    """
    current = []
    if WA_HITS_FILE.exists():
        try:
            current = [line.strip() for line in WA_HITS_FILE.read_text().splitlines() if line.strip()]
        except OSError:
            current = []
    seen = set(current)

    # Build set of plates already processed in checkout to avoid re-queuing
    processed_plates = set()
    if CHECKOUT_RESULTS_FILE.exists():
        try:
            results = json.loads(CHECKOUT_RESULTS_FILE.read_text())
            for r in results:
                plate = r.get("plate", "")
                status = r.get("status", "")
                if plate and status in ("SUCCESS", "NO_PAYMENT_REQUIRED"):
                    processed_plates.add(plate)
        except Exception:
            pass

    new_ones = []
    if REGO_RESULTS_CSV.exists():
        try:
            with open(REGO_RESULTS_CSV, "r") as f:
                for line in f:
                    parts = line.strip().split(",")
                    if len(parts) >= 3:
                        status = parts[2].strip().lower()
                        if status == "found":
                            plate = parts[1].strip()
                            if plate and plate not in seen and plate not in processed_plates:
                                new_ones.append(plate)
                                seen.add(plate)
        except OSError:
            pass
    try:
        max_count = int(max_count) if max_count is not None else None
    except (ValueError, TypeError):
        max_count = None
    to_add = new_ones
    if max_count and max_count > 0:
        to_add = new_ones[-max_count:]
    updated = current + to_add
    try:
        WA_HITS_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(WA_HITS_FILE, "w") as f:
            f.write("\n".join(updated) + ("\n" if updated else ""))
    except OSError as e:
        print(f"[checkout] Failed to write plate queue: {e}", flush=True)
        return 0, len(current)
    return len(to_add), len(updated)

def provide_card(card_data):
    # Expects dict with: card_number, mm, yy, cvv
    with open(SELECTED_CARD_FILE, "w") as f:
        json.dump(card_data, f)
    # Remove pending payment file to unblock
    if PENDING_PAYMENT_FILE.exists():
        try:
            PENDING_PAYMENT_FILE.unlink()
        except:
            pass

def get_status():
    # Read pending payment
    pending_payment = None
    if PENDING_PAYMENT_FILE.exists():
        try:
            with open(PENDING_PAYMENT_FILE, "r") as f:
                pending_payment = json.load(f)
        except Exception:
            pass

    # Read logs
    logs = []
    if CHECKOUT_LOG_FILE.exists():
        try:
            with open(CHECKOUT_LOG_FILE, "r") as f:
                logs = f.readlines()[-30:]  # last 30 lines
        except (OSError, UnicodeDecodeError):
            pass

    # Read results
    results = []
    if CHECKOUT_RESULTS_FILE.exists():
        try:
            with open(CHECKOUT_RESULTS_FILE, "r") as f:
                results = json.load(f)
                if isinstance(results, list):
                    results = results[-20:]  # last 20 results
                else:
                    results = []
        except (OSError, json.JSONDecodeError):
            pass

    # Remaining plates
    remaining = 0
    if WA_HITS_FILE.exists():
        try:
            with open(WA_HITS_FILE, "r") as f:
                remaining = len([line for line in f.readlines() if line.strip()])
        except OSError:
            pass

    return {
        "is_running": is_running(),
        "pending_payment": pending_payment,
        "logs": [log.strip() for log in logs],
        "results": results,
        "remaining_plates": remaining,
    }


def _digits_only(s: str) -> str:
    return "".join(ch for ch in str(s or "") if ch.isdigit())


def parse_card_cells(cells):
    """
    Parse Numbers selection cells into a card dict.
    Accepts common layouts:
      - pan | mm/yy | cvv
      - pan | mm | yy | cvv
      - name | pan | mm/yy | cvv
      - name | pan | mm | yy | cvv
      - single cell: pan|mm|yy|cvv or pan|mm/yy|cvv
    Returns {card_number, mm, yy, cvv, cardholder_name?} or raises ValueError.
    """
    if cells is None:
        raise ValueError("No cells provided")
    vals = [str(v).strip() if v is not None else "" for v in cells]
    # Flatten a single pipe/comma/tab/space-separated cell
    if len(vals) == 1 and vals[0]:
        raw = vals[0]
        if "|" in raw:
            vals = [p.strip() for p in raw.split("|")]
        elif "\t" in raw:
            vals = [p.strip() for p in raw.split("\t")]
        elif "," in raw and _digits_only(raw)[:1] in "3456":
            # only split commas if it looks like structured card data, not a single number
            parts = [p.strip() for p in raw.split(",")]
            if len(parts) >= 3:
                vals = parts

    vals = [v for v in vals if v != ""]
    if not vals:
        raise ValueError("Empty selection")

    name = ""
    pan = ""
    mm = ""
    yy = ""
    cvv = ""

    def split_expiry(s: str):
        s = s.strip().replace("-", "/").replace(" ", "")
        if "/" in s:
            a, b = s.split("/", 1)
            return a, b
        digits = _digits_only(s)
        if len(digits) == 4:  # mmyy
            return digits[:2], digits[2:]
        if len(digits) == 3:  # myy
            return digits[:1], digits[1:]
        return s, ""

    # name present if first token is not a pan-like number
    i = 0
    first_digits = _digits_only(vals[0])
    if first_digits and len(first_digits) >= 13:
        pan = first_digits
        i = 1
    elif len(vals) >= 4 and len(_digits_only(vals[1])) >= 13:
        name = vals[0]
        pan = _digits_only(vals[1])
        i = 2
    else:
        # try find pan among tokens
        for idx, v in enumerate(vals):
            d = _digits_only(v)
            if len(d) >= 13:
                pan = d
                if idx > 0:
                    name = vals[0]
                i = idx + 1
                break
        if not pan:
            raise ValueError(f"Could not find card number in selection: {vals!r}")

    rest = vals[i:]
    if len(rest) >= 3:
        # mm, yy, cvv
        mm, yy = rest[0], rest[1]
        cvv = _digits_only(rest[2])
        mm = _digits_only(mm) or mm
        yy = _digits_only(yy) or yy
    elif len(rest) == 2:
        # expiry, cvv
        mm, yy = split_expiry(rest[0])
        cvv = _digits_only(rest[1])
        mm = _digits_only(mm)
        yy = _digits_only(yy)
    elif len(rest) == 1:
        raise ValueError("Need expiry and CVV (got only one remaining cell)")
    else:
        raise ValueError("Need at least pan, expiry, cvv")

    mm = mm.zfill(2) if mm.isdigit() and len(mm) <= 2 else mm
    if len(yy) == 4 and yy.isdigit():
        yy = yy[-2:]
    elif len(yy) > 2 and yy.isdigit():
        yy = yy[-2:]

    if len(pan) < 13 or len(pan) > 19:
        raise ValueError(f"Invalid PAN length ({len(pan)})")
    if not mm or not yy:
        raise ValueError(f"Invalid expiry mm/yy: {mm}/{yy}")
    if not cvv or len(cvv) < 3:
        raise ValueError(f"Invalid CVV: {cvv!r}")

    card = {
        "card_number": pan,
        "mm": mm,
        "yy": yy,
        "cvv": cvv,
    }
    if name:
        card["cardholder_name"] = name
        card["name"] = name
    return card


def parse_card_cells_batch(cells):
    """
    Parse one or more cards from a Numbers multi-cell selection.

    Supported shapes (left→right, top→bottom):
      - N rows × 3: pan | expiry | cvv
      - N rows × 4: pan | mm | yy | cvv
      - N rows × 5: name | pan | mm | yy | cvv  OR name | pan | expiry | cvv
      - Multiple PANs in a flat list: each pan starts a new card; following tokens fill expiry/cvv
      - One cell with newlines: each line is pan|mm|yy|cvv or pan|mm/yy|cvv

    Returns list of card dicts (len >= 1). Raises ValueError if none parse.
    """
    if cells is None:
        raise ValueError("No cells provided")
    raw_vals = [str(v).strip() if v is not None else "" for v in cells]

    # Expand multi-line / multi-record single cells
    vals = []
    for v in raw_vals:
        if not v:
            continue
        if "\n" in v:
            for line in v.splitlines():
                line = line.strip()
                if not line:
                    continue
                if "|" in line:
                    vals.extend([p.strip() for p in line.split("|") if p.strip()])
                else:
                    vals.append(line)
        elif "|" in v and len(_digits_only(v)) >= 13 and v.count("|") >= 2:
            vals.extend([p.strip() for p in v.split("|") if p.strip()])
        else:
            vals.append(v)

    if not vals:
        raise ValueError("Empty selection")

    cards = []

    # Strategy 1: chunk by fixed width when unambiguous
    def try_chunks(width):
        out = []
        if len(vals) % width != 0 or len(vals) // width < 1:
            return None
        for i in range(0, len(vals), width):
            chunk = vals[i : i + width]
            # first token (or second if name) should look like a pan for width 3/4
            try:
                out.append(parse_card_cells(chunk))
            except ValueError:
                return None
        return out if out else None

    # Prefer pan-leading layouts when multiple of 3 or 4
    if len(vals) >= 6 and len(vals) % 3 == 0:
        # Heuristic: if every 3rd starting at 0 looks like pan, use 3-wide
        pans_ok = all(len(_digits_only(vals[i])) >= 13 for i in range(0, len(vals), 3))
        if pans_ok:
            got = try_chunks(3)
            if got and len(got) > 1:
                return got

    if len(vals) >= 8 and len(vals) % 4 == 0:
        pans_ok = all(len(_digits_only(vals[i])) >= 13 for i in range(0, len(vals), 4))
        if pans_ok:
            got = try_chunks(4)
            if got and len(got) > 1:
                return got

    # Strategy 2: walk tokens; each long digit run starts a card
    i = 0
    n = len(vals)
    while i < n:
        d = _digits_only(vals[i])
        name = ""
        if len(d) < 13:
            # possible name then pan
            if i + 1 < n and len(_digits_only(vals[i + 1])) >= 13:
                name = vals[i]
                i += 1
                d = _digits_only(vals[i])
            else:
                i += 1
                continue
        pan_idx = i
        # Collect following non-pan tokens until next pan or end
        j = pan_idx + 1
        trail = []
        while j < n:
            dj = _digits_only(vals[j])
            # next pan (13+ digits) and not a short cvv/mm/yy
            if len(dj) >= 13 and len(dj) <= 19 and not (
                len(dj) <= 4 and j == pan_idx + 1
            ):
                # If trail is empty and this looks like mm/yy only 4 digits after pan — still pan if 13+
                if len(dj) >= 13:
                    break
            trail.append(vals[j])
            j += 1
            if len(trail) >= 4:  # mm yy cvv [extra]
                break
        chunk = ([name] if name else []) + [vals[pan_idx]] + trail
        try:
            cards.append(parse_card_cells(chunk))
        except ValueError:
            pass
        i = j if j > pan_idx + 1 else pan_idx + 1

    if not cards:
        # Strategy 3: single card fallback
        cards = [parse_card_cells(vals)]

    # Dedupe by pan preserving order
    seen = set()
    unique = []
    for card in cards:
        pan = card["card_number"]
        if pan in seen:
            continue
        seen.add(pan)
        unique.append(card)
    return unique


def set_card_queue(cards):
    """Write wa_card_queue.json (list of card dicts)."""
    if not isinstance(cards, list):
        cards = [cards]
    CARD_QUEUE_FILE = DATA_DIR / "wa_card_queue.json"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(CARD_QUEUE_FILE, "w") as f:
        json.dump(cards, f)


def set_headless(headless=True):
    path = DATA_DIR / "wa_headless.json"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        json.dump({"headless": bool(headless)}, f)


def _all_results():
    if not CHECKOUT_RESULTS_FILE.exists():
        return []
    try:
        data = json.loads(CHECKOUT_RESULTS_FILE.read_text())
        return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def wait_for_new_result(baseline_count, timeout_sec=600, poll_sec=0.4):
    """Poll checkout results until a new entry appears or timeout.
    Returns the newest result dict or None.
    """
    return wait_for_check_result(
        baseline_count,
        timeout_sec=timeout_sec,
        poll_sec=poll_sec,
        skip_no_payment=False,
    )


def wait_for_check_result(
    baseline_count,
    timeout_sec=1000,
    poll_sec=1.0,
    skip_no_payment=True,
):
    """
    Poll checkout results until a usable outcome appears.

    If skip_no_payment=True (Numbers Check default), NO_PAYMENT_REQUIRED rows are
    ignored so checkout.ts can continue to the next plate; we keep waiting for a
    payment-related status (SUCCESS, FAILED, FORM_NOT_FOUND, etc.) or process end.
    """
    import time

    deadline = time.time() + max(20, int(timeout_sec))
    poll_sec = max(0.15, float(poll_sec))
    cursor = int(baseline_count)
    last_skip = None
    no_pay = {"NO_PAYMENT_REQUIRED", "NO PAYMENT REQUIRED", "SKIPPED"}

    while time.time() < deadline:
        results = _all_results()
        while cursor < len(results):
            r = results[cursor]
            cursor += 1
            st = (r.get("status") or "").upper().replace(" ", "_")
            if skip_no_payment and (
                st in no_pay or "NO_PAYMENT" in st or "NO PAYMENT" in (r.get("status") or "").upper()
            ):
                last_skip = r
                plate = r.get("plate") or "?"
                print(
                    f"[check] plate {plate} — no payment required, skipping to next plate…",
                    flush=True,
                )
                continue
            return r

        if not is_running():
            # Process ended: check for any new results immediately (no sleep to avoid race)
            results = _all_results()
            while cursor < len(results):
                r = results[cursor]
                cursor += 1
                st = (r.get("status") or "").upper().replace(" ", "_")
                if skip_no_payment and (
                    st in no_pay or "NO_PAYMENT" in st
                ):
                    last_skip = r
                    continue
                return r
            # Process ended: return last skip if that was all we saw
            return last_skip

        time.sleep(poll_sec)
    return last_skip


def _kill_orphan_checkouts():
    """Stop in-process and orphaned project checkout.ts workers."""
    import time

    if is_running():
        stop_checkout()
        time.sleep(0.15)
    try:
        for proc in psutil.process_iter(["pid", "cmdline"]):
            try:
                cmd = " ".join(proc.info.get("cmdline") or [])
            except (psutil.Error, TypeError):
                continue
            if "checkout.ts" in cmd and str(_ROOT_DIR) in cmd:
                try:
                    p = psutil.Process(proc.info["pid"])
                    for child in p.children(recursive=True):
                        child.kill()
                    p.kill()
                except psutil.Error:
                    pass
                time.sleep(0.1)
    except Exception:
        pass


def run_numbers_check(
    cells=None,
    term=3,
    headless=True,
    timeout_sec=300,
    max_plates=1,
    fast=True,
    card=None,
    restore_queue=True,
    plate=None,
    kill_others=True,
    skip_no_payment=True,
    skip_plate_budget=None,
):
    """
    Numbers Quick Action entry: load card from cells (or card dict), ensure plate queue,
    run WA checkout at `term` months, wait for one result, return summary dict.

    skip_no_payment=True: if a plate has no payment due, checkout continues to the next
    plate (needs skip_plate_budget plates in the queue). Default budget 15.
    """
    import time

    if card is None:
        card = parse_card_cells(cells)
    last4 = card["card_number"][-4:]

    if kill_others:
        _kill_orphan_checkouts()

    # How many plates to feed so no-payment plates can be skipped
    if skip_plate_budget is None:
        try:
            skip_plate_budget = int(os.environ.get("CHECK_SKIP_PLATES", "15"))
        except (TypeError, ValueError):
            skip_plate_budget = 15
    if skip_no_payment:
        plates_to_feed = max(int(max_plates or 1), int(skip_plate_budget or 1))
    else:
        plates_to_feed = max(1, int(max_plates or 1))

    # Prefer existing plate queue; if empty, pull Found plates from history
    remaining = 0
    if WA_HITS_FILE.exists():
        remaining = len([ln for ln in WA_HITS_FILE.read_text().splitlines() if ln.strip()])
    if remaining == 0 and not plate:
        _added, total = load_from_history(max_count=max(plates_to_feed * 2, 20))
        if total == 0:
            return {
                "ok": False,
                "error": "No plates in queue and none loadable from history (Found). "
                "Populate results/wa_scanner/wa_hits.txt first.",
                "card_last4": last4,
            }

    # Snapshot full queue before trim (restored after run if restore_queue)
    queue_backup = get_plates()
    lines = [ln.strip() for ln in queue_backup.splitlines() if ln.strip()]

    if plate:
        # Still allow skip hunting: plate + more from queue after it
        rest = [p for p in lines if p != str(plate).strip()]
        feed = [str(plate).strip()] + rest[: max(0, plates_to_feed - 1)]
        set_plates("\n".join(feed) + "\n")
    else:
        if plates_to_feed > 0 and len(lines) > plates_to_feed:
            set_plates("\n".join(lines[:plates_to_feed]) + "\n")
        elif lines:
            set_plates("\n".join(lines) + "\n")

    set_headless(headless)
    set_card_queue([card])
    # also drop selected card so queue path is clean
    if SELECTED_CARD_FILE.exists():
        try:
            SELECTED_CARD_FILE.unlink()
        except OSError:
            pass
    if PENDING_PAYMENT_FILE.exists():
        try:
            PENDING_PAYMENT_FILE.unlink()
        except OSError:
            pass

    baseline = len(_all_results())
    if fast:
        os.environ["CHECKOUT_FAST"] = "1"
        os.environ["CHECK_FAST"] = "1"
    started = start_checkout(term=term, fast=fast)
    if not started:
        if restore_queue:
            try:
                set_plates(queue_backup)
            except Exception:
                pass
        return {
            "ok": False,
            "error": "Failed to start checkout process (already running or spawn error).",
            "card_last4": last4,
        }

    # Do NOT stop on first NO_PAYMENT — keep waiting while checkout skips plates
    result = wait_for_check_result(
        baseline_count=baseline,
        timeout_sec=timeout_sec,
        poll_sec=0.35 if fast else 0.75,
        skip_no_payment=skip_no_payment,
    )
    try:
        stop_checkout()
    except Exception:
        pass

    # Rebuild remaining queue: backup minus plates that were consumed during the run
    if restore_queue and os.environ.get("CHECK_CONSUME_PLATES", "").lower() not in (
        "1",
        "true",
        "yes",
    ):
        try:
            # Plates left in file after stop + leftover from backup after the feed window
            leftover_file = [ln.strip() for ln in get_plates().splitlines() if ln.strip()]
            fed = set(
                ln.strip()
                for ln in (
                    ([str(plate).strip()] + [p for p in lines if p != str(plate).strip()][: plates_to_feed - 1])
                    if plate
                    else lines[:plates_to_feed]
                )
                if ln.strip()
            )
            # Keep plates that were never fed this run
            unused = [p for p in lines if p not in fed]
            # Keep any still in file (not yet popped) from the fed set
            still = [p for p in leftover_file if p in fed or p not in fed]
            # Prefer: unused original + still remaining from feed
            restored = unused + [p for p in leftover_file if p not in unused]
            # de-dupe preserve order
            seen = set()
            out = []
            for p in restored:
                if p not in seen:
                    seen.add(p)
                    out.append(p)
            set_plates("\n".join(out) + ("\n" if out else ""))
        except Exception:
            try:
                set_plates(queue_backup)
            except Exception:
                pass

    if not result:
        return {
            "ok": False,
            "error": f"Timed out or stopped before a result (waited {timeout_sec}s). "
                     f"See {CHECKOUT_LOG_FILE}",
            "card_last4": last4,
            "logs": get_status().get("logs", [])[-10:],
        }

    st = (result.get("status") or "").upper()
    # If only no-payment plates were left, surface that clearly
    if "NO_PAYMENT" in st.replace(" ", "_"):
        return {
            "ok": True,
            "card_last4": last4,
            "plate": result.get("plate"),
            "status": result.get("status"),
            "outcome_reason": result.get("outcome_reason")
            or "All tried plates had no payment required",
            "total_time": result.get("total_time"),
            "timestamp": result.get("timestamp"),
            "term": term,
            "result": result,
            "skipped_no_payment": True,
        }

    summary = {
        "ok": True,
        "card_last4": last4,
        "plate": result.get("plate"),
        "status": result.get("status"),
        "outcome_reason": result.get("outcome_reason"),
        "total_time": result.get("total_time"),
        "timestamp": result.get("timestamp"),
        "term": term,
        "result": result,
    }
    return summary


def run_numbers_batch(
    cells,
    term=3,
    headless=True,
    timeout_sec=300,
    fast=True,
    max_cards=20,
):
    """
    Sequential multi-card Check (option A).
    Parses multiple cards from selection, runs one plate per card, returns batch summary.
    """
    import time

    cards = parse_card_cells_batch(cells)
    if len(cards) > max_cards:
        cards = cards[:max_cards]

    if len(cards) == 1:
        one = run_numbers_check(
            card=cards[0],
            term=term,
            headless=headless,
            timeout_sec=timeout_sec,
            max_plates=1,
            fast=fast,
        )
        one["batch"] = False
        one["batch_total"] = 1
        one["batch_results"] = [one]
        return one

    _kill_orphan_checkouts()

    # Ensure enough plates
    lines = [ln.strip() for ln in get_plates().splitlines() if ln.strip()]
    if len(lines) < len(cards):
        need = len(cards) - len(lines)
        load_from_history(max_count=max(need * 2, need + 5))
        lines = [ln.strip() for ln in get_plates().splitlines() if ln.strip()]
    if len(lines) < len(cards):
        return {
            "ok": False,
            "batch": True,
            "batch_total": len(cards),
            "error": f"Need {len(cards)} plates for {len(cards)} cards; only {len(lines)} available.",
            "card_last4": cards[0]["card_number"][-4:],
            "batch_results": [],
        }

    queue_backup = get_plates()
    # Each card may skip several no-payment plates; budget shared across batch
    try:
        skip_budget = int(os.environ.get("CHECK_SKIP_PLATES", "15"))
    except (TypeError, ValueError):
        skip_budget = 15

    batch_results = []
    success_n = 0
    fail_n = 0

    for idx, card in enumerate(cards):
        last4 = card["card_number"][-4:]
        print(
            f"[batch] {idx + 1}/{len(cards)} card ****{last4} (skip no-payment plates)",
            flush=True,
        )
        summary = run_numbers_check(
            card=card,
            term=term,
            headless=headless,
            timeout_sec=timeout_sec,
            max_plates=1,
            fast=fast,
            plate=None,  # allow skip hunt across queue
            restore_queue=True,  # put unused plates back for next card
            kill_others=(idx == 0),
            skip_no_payment=True,
            skip_plate_budget=skip_budget,
        )
        summary["batch_index"] = idx + 1
        batch_results.append(summary)
        st = (summary.get("status") or "").upper().replace(" ", "_")
        if summary.get("ok") and st in ("SUCCESS",):
            success_n += 1
        elif summary.get("ok") and "NO_PAYMENT" in st:
            # exhausted skip budget with only no-payment plates
            fail_n += 1
        elif summary.get("ok"):
            fail_n += 1  # FAILED payment etc.
        else:
            fail_n += 1
        time.sleep(0.4)

    # Final restore of whatever remains after last card
    try:
        # Prefer current leftover; if empty restore original unused estimate
        cur = [ln.strip() for ln in get_plates().splitlines() if ln.strip()]
        if not cur and queue_backup:
            set_plates(queue_backup)
    except Exception:
        pass

    # Overall ok if every card produced a checkout result record
    all_got_result = all(r.get("ok") for r in batch_results)
    last = batch_results[-1] if batch_results else {}
    return {
        "ok": all_got_result,
        "batch": True,
        "batch_total": len(cards),
        "batch_success": success_n,
        "batch_fail": fail_n,
        "batch_results": batch_results,
        "card_last4": last.get("card_last4"),
        "plate": last.get("plate"),
        "status": f"{success_n}/{len(cards)} good",
        "term": term,
        "outcome_reason": f"batch complete: {success_n} success/skip, {fail_n} fail/timeout",
        "error": None if all_got_result else "One or more cards timed out or failed to start",
    }
