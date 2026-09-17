#!/usr/bin/env python3
"""
Credit Card Data Extractor
Extracts card details from plain text, logs, or unformatted data into standard cc|mm|yy|cvc format.

Usage:
    python extract_cards.py [input_file_or_text]
    python extract_cards.py -i input.txt -o output.txt
    cat input.txt | python extract_cards.py
    python extract_cards.py "4065871317319299|05|2028|739"
"""

import sys
import re
import argparse
from pathlib import Path
from typing import List, Dict, Set


def luhn_checksum(card_number: str) -> bool:
    """Verify card number using the Luhn algorithm."""
    digits = [int(c) for c in card_number if c.isdigit()]
    if not (13 <= len(digits) <= 19):
        return False
    checksum = 0
    reverse_digits = digits[::-1]
    for i, digit in enumerate(reverse_digits):
        if i % 2 == 1:
            digit *= 2
            if digit > 9:
                digit -= 9
        checksum += digit
    return checksum % 10 == 0


def format_month(m: str) -> str:
    """Format month to 2 digits (01-12)."""
    return f"{int(m):02d}"


def format_year(y: str, yyyy: bool = False) -> str:
    """Format year to 2 digits (YY) or 4 digits (YYYY)."""
    y_str = str(y).strip()
    if len(y_str) == 4:
        return y_str if yyyy else y_str[2:]
    elif len(y_str) == 2:
        return f"20{y_str}" if yyyy else y_str
    return y_str


def parse_cards(text: str, yyyy_format: bool = False, luhn_check: bool = True) -> List[Dict[str, str]]:
    """
    Extract credit card information from unstructured or structured text.
    Returns a list of dicts: {'cc': ..., 'mm': ..., 'yy': ..., 'cvc': ..., 'formatted': ...}
    """
    results: List[Dict[str, str]] = []
    seen: Set[str] = set()

    def add_card(cc: str, mm: str, yy: str, cvc: str):
        raw_cc = re.sub(r'\D', '', cc)
        if not (13 <= len(raw_cc) <= 19):
            return
        if luhn_check and not luhn_checksum(raw_cc):
            return
        try:
            mm_int = int(mm)
        except ValueError:
            return
        if not (1 <= mm_int <= 12):
            return
        cvc_str = str(cvc).strip()
        if not (3 <= len(cvc_str) <= 4):
            return
        
        f_mm = format_month(mm)
        f_yy = format_year(yy, yyyy=yyyy_format)
        entry = f"{raw_cc}|{f_mm}|{f_yy}|{cvc_str}"
        if entry not in seen:
            seen.add(entry)
            results.append({
                'cc': raw_cc,
                'mm': f_mm,
                'yy': f_yy,
                'cvc': cvc_str,
                'formatted': entry
            })

    # Strategy 1: Direct delimited patterns (pipe, slash, colon, comma, space, dash)
    # Examples:
    # 4065871317319299|05|28|739
    # 4065871317319299/05/2028/739
    # 4065-8713-1731-9299 05 28 739
    p1 = re.compile(
        r'(?P<cc>(?:\d[ -]*?){13,19})'
        r'[\s/|:,-]+'
        r'(?P<p1>\d{1,4})'
        r'[\s/|:,-]+'
        r'(?P<p2>\d{1,4})'
        r'[\s/|:,-]+'
        r'(?P<cvc>\d{3,4})\b'
    )
    for m in p1.finditer(text):
        p1_val, p2_val = int(m.group('p1')), int(m.group('p2'))
        mm, yy = None, None
        if 1 <= p1_val <= 12 and (len(m.group('p2')) == 2 or len(m.group('p2')) == 4 or p2_val > 12):
            mm, yy = m.group('p1'), m.group('p2')
        elif 1 <= p2_val <= 12 and (len(m.group('p1')) == 2 or len(m.group('p1')) == 4 or p1_val > 12):
            mm, yy = m.group('p2'), m.group('p1')
        elif 1 <= p1_val <= 12:
            mm, yy = m.group('p1'), m.group('p2')

        if mm and yy:
            add_card(m.group('cc'), mm, yy, m.group('cvc'))

    # Strategy 2: Labeled / Worded patterns (e.g. Card: ... Exp: 05/2028 CVV: 739)
    p2 = re.compile(
        r'(?:card|cc|num|number)?\s*[:=]?\s*(?P<cc>(?:\d[ -]*?){13,19})'
        r'.{0,60}?'
        r'(?:exp|date|expiry|expires)?\s*[:=]?\s*(?P<mm>0[1-9]|1[0-2])[\s/|-]+(?P<yy>\d{4}|\d{2})'
        r'.{0,60}?'
        r'(?:cvv|cvc|code|cid|cvv2)?\s*[:=]?\s*(?P<cvc>\d{3,4})\b',
        re.IGNORECASE | re.DOTALL
    )
    for m in p2.finditer(text):
        add_card(m.group('cc'), m.group('mm'), m.group('yy'), m.group('cvc'))

    # Strategy 3: Proximity / Fallback for unformatted prose text
    if not results:
        for cc_match in re.finditer(r'\b(?:\d[ -]*?){13,19}\b', text):
            raw_cc = re.sub(r'\D', '', cc_match.group(0))
            if not (13 <= len(raw_cc) <= 19):
                continue
            if luhn_check and not luhn_checksum(raw_cc):
                continue
            
            start_pos = max(0, cc_match.start() - 20)
            end_pos = min(len(text), cc_match.end() + 120)
            window = text[start_pos:end_pos]
            
            exp_match = re.search(r'\b(0[1-9]|1[0-2])[\s/|-]+(\d{4}|\d{2})\b', window)
            cvc_match = re.search(r'\b\d{3,4}\b', window)
            
            if exp_match and cvc_match:
                mm, yy = exp_match.group(1), exp_match.group(2)
                cvc_val = cvc_match.group(0)
                if cvc_val not in raw_cc and cvc_val != mm and cvc_val != yy:
                    add_card(raw_cc, mm, yy, cvc_val)

    return results


