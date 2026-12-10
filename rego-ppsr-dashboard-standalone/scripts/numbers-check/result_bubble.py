#!/usr/bin/env python3
"""
Expanding result bubble for Numbers Check — HTML widget (no tkinter).

Writes a self-contained HTML file and opens it in a small browser window.
Works with Homebrew/system Python that lack _tkinter.

Usage:
  python3 result_bubble.py --demo
  python3 result_bubble.py --file /path/to/result.json

Env:
  CHECK_BUBBLE=0     disable
  CHECK_BUBBLE_OPEN=1  open browser (default 1)
"""
from __future__ import annotations

import argparse
import html
import json
import os
import subprocess
import sys
import webbrowser
from pathlib import Path
from typing import Any, Dict

TOOL_DIR = Path(__file__).resolve().parent
DEFAULT_OUT = Path(os.environ.get("TMPDIR", "/tmp")) / "numbers_check_result_bubble.html"


def status_color(status: str, ok: bool) -> str:
    s = (status or "").upper()
    if not ok or s in ("FAILED", "FAIL", "ERROR", "TIMEOUT"):
        return "#fb7185"
    if s in ("SUCCESS", "OK", "LIVE"):
        return "#34d399"
    if s in ("NO_PAYMENT_REQUIRED", "SKIP", "WARN"):
        return "#fbbf24"
    return "#22d3ee"


def status_glyph(status: str, ok: bool) -> str:
    s = (status or "").upper()
    if not ok or s in ("FAILED", "FAIL", "ERROR", "TIMEOUT"):
        return "!"
    if s in ("SUCCESS", "OK", "LIVE"):
        return "✓"
    if s in ("NO_PAYMENT_REQUIRED",):
        return "–"
    return "?"


def _esc(s: Any) -> str:
    return html.escape("" if s is None else str(s), quote=True)


