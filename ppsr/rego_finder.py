import asyncio
import random
import csv
import json
import logging
import threading
import argparse
import sys
import time
import signal
from datetime import datetime
from pathlib import Path
from logging.handlers import RotatingFileHandler
from playwright.async_api import async_playwright

_PPSR_DIR = Path(__file__).parent.resolve()
_ROOT_DIR = _PPSR_DIR.parent
_LOGS_DIR = _ROOT_DIR / "logs"
_LOGS_DIR.mkdir(parents=True, exist_ok=True)

_root_logger = logging.getLogger()
_root_logger.setLevel(logging.INFO)
if not _root_logger.handlers:
    _rf_handler = RotatingFileHandler(
        _LOGS_DIR / "rego_finder.log",
        maxBytes=5 * 1024 * 1024,
        backupCount=3,
        encoding="utf-8"
    )
    _rf_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    _root_logger.addHandler(_rf_handler)

try:
    from playwright_stealth import stealth_async
except ImportError:
    async def stealth_async(page): pass

# Stealth launch args for anti-detection (consistent with project TS side)
STEALTH_LAUNCH_ARGS = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--disable-infobars',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
]

# Pools for per-worker fingerprint variation (helps avoid detection as bot farm)
UA_POOL = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
]
VIEWPORT_POOL = [
    {'width': 1920, 'height': 1080},
    {'width': 1366, 'height': 768},
    {'width': 1536, 'height': 864},
]

HITS_FILE = _ROOT_DIR / "results" / "ppsr" / "results.csv"
PROGRESS_FILE = _PPSR_DIR / "wa_progress.txt"
WA_HITS_FILE = _ROOT_DIR / "results" / "wa_scanner" / "wa_hits.txt"
STATUS_FILE = _ROOT_DIR / "data" / "rego_status.json"
PENDING_PAYMENT_FILE = _ROOT_DIR / "data" / "wa_pending_payment.json"
DEDUP_WINDOW = 3600  # seconds — skip duplicate plates within this window
HITS_FILE.parent.mkdir(parents=True, exist_ok=True)
WA_HITS_FILE.parent.mkdir(parents=True, exist_ok=True)
STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
START_INDEX = 0x1abb011
LOOKUP_URL = 'https://online.transport.wa.gov.au/webExternal/accountlookup/'
TRANSIENT_NAV_MARKERS = (
    'err_aborted',
    'frame was detached',
    'target closed',
    'has been closed',
    'navigation failed because page was closed',
    'net::err_connection_reset',
    'net::err_connection_refused',
    'net::err_network_changed',
    'net::err_internet_disconnected',
    'net::err_timed_out',
    'timeout',
)

# State
class RegoState:
    def __init__(self):
        self.hits_data = {}
        self.hits_count = 0
        self.current_delay = 3.0
        self.is_running = False
        self._loop = None
        self._cancel_event = None
        self.num_workers = 10
        self.plates_checked = 0
        self.start_time = None
        self.current_plate = "N/A"
        self.latency_history = []  # list of recent page-load latencies (seconds)
        self.pending_queue_lock = asyncio.Lock()
        self.dedup_set = {}  # plate → timestamp added
        self.stage = "idle"
        self.recent_activity = []  # list of recent checks: {worker, plate, result, message, timestamp}

state = RegoState()

class PlateManager:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.index = START_INDEX
        if PROGRESS_FILE.exists():
            try:
                raw = PROGRESS_FILE.read_text().strip()
                if raw.isdigit():
                    self.index = int(raw)
                elif raw.startswith('1') and len(raw) == 7:
                    self.index = plate_to_index(raw)
                else:
                    for line in raw.splitlines():
                        line = line.strip()
                        if line.isdigit():
                            self.index = int(line)
                            break
                        elif line.startswith('1') and len(line) == 7:
                            self.index = plate_to_index(line)
                            break
            except Exception as e:
                logging.warning(f"PlateManager failed to parse {PROGRESS_FILE}: {e}")
                self.index = START_INDEX

    async def get_next(self):
        async with self.lock:
            self.index += 1
            await asyncio.to_thread(PROGRESS_FILE.write_text, str(self.index))
            n = self.index // 1000
            letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
            return f"1{letters[(n//676)%26]}{letters[(n//26)%26]}{letters[n%26]}{self.index % 1000:03d}"