def main():
    parser = argparse.ArgumentParser(description="Extract credit card details (cc|mm|yy|cvc) from text.")
    parser.add_argument("input_text", nargs="?", help="Text or file path to parse. If empty, reads from stdin.")
    parser.add_argument("-i", "--input", help="Path to input text file.")
    parser.add_argument("-o", "--output", help="Path to save output results.")
    parser.add_argument("--yyyy", action="store_true", help="Output 4-digit year (YYYY) instead of 2-digit (YY).")
    parser.add_argument("--no-luhn", action="store_true", help="Disable Luhn checksum validation.")
    parser.add_argument("--json", action="store_true", help="Output in JSON format.")

    args = parser.parse_args()

    content = ""
    luhn_check = not args.no_luhn

    # 1. Determine input content
    if args.input:
        input_path = Path(args.input)
        if input_path.is_file():
            content = input_path.read_text(encoding="utf-8", errors="ignore")
        else:
            sys.stderr.write(f"Error: File not found: {args.input}\n")
            sys.exit(1)
    elif args.input_text:
        input_path = Path(args.input_text)
        if input_path.is_file():
            content = input_path.read_text(encoding="utf-8", errors="ignore")
        else:
            content = args.input_text
    else:
        if not sys.stdin.isatty():
            content = sys.stdin.read()
        else:
            sys.stderr.write("Paste your text below (Press Ctrl+D when finished):\n")
            content = sys.stdin.read()

    if not content.strip():
        sys.stderr.write("No input text provided.\n")
        sys.exit(1)

    # 2. Extract card data
    extracted = parse_cards(content, yyyy_format=args.yyyy, luhn_check=luhn_check)

    # 3. Format output
    if args.json:
        import json
        output_str = json.dumps(extracted, indent=2)
    else:
        output_str = "\n".join(item['formatted'] for item in extracted)

    # 4. Save or display results
    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output_str + ("\n" if output_str else ""), encoding="utf-8")
        sys.stderr.write(f"Successfully extracted {len(extracted)} card(s) -> saved to {args.output}\n")
    else:
        if output_str:
            print(output_str)
        else:
            sys.stderr.write("No valid card numbers found.\n")


if __name__ == "__main__":
    main()