def render_html(payload: Dict[str, Any]) -> str:
    ok = bool(payload.get("ok", True))
    status = str(payload.get("status") or ("OK" if ok else "FAILED"))
    color = status_color(status, ok)
    glyph = status_glyph(status, ok)
    batch = bool(payload.get("batch")) and (payload.get("batch_total") or 0) > 1

    rows_html = []
    if batch:
        rows_html.append(
            f'<div class="row"><span class="k">Batch</span>'
            f'<span class="v">{_esc(payload.get("batch_success", 0))}/'
            f'{_esc(payload.get("batch_total"))} good</span></div>'
        )
        rows_html.append(
            f'<div class="row"><span class="k">Fail</span>'
            f'<span class="v">{_esc(payload.get("batch_fail", 0))}</span></div>'
        )
        for r in (payload.get("batch_results") or [])[:12]:
            rows_html.append(
                f'<div class="row"><span class="k">·</span>'
                f'<span class="v mono">****{_esc(r.get("card_last4") or "????")} '
                f'{_esc(r.get("plate") or "—")} → {_esc(r.get("status") or "?")}</span></div>'
            )
    else:
        for k, v in (
            ("Plate", payload.get("plate") or "—"),
            ("Card", f"****{payload.get('card_last4') or '????'}"),
            (
                "Term",
                f"{payload.get('term')} months" if payload.get("term") else "—",
            ),
            ("Time", payload.get("total_time") or "—"),
            ("When", str(payload.get("timestamp") or "—")[:19].replace("T", " ")),
        ):
            mono = " mono" if k in ("Plate", "Card") else ""
            rows_html.append(
                f'<div class="row"><span class="k">{_esc(k)}</span>'
                f'<span class="v{mono}">{_esc(v)}</span></div>'
            )

    detail = payload.get("outcome_reason") or payload.get("error") or ""
    if detail:
        rows_html.append(
            f'<div class="row"><span class="k">Detail</span>'
            f'<span class="v">{_esc(str(detail)[:160])}</span></div>'
        )

    rows = "\n".join(rows_html)
    title = "Check batch" if batch else "Check result"

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Check — {_esc(status)}</title>
<style>
  :root {{
    --bg: #0a0e17;
    --elev: #0f1520;
    --border: #1e293b;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: {color};
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{
    background: transparent;
    font-family: "Helvetica Neue", Inter, system-ui, sans-serif;
    color: var(--text);
    overflow: hidden;
  }}
  body {{
    min-height: 100vh;
    display: flex;
    align-items: flex-end;
    justify-content: flex-end;
    padding: 20px;
  }}
  .wrap {{
    position: relative;
    width: 56px;
    height: 56px;
    transition: width .28s cubic-bezier(.16,1,.3,1), height .28s cubic-bezier(.16,1,.3,1);
  }}
  .wrap.open {{
    width: min(340px, 92vw);
    height: auto;
    min-height: 200px;
  }}
  .bubble {{
    background: var(--elev);
    border: 2px solid var(--accent);
    border-radius: 28px;
    box-shadow: 0 12px 40px rgba(0,0,0,.55), 0 0 24px color-mix(in srgb, var(--accent) 25%, transparent);
    overflow: hidden;
    width: 100%;
    height: 100%;
    min-height: 56px;
    cursor: pointer;
    user-select: none;
  }}
  .wrap.open .bubble {{
    border-radius: 16px;
    cursor: default;
    min-height: 200px;
  }}
  .collapsed {{
    display: flex;
    align-items: center;
    justify-content: center;
    width: 56px;
    height: 56px;
    font-size: 22px;
    font-weight: 700;
    color: var(--accent);
  }}
  .wrap.open .collapsed {{ display: none; }}
  .expanded {{
    display: none;
    padding: 14px 16px 16px;
  }}
  .wrap.open .expanded {{ display: block; }}
  .hdr {{
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }}
  .hdr .label {{
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .06em;
    text-transform: uppercase;
    color: var(--muted);
  }}
  .hdr .acts button {{
    background: transparent;
    border: none;
    color: var(--muted);
    font-size: 16px;
    cursor: pointer;
    padding: 2px 6px;
    line-height: 1;
  }}
  .hdr .acts button:hover {{ color: var(--text); }}
  .badge {{
    display: inline-block;
    background: var(--accent);
    color: #0a0e17;
    font-weight: 700;
    font-size: 13px;
    padding: 4px 10px;
    border-radius: 8px;
    margin-bottom: 12px;
  }}
  .row {{
    display: flex;
    gap: 10px;
    padding: 3px 0;
    font-size: 13px;
  }}
  .k {{
    width: 52px;
    flex-shrink: 0;
    color: var(--muted);
    font-size: 11px;
    padding-top: 2px;
  }}
  .v {{ color: var(--text); word-break: break-word; }}
  .mono {{ font-family: "JetBrains Mono", ui-monospace, Menlo, monospace; font-size: 12px; }}
  .hint {{
    margin-top: 12px;
    font-size: 10px;
    color: var(--muted);
  }}
</style>
</head>
<body>
  <div class="wrap open" id="wrap" title="Click pill to expand/collapse">
    <div class="bubble" id="bubble">
      <div class="collapsed" id="collapsed">{_esc(glyph)}</div>
      <div class="expanded" id="expanded">
        <div class="hdr">
          <span class="label">{_esc(title)}</span>
          <span class="acts">
            <button type="button" id="btnMin" title="Collapse">–</button>
            <button type="button" id="btnClose" title="Close">✕</button>
          </span>
        </div>
        <div class="badge">{_esc(status)}</div>
        {rows}
        <div class="hint">– collapse · ✕ close · click badge area to toggle</div>
      </div>
    </div>
  </div>
<script>
(function () {{
  const wrap = document.getElementById('wrap');
  const collapsed = document.getElementById('collapsed');
  const btnMin = document.getElementById('btnMin');
  const btnClose = document.getElementById('btnClose');
  function collapse() {{ wrap.classList.remove('open'); }}
  function expand() {{ wrap.classList.add('open'); }}
  function toggle() {{ wrap.classList.toggle('open'); }}
  collapsed.addEventListener('click', function (e) {{ e.stopPropagation(); expand(); }});
  btnMin.addEventListener('click', function (e) {{ e.stopPropagation(); collapse(); }});
  btnClose.addEventListener('click', function (e) {{
    e.stopPropagation();
    try {{ window.close(); }} catch (_) {{}}
    document.body.innerHTML = '';
  }});
  // Start expanded; optional auto-collapse after 12s
  expand();
  setTimeout(function () {{
    // keep expanded — user can collapse
  }}, 0);
}})();
</script>
</body>
</html>
"""


def write_bubble(payload: Dict[str, Any], out_path: Path | None = None) -> Path:
    path = out_path or DEFAULT_OUT
    path = Path(path)
    path.write_text(render_html(payload), encoding="utf-8")
    return path


def open_bubble(path: Path) -> None:
    if os.environ.get("CHECK_BUBBLE_OPEN", "1").lower() in ("0", "false", "no", "off"):
        return
    uri = path.resolve().as_uri()

    # Prefer a small app-window if Chrome/Chromium/Edge/Brave/Arc available
    app_bins = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Arc.app/Contents/MacOS/Arc",
    ]
    for bin_path in app_bins:
        if Path(bin_path).exists():
            try:
                subprocess.Popen(
                    [
                        bin_path,
                        f"--app={uri}",
                        "--window-size=400,480",
                        "--window-position=1400,600",
                        "--new-window",
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
                return
            except Exception:
                continue

    # Fallback: default browser / open
    try:
        subprocess.Popen(
            ["open", str(path)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        webbrowser.open(uri)


def show_bubble(payload: Dict[str, Any], out_path: Path | None = None) -> Path:
    if os.environ.get("CHECK_BUBBLE", "1").lower() in ("0", "false", "no", "off"):
        return DEFAULT_OUT
    path = write_bubble(payload, out_path)
    open_bubble(path)
    return path


def show_bubble_async(payload: Dict[str, Any]) -> None:
    """Same as show_bubble — HTML open is already non-blocking."""
    show_bubble(payload)


def load_payload(args: argparse.Namespace) -> Dict[str, Any]:
    if args.demo:
        return {
            "ok": True,
            "status": "SUCCESS",
            "plate": "1ABC123",
            "card_last4": "4245",
            "term": 3,
            "total_time": "12.4s",
            "timestamp": "2026-08-06T12:00:00",
            "outcome_reason": "Demo result — expand/collapse works",
        }
    if args.file:
        data = json.loads(Path(args.file).read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise SystemExit("result file must be a JSON object")
        return data
    return {
        "ok": True if args.ok is None else args.ok,
        "status": args.status or "OK",
        "plate": args.plate,
        "card_last4": args.card_last4,
        "term": args.term,
        "total_time": args.time,
        "timestamp": args.when,
        "outcome_reason": args.reason,
        "error": args.error,
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="HTML expanding Check result bubble")
    p.add_argument("--file", help="JSON result payload path")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--status")
    p.add_argument("--plate")
    p.add_argument("--card-last4")
    p.add_argument("--term", type=int)
    p.add_argument("--time")
    p.add_argument("--when")
    p.add_argument("--reason")
    p.add_argument("--error")
    p.add_argument("--ok", type=lambda s: s.lower() in ("1", "true", "yes"), default=None)
    p.add_argument("--out", help="Write HTML path")
    p.add_argument("--no-open", action="store_true")
    args = p.parse_args(argv)
    if args.no_open:
        os.environ["CHECK_BUBBLE_OPEN"] = "0"
    payload = load_payload(args)
    path = show_bubble(payload, Path(args.out) if args.out else None)
    print(f"[bubble] {path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