try:
    from browserforge.injectors.playwright import AsyncNewContext
except ImportError:
    AsyncNewContext = None

hits_lock = asyncio.Lock()


def is_transient_nav_error(exc) -> bool:
    """True for aborted/detached navigations that should be retried, not treated as fatal."""
    msg = str(exc).lower()
    return any(marker in msg for marker in TRANSIENT_NAV_MARKERS)


def _loop_exception_handler(loop, context):
    """Playwright often fails a background navigation Future after the awaited goto returns or the page is closed."""
    exc = context.get('exception')
    if exc is not None and is_transient_nav_error(exc):
        logging.warning(
            "Worker navigation aborted (ignored): %s",
            str(exc).split('\n', 1)[0],
        )
        return
    loop.default_exception_handler(context)


async def goto_with_retry(page, url, retries=3, timeout=25000):
    last_err = None
    for attempt in range(retries):
        try:
            await page.goto(url, wait_until='domcontentloaded', timeout=timeout)
            return page
        except asyncio.CancelledError:
            raise
        except Exception as e:
            last_err = e
            if not state.is_running:
                # Scanner is stopping — retrying against a closing browser is pointless.
                raise
            if not is_transient_nav_error(e) or attempt == retries - 1:
                raise
            logging.warning(
                "Lookup navigation retry %s/%s: %s",
                attempt + 1,
                retries,
                str(e).split('\n', 1)[0],
            )
            try:
                await page.reload(wait_until='domcontentloaded', timeout=20000)
            except Exception:
                pass
            await asyncio.sleep(1.5 * (attempt + 1))
    raise last_err


async def _close_context(context):
    if not context:
        return
    try:
        for p in list(context.pages):
            try:
                await p.close()
            except Exception:
                pass
        await context.close()
    except Exception:
        pass

async def _append_text(path, text):
    def _write():
        with open(path, "a") as f:
            f.write(text)
    try:
        await asyncio.to_thread(_write)
    except Exception as e:
        logging.error(f"Failed to append to {path}: {e}")

def _setup_signal_handlers():
    """Ensure clean shutdown when node kills the process (SIGINT/SIGTERM)."""
    def _handler(signum, frame):
        print(f"[REGO] Signal {signum} received, stopping workers...", flush=True)
        state.is_running = False
        if state._cancel_event:
            try:
                state._cancel_event.set()
            except Exception:
                pass
    try:
        signal.signal(signal.SIGINT, _handler)
        signal.signal(signal.SIGTERM, _handler)
    except Exception:
        pass  # May fail in some thread contexts, ignore

def _cleanup_dedup_set():
    """Remove expired entries from the dedup set."""
    now = time.time()
    expired = [p for p, ts in state.dedup_set.items() if now - ts > DEDUP_WINDOW]
    for p in expired:
        del state.dedup_set[p]

async def _read_pending_queue():
    if not PENDING_PAYMENT_FILE.exists():
        return []
    try:
        content = await asyncio.to_thread(PENDING_PAYMENT_FILE.read_text)
        queue = json.loads(content)
        return queue if isinstance(queue, list) else []
    except Exception:
        return []

async def _write_pending_queue(queue):
    try:
        await asyncio.to_thread(PENDING_PAYMENT_FILE.write_text, json.dumps(queue, indent=2))
    except Exception as e:
        logging.error(f"Failed to write pending queue: {e}")

async def add_to_pending_queue(plate, status, extra_info=""):
    """Add a plate to the wa_pending_payment.json queue with dedup."""
    async with state.pending_queue_lock:
        _cleanup_dedup_set()
        if plate in state.dedup_set:
            logging.info(f"Dedup skip: {plate} already queued within {DEDUP_WINDOW}s")
            return False
        
        state.dedup_set[plate] = time.time()
        queue = await _read_pending_queue()
        
        entry = {
            "plate": plate,
            "status": status,
            "extra_info": extra_info,
            "timestamp": datetime.now().isoformat(),
            "queued_at": time.time()
        }
        queue.append(entry)
        await _write_pending_queue(queue)
        
        logging.info(f"Added to pending queue: {plate} ({status})")
        return True

