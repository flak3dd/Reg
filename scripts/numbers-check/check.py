#!/usr/bin/env python3
"""
Numbers "Check" CLI — feed selected cells into WA checkout (3-month term).

Usage:
  python3 check.py 4304570000044245 08/27 823
  python3 check.py 4304570000044245 08 27 823
  python3 check.py "Name" 4304570000044245 08/27 823
  python3 check.py --dry-run 4304570000044245 08/27 823

Env:
  CHECK_TERM=3          (1|3|6|12, default 3)
  CHECK_HEADLESS=1      (0 for visible browser)
  CHECK_TIMEOUT=240     seconds to wait for one result (fast default)
  CHECK_MAX_PLATES=1    plates to process this run
  CHECK_FAST=1          shorter Playwright waits, skip screenshots, direct tsx
  CHECK_SKIP_PLATES=15  plates to try when skipping "no payment required"
  CHECK_NOTIFY=1        macOS notification on finish
  CHECK_BUBBLE=1        expanding result bubble
  CHECK_LOG=~/Documents/Numbers_WA_Check_Results.txt
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

# Project roots — works from scripts/numbers-check or a compat symlink at repo root
TOOL_DIR = Path(__file__).resolve().parent


def find_project_root(start: Path) -> Path:
    d = start
    for _ in range(8):
        if (d / "package.json").is_file() and (d / "public").is_dir():
            return d
        if d.parent == d:
            break
        d = d.parent
    return start.parent


ROOT_DIR = find_project_root(TOOL_DIR)
PPSR_DIR = ROOT_DIR / "ppsr"
sys.path.insert(0, str(PPSR_DIR))

import wa_checkout_controller as c  # noqa: E402


DEFAULT_LOG = Path.home() / "Documents" / "Numbers_WA_Check_Results.txt"


def notify(title: str, body: str) -> None:
    """Show a macOS Notification Center banner with the check result."""
    if os.environ.get("CHECK_NOTIFY", "1").lower() in ("0", "false", "no", "off"):
        return

    def esc(s: str) -> str:
        return (
            str(s)
            .replace("\\", "\\\\")
            .replace('"', '\\"')
            .replace("\n", " · ")
            .replace("\r", " ")
        )

    title_s = esc(title)[:80]
    body_s = esc(body)[:200]
    # sound name helps surface the banner when Focus modes allow notifications
    script = (
        f'display notification "{body_s}" with title "{title_s}" '
        f'sound name "Glass"'
    )
    try:
        import subprocess

        r = subprocess.run(
            ["osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
        )
        if r.returncode != 0:
            # Fallback without sound
            subprocess.run(
                [
                    "osascript",
                    "-e",
                    f'display notification "{body_s}" with title "{title_s}"',
                ],
                check=False,
                capture_output=True,
                timeout=10,
            )
    except Exception:
        pass


def append_log(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(text)
        if not text.endswith("\n"):
            f.write("\n")


def format_summary(summary: dict) -> str:
    # Sequential multi-card batch
    if summary.get("batch") and summary.get("batch_total", 0) > 1:
        lines = [
            "CHECK BATCH RESULT",
            f"total:   {summary.get('batch_total')}",
            f"good:    {summary.get('batch_success', 0)}",
            f"fail:    {summary.get('batch_fail', 0)}",
            f"term:    {summary.get('term')} months",
        ]
        if summary.get("error"):
            lines.append(f"error:   {summary.get('error')}")
        lines.append("")
        for r in summary.get("batch_results") or []:
            idx = r.get("batch_index", "?")
            st = r.get("status") or ("TIMEOUT" if not r.get("ok") else "?")
            pl = r.get("plate") or "—"
            c4 = r.get("card_last4") or "????"
            lines.append(f"  [{idx}] ****{c4}  plate {pl}  →  {st}")
        return "\n".join(lines)

    if not summary.get("ok"):
        lines = [
            "CHECK FAILED",
            f"card ****{summary.get('card_last4', '????')}",
            f"error: {summary.get('error', 'unknown')}",
        ]
        logs = summary.get("logs") or []
        if logs:
            lines.append("recent logs:")
            lines.extend(f"  {ln}" for ln in logs[-8:])
        return "\n".join(lines)

    return "\n".join(
        [
            "CHECK RESULT",
            f"status:  {summary.get('status')}",
            f"plate:   {summary.get('plate')}",
            f"card:    ****{summary.get('card_last4')}",
            f"term:    {summary.get('term')} months",
            f"reason:  {summary.get('outcome_reason') or '—'}",
            f"time:    {summary.get('total_time') or '—'}",
            f"when:    {summary.get('timestamp') or '—'}",
        ]
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Numbers Check → WA checkout (card cells → 3-month rego check)"
    )
    parser.add_argument(
        "cells",
        nargs="+",
        help="Selected cell values (pan, expiry, cvv — or name, pan, …)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Only parse cells and print card JSON; do not run checkout",
    )
    parser.add_argument("--term", type=int, default=None, help="Override term (default 3)")
    parser.add_argument(
        "--timeout",
        type=int,
        default=None,
        help="Seconds to wait for one result (default 600)",
    )
    parser.add_argument(
        "--max-plates",
        type=int,
        default=None,
        help="Plates to process this run (default 1)",
    )
    parser.add_argument(
        "--visible",
        action="store_true",
        help="Run browser visible (headless=false)",
    )
    parser.add_argument(
        "--log",
        type=str,
        default=None,
        help="Results log path",
    )
    parser.add_argument(
        "--slow",
        action="store_true",
        help="Disable fast mode (full waits + screenshots)",
    )
    args = parser.parse_args(argv)

    term = args.term if args.term is not None else int(os.environ.get("CHECK_TERM", "3"))
    timeout = (
        args.timeout
        if args.timeout is not None
        else int(os.environ.get("CHECK_TIMEOUT", "240"))
    )
    max_plates = (
        args.max_plates
        if args.max_plates is not None
        else int(os.environ.get("CHECK_MAX_PLATES", "1"))
    )
    headless = not args.visible and os.environ.get("CHECK_HEADLESS", "1") not in (
        "0",
        "false",
        "no",
    )
    # Fast by default for Numbers Check; --slow or CHECK_FAST=0 to disable
    if args.slow:
        fast = False
    else:
        fast_env = os.environ.get("CHECK_FAST", os.environ.get("CHECKOUT_FAST", "1"))
        fast = str(fast_env).lower() not in ("0", "false", "no", "off")
    log_path = Path(
        args.log or os.environ.get("CHECK_LOG", str(DEFAULT_LOG))
    ).expanduser()

    try:
        cards = c.parse_card_cells_batch(args.cells)
    except ValueError as e:
        msg = f"Parse error: {e}"
        print(msg, file=sys.stderr)
        notify("Numbers Check — parse error", str(e))
        try:
            from result_bubble import show_bubble_async

            show_bubble_async(
                {
                    "ok": False,
                    "status": "FAILED",
                    "error": str(e),
                    "card_last4": "????",
                }
            )
        except Exception:
            pass
        return 2

    if args.dry_run:
        print(json.dumps(cards if len(cards) > 1 else cards[0], indent=2))
        return 0

    # Ensure project node modules path exists
    if not (ROOT_DIR / "src" / "checkout.ts").exists():
        print(f"error: checkout missing under {ROOT_DIR}", file=sys.stderr)
        return 1

    n_cards = len(cards)
    if n_cards > 1:
        print(
            f"[check] BATCH {n_cards} cards  term={term}m  "
            f"headless={headless}  fast={fast}",
            flush=True,
        )
        for i, card in enumerate(cards, 1):
            print(
                f"  [{i}] ****{card['card_number'][-4:]}  "
                f"{card['mm']}/{card['yy']}",
                flush=True,
            )
        summary = c.run_numbers_batch(
            cells=args.cells,
            term=term,
            headless=headless,
            timeout_sec=timeout,
            fast=fast,
        )
    else:
        card = cards[0]
        print(
            f"[check] card ****{card['card_number'][-4:]}  "
            f"exp {card['mm']}/{card['yy']}  term={term}m  "
            f"headless={headless}  max_plates={max_plates}  fast={fast}",
            flush=True,
        )
        summary = c.run_numbers_check(
            card=card,
            term=term,
            headless=headless,
            timeout_sec=timeout,
            max_plates=max_plates,
            fast=fast,
        )

    body = format_summary(summary)
    # Print summary last so AppleScript / dialogs see it clearly at the bottom
    print(body, flush=True)

    stamp = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S %z")
    last4 = summary.get("card_last4") or (
        cards[0]["card_number"][-4:] if cards else "????"
    )
    log_block = (
        f"\n{'=' * 60}\n"
        f"{stamp}\n"
        f"cards: {n_cards}  term={term}m\n"
        f"{body}\n"
        f"raw: {json.dumps({k: v for k, v in summary.items() if k not in ('result', 'batch_results')}, default=str)}\n"
    )
    try:
        append_log(log_path, log_block)
        print(f"[check] log → {log_path}", flush=True)
    except OSError as e:
        print(f"[check] log write failed: {e}", file=sys.stderr)

    # Notification body
    if summary.get("batch") and n_cards > 1:
        title = f"Numbers Check — batch {summary.get('batch_success', 0)}/{n_cards}"
        notify_body = (
            f"{summary.get('batch_success', 0)} good · "
            f"{summary.get('batch_fail', 0)} fail · "
            f"{n_cards} cards"
        )
    elif summary.get("ok"):
        title = f"Numbers Check — {summary.get('status') or 'OK'}"
        notify_body = (
            f"status {summary.get('status')} · "
            f"plate {summary.get('plate')} · "
            f"card ****{last4}"
        )
    else:
        title = "Numbers Check — FAILED"
        err = str(summary.get("error") or "failed")[:120]
        notify_body = f"card ****{last4} · {err}"

    notify(title, notify_body)
    print(f"[check] notify: {title} | {notify_body}", flush=True)

    # Expanding result bubble (detached)
    try:
        from result_bubble import show_bubble_async

        bubble_payload = {
            "ok": bool(summary.get("ok")),
            "status": summary.get("status") or ("OK" if summary.get("ok") else "FAILED"),
            "plate": summary.get("plate"),
            "card_last4": last4,
            "term": summary.get("term") or term,
            "total_time": summary.get("total_time"),
            "timestamp": summary.get("timestamp") or stamp,
            "outcome_reason": summary.get("outcome_reason"),
            "error": summary.get("error"),
            "batch": summary.get("batch"),
            "batch_total": summary.get("batch_total") or n_cards,
            "batch_success": summary.get("batch_success"),
            "batch_fail": summary.get("batch_fail"),
            "batch_results": [
                {
                    "status": r.get("status"),
                    "plate": r.get("plate"),
                    "card_last4": r.get("card_last4"),
                }
                for r in (summary.get("batch_results") or [])
            ],
        }
        show_bubble_async(bubble_payload)
        print("[check] result bubble launched", flush=True)
    except Exception as e:
        print(f"[check] result bubble skipped: {e}", flush=True)

    return 0 if summary.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