async def run_worker(worker_id, browser, manager, semaphore):
    global hits_lock
    
    while state.is_running:
        plate = await manager.get_next()
        async with hits_lock:
            state.plates_checked += 1
            checked = state.plates_checked
        state.current_plate = plate
        state.stage = "scanning"
        state.hits_data[worker_id].update({
            "plate": plate,
            "status": "Checking...",
            "phase": "loading",
            "checked": checked
        })
        print(f"[REGO] [W{worker_id}] Checking plate {plate} (#{checked})...", flush=True)
        
        async with semaphore:
            if not state.is_running: break
            
            context = None
            t_start = time.time()
            try:
                state.hits_data[worker_id]["phase"] = "connecting"
                # Per-worker randomized context for better stealth / async concurrent isolation
                ua = UA_POOL[worker_id % len(UA_POOL)]
                vp = VIEWPORT_POOL[worker_id % len(VIEWPORT_POOL)]
                context = await browser.new_context(
                    user_agent=ua,
                    viewport=vp,
                    locale='en-AU',
                    timezone_id='Australia/Sydney',
                    ignore_https_errors=True,
                )
                
                page = await context.new_page()
                await stealth_async(page)

                await goto_with_retry(page, LOOKUP_URL)
                t_loaded = time.time()
                page_latency = t_loaded - t_start
                state.latency_history.append(page_latency)
                if len(state.latency_history) > 50:
                    state.latency_history = state.latency_history[-50:]
                
                # Dynamic delay based on latency: if pages load slowly, back off
                avg_latency = sum(state.latency_history) / len(state.latency_history) if state.latency_history else 3.0
                if avg_latency > 10.0:
                    state.current_delay = min(8.0, state.current_delay + 0.3)
                elif avg_latency < 3.0:
                    state.current_delay = max(1.5, state.current_delay - 0.05)
                
                # Fill plate into the plate text field (name=plateTextField)
                state.hits_data[worker_id]["phase"] = "submitting"
                plate_input = page.locator('input[name="plateTextField"]')
                await plate_input.fill(plate)
                
                # Click the Search button (lookupButton with value Search)
                search_btn = page.locator('input[type="submit"][value="Search"]')
                if await search_btn.count() == 0:
                    search_btn = page.locator('input[name="lookupButton"]')
                
                if await search_btn.count() == 0:
                    raise Exception("Search button not found on page.")
                
                # Click and wait for the Wicket AJAX response to modify the DOM
                state.hits_data[worker_id]["phase"] = "evaluating"
                await search_btn.click(timeout=5000)
                
                # Wait for Wicket AJAX to complete - the page updates in-place
                await page.wait_for_timeout(3000)
                
                # Also wait for any potential navigation or network idle
                try:
                    await page.wait_for_load_state('networkidle', timeout=5000)
                except Exception:
                    pass  # networkidle might timeout, that's OK for AJAX pages
                
                content = (await page.content()).lower()
                
                # --- HIT DETECTION ---
                # Check for NEGATIVE indicators first (invalid plate or no payment due)
                is_error = False
                error_indicators = [
                    'no records found',
                    'no record found', 
                    'no account',
                    'not found',
                    'no results',
                    'unable to find',
                    'does not exist',
                    'invalid plate',
                    'invalid input',
                    'please enter a valid',
                    'no matching',
                    'could not be found',
                    'cannot find any vehicle information',
                    'no payments currently required',
                    'there are no payments currently required',
                    'enter identification details',  # Still on the search form
                ]
                
                # Check the feedback panel for errors
                feedback_el = page.locator('.feedbackPanelERROR span')
                feedback_text = ''
                if await feedback_el.count() > 0:
                    try:
                        feedback_texts = await feedback_el.all_inner_texts()
                        feedback_text = " ".join(feedback_texts).lower().strip()
                        if feedback_text:
                            is_error = True
                            # Known "not found" feedback is already reported by the
                            # Not found / Error branches below — only genuinely
                            # unexpected feedback gets its own log line (avoids
                            # alarming red "Feedback error" noise for normal misses).
                            if not any(ind in feedback_text for ind in error_indicators):
                                logging.info(f"Worker {worker_id} - {plate}: Feedback notice: {feedback_text}")
                    except Exception as e:
                        logging.error(f"Worker {worker_id} failed to read feedback panel text: {e}")
                
                for indicator in error_indicators:
                    if indicator in content:
                        is_error = True
                        break
                
                # --- POSITIVE confirmation required for a valid hit ---
                # Must see explicit account details AND payment due indicators
                positive_indicators = [
                    'your account details',
                    'account number',
                    'proceed to confirmation',
                    'proceed to payment',
                    'payment due',
                    'amount due',
                ]
                has_positive = any(ind in content for ind in positive_indicators)
                
                # Also check for a "proceed" or "continue" button which only appears for unpaid regos
                has_proceed_button = False
                try:
                    proceed_btn = page.locator('input[type="submit"][value*="Proceed"], input[type="submit"][value*="Continue"], button:has-text("Proceed"), button:has-text("Continue")')
                    has_proceed_button = await proceed_btn.count() > 0
                except Exception:
                    pass
                
                # A valid hit requires: no errors AND positive indicators (account details + payment due)
                is_hit = not is_error and not feedback_text and (has_positive or has_proceed_button)
                
                if is_hit:
                    # Dedup: check if plate already in wa_hits.txt before appending
                    def _plate_already_hit():
                        try:
                            if WA_HITS_FILE.exists():
                                existing = WA_HITS_FILE.read_text().strip().split('\n')
                                return plate in existing
                        except Exception:
                            pass
                        return False
                    already_hit = await asyncio.to_thread(_plate_already_hit)
                    if already_hit:
                        logging.info(f"Worker {worker_id} - HIT deduped: {plate} already in wa_hits.txt")
                        continue
                    async with hits_lock: state.hits_count += 1
                    state.hits_data[worker_id]["status"] = "HIT!"
                    state.hits_data[worker_id]["phase"] = "hit"
                    await _append_text(HITS_FILE, f"{datetime.now()},{plate},Found\n")
                    await _append_text(WA_HITS_FILE, f"{plate}\n")
                    logging.info(f"Worker {worker_id} - HIT: {plate} (payment due confirmed)")
                    await add_to_pending_queue(plate, "Found", "Payment required - vehicle found")
                    state.current_delay = max(1.5, state.current_delay - 0.1)
                    now_str = datetime.now().strftime("%H:%M:%S")
                    activity = {"worker": worker_id, "plate": plate, "result": "hit", "message": "Payment due confirmed", "timestamp": now_str}
                    state.recent_activity.append(activity)
                    if len(state.recent_activity) > 40: state.recent_activity.pop(0)
                    print(f"[REGO] [W{worker_id}] 🟢 HIT: {plate} (Payment due confirmed - queued to vault)", flush=True)
                else:
                    state.hits_data[worker_id]["status"] = "Checked"
                    state.hits_data[worker_id]["phase"] = "done"
                    now_str = datetime.now().strftime("%H:%M:%S")
                    if 'no payments currently required' in content or 'there are no payments currently required' in content:
                        logging.info(f"Worker {worker_id} - {plate}: Active (No payment due)")
                        activity = {"worker": worker_id, "plate": plate, "result": "active", "message": "Active (No payment due)", "timestamp": now_str}
                        print(f"[REGO] [W{worker_id}] ⚪ {plate}: Active (No payment due)", flush=True)
                    elif 'cannot find any vehicle information' in content:
                        logging.info(f"Worker {worker_id} - {plate}: Not found")
                        activity = {"worker": worker_id, "plate": plate, "result": "not_found", "message": "Vehicle not found", "timestamp": now_str}
                        print(f"[REGO] [W{worker_id}] ✖ {plate}: Not found", flush=True)
                    elif is_error or feedback_text:
                        logging.info(f"Worker {worker_id} - {plate}: Error/invalid")
                        activity = {"worker": worker_id, "plate": plate, "result": "error", "message": feedback_text or "Input/system error", "timestamp": now_str}
                        print(f"[REGO] [W{worker_id}] ⚠️ {plate}: Error/invalid", flush=True)
                    else:
                        logging.info(f"Worker {worker_id} - {plate}: No payment confirmation (skipped)")
                        activity = {"worker": worker_id, "plate": plate, "result": "skipped", "message": "No payment confirmation", "timestamp": now_str}
                        print(f"[REGO] [W{worker_id}] ⚪ {plate}: No payment confirmation (skipped)", flush=True)
                    state.recent_activity.append(activity)
                    if len(state.recent_activity) > 40: state.recent_activity.pop(0)
                    
            except asyncio.CancelledError:
                state.hits_data[worker_id]["status"] = "Stopped"
                state.hits_data[worker_id]["phase"] = "stopped"
                raise
            except Exception as e:
                err_str = str(e).lower()
                state.hits_data[worker_id]["phase"] = "error"
                if not state.is_running and ('target' in err_str and 'closed' in err_str or 'aborted' in err_str):
                    logging.info(f"Worker {worker_id} - {plate}: Browser closed during shutdown")
                    state.hits_data[worker_id]["status"] = "Stopped"
                else:
                    logging.error(f"Worker {worker_id} failed on {plate}: {str(e)}")
                    state.hits_data[worker_id]["status"] = "Error"
                    now_str = datetime.now().strftime("%H:%M:%S")
                    activity = {"worker": worker_id, "plate": plate, "result": "error", "message": str(e)[:30], "timestamp": now_str}
                    state.recent_activity.append(activity)
                    if len(state.recent_activity) > 40: state.recent_activity.pop(0)
                    print(f"[REGO] [W{worker_id}] ❌ Error on {plate}: {str(e)}", flush=True)
                    state.current_delay = min(10.0, state.current_delay + 0.5)
                    await asyncio.sleep(5)
            finally:
                if context:
                    try:
                        await context.close()
                    except Exception:
                        pass
            
        state.hits_data[worker_id]["phase"] = "cooldown"
        await asyncio.sleep(state.current_delay)

def _build_status_dict():
    elapsed = time.time() - state.start_time if state.start_time else 0
    rate = state.plates_checked / elapsed if elapsed > 0 else 0
    avg_latency = sum(state.latency_history) / len(state.latency_history) if state.latency_history else 0
    # ETA: estimate time to scan 10000 plates at current rate
    remaining = max(0, 10000 - state.plates_checked)
    eta_seconds = remaining / rate if rate > 0 else 0
    return {
        "is_running": state.is_running,
        "stage": "scanning" if state.is_running else "idle",
        "hits_count": state.hits_count,
        "current_delay": state.current_delay,
        "workers": state.hits_data,
        "plates_checked": state.plates_checked,
        "current_plate": state.current_plate,
        "elapsed_seconds": round(elapsed, 1),
        "rate_per_min": round(rate * 60, 1),
        "num_workers": state.num_workers,
        "avg_latency": round(avg_latency, 2),
        "eta_seconds": round(eta_seconds, 0),
        "pending_queue_size": len(state.dedup_set),
        "recent_activity": state.recent_activity[-25:],
        "timestamp": datetime.now().isoformat()
    }

async def write_status_file():
    """Write current state to status JSON file for the web server to read."""
    status = _build_status_dict()
    try:
        await asyncio.to_thread(STATUS_FILE.write_text, json.dumps(status))
    except Exception as e:
        logging.error(f"Failed to write status file: {e}")

async def run_async_loop():
    manager = PlateManager()
    
    state.stage = "initializing"
    state.hits_data = {i: {"plate": "N/A", "status": "Idle", "phase": "idle", "progress": 0, "checked": 0} for i in range(state.num_workers)}
    state._cancel_event = asyncio.Event()
    state.plates_checked = 0
    state.start_time = time.time()
    
    semaphore = asyncio.Semaphore(min(5, state.num_workers))  # Throttle concurrent page loads to avoid rate limits / detection
    state.is_running = True
    
    print(f"[REGO] 🚀 Starting worker pool: {state.num_workers} workers, start plate index: {manager.index}", flush=True)
    await write_status_file()
    
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=STEALTH_LAUNCH_ARGS)
        state.stage = "scanning"
        tasks = [asyncio.create_task(run_worker(i, browser, manager, semaphore)) for i in range(state.num_workers)]
        
        try:
            while state.is_running and not state._cancel_event.is_set():
                await asyncio.sleep(1.0)
                # Write status file every second for live feed
                await write_status_file()
                # Log progress to stdout for server log capture
                elapsed = time.time() - state.start_time
                rate = state.plates_checked / elapsed if elapsed > 0 else 0
                print(f"[REGO] Checked: {state.plates_checked} | Hits: {state.hits_count} | Rate: {rate*60:.1f}/min | Delay: {state.current_delay:.1f}s | Current: {state.current_plate}", flush=True)
        except asyncio.CancelledError:
            pass
        finally:
            for t in tasks:
                if not t.done():
                    t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await browser.close()
            except Exception:
                pass
            state.is_running = False
            state.stage = "idle"
            await write_status_file()
            print(f"[REGO] 🛑 Stopped. Total checked: {state.plates_checked}, Total hits: {state.hits_count}", flush=True)

def _thread_entry():
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    state._loop = loop
    # Route unretrieved Playwright futures (e.g. TargetClosedError when the
    # browser closes mid-navigation during shutdown) through our handler so they
    # are logged as an ignorable warning instead of a full red ERROR traceback.
    loop.set_exception_handler(_loop_exception_handler)
    try:
        loop.run_until_complete(run_async_loop())
    except asyncio.CancelledError:
        pass
    except Exception as e:
        print(f"[REGO] Fatal error in worker loop: {e}", flush=True)
        logging.exception(f"Fatal error in worker loop: {e}")
    finally:
        state.is_running = False
        state.stage = "idle"
        loop.close()

def plate_to_index(plate):
    plate = plate.upper().strip()
    if not plate.startswith('1') or len(plate) != 7:
        raise ValueError("Invalid plate format. Must be 1AAA000 format.")
    letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    c1, c2, c3 = plate[1], plate[2], plate[3]
    digits = plate[4:]
    n = letters.index(c1) * 676 + letters.index(c2) * 26 + letters.index(c3)
    return n * 1000 + int(digits)

def start_finder(start_plate=None, num_workers=10):
    if state.is_running: return False
    
    state.num_workers = int(num_workers)
    
    if start_plate:
        try:
            new_index = plate_to_index(start_plate)
            # Subtract 1 because PlateManager adds 1 on get_next
            PROGRESS_FILE.write_text(str(max(0, new_index - 1)))
        except ValueError as e:
            logging.error(f"Failed to set start plate: {e}")
            raise e

    _setup_signal_handlers()
    state.is_running = True  # Set before starting thread so callers see it immediately
    t = threading.Thread(target=_thread_entry, daemon=True)
    t.start()
    return True

def stop_finder():
    state.is_running = False
    if state._loop and state._loop.is_running():
        state._cancel_event.set() if state._cancel_event else None
    return True

def get_status():
    hits = []
    if HITS_FILE.exists():
        try:
            with open(HITS_FILE, "r") as f:
                for line in f:
                    parts = line.strip().split(',')
                    if len(parts) >= 3 and parts[2].lower() == 'found':
                        hits.append(line.strip())
            hits = hits[-20:] # Return last 20 hits
        except: pass
    
    elapsed = time.time() - state.start_time if state.start_time else 0
    rate = state.plates_checked / elapsed if elapsed > 0 else 0
    remaining = max(0, 10000 - state.plates_checked)
    eta_seconds = remaining / rate if rate > 0 else 0
    
    return {
        "is_running": state.is_running,
        "hits_count": state.hits_count,
        "current_delay": state.current_delay,
        "workers": state.hits_data,
        "recent_hits": [h.strip() for h in hits],
        "plates_checked": state.plates_checked,
        "current_plate": state.current_plate,
        "rate": rate * 60,  # plates per minute
        "eta_seconds": eta_seconds
    }

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='WA Rego Plate Finder')
    parser.add_argument('--start', action='store_true', help='Start the finder')
    parser.add_argument('--plate', type=str, default=None, help='Starting plate (e.g. 1AAA000)')
    parser.add_argument('--workers', type=int, default=10, help='Number of concurrent workers')
    args = parser.parse_args()
    
    if args.start:
        print(f"[REGO] Launching with {args.workers} workers...", flush=True)
        try:
            start_finder(start_plate=args.plate, num_workers=args.workers)
            # Keep main thread alive while background thread runs
            while state.is_running:
                time.sleep(1)
        except KeyboardInterrupt:
            print("[REGO] Interrupted, stopping...", flush=True)
            stop_finder()
        except Exception as e:
            print(f"[REGO] Error: {e}", flush=True)
            sys.exit(1)
    else:
        parser.print_help()
