#!/usr/bin/env python3
"""
Boat HIN (Hull Identification Number) Generator

A HIN is a 12-character alphanumeric code that uniquely identifies a boat.
Format: AAA-SSSSS-MMYY
  - First 3 characters: Manufacturer's Identification Code (MIC)
  - Next 5 characters: Hull serial number
  - Last 4 characters: Month and year of certification (MMYY)

Reference: 16 CFR Part 33 / 33 CFR Part 181 (US Coast Guard regulations)
"""

import argparse
import json
import random
import string
from datetime import datetime
from typing import Optional, Tuple

 
class HINGenerator:
    """Generator / validator for Boat Hull Identification Numbers (HINs)."""

    def __init__(self):
        self._us_state_codes = {
            'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
            'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
            'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
            'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
            'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
        }

        # Sample of manufacturer codes (real MICs are assigned by the USCG)
        self._known_micros = {
            'BBM': 'Bayliner',
            'CRJ': 'Crestliner',
            'DFS': 'Chaparral',
            'LWB': 'Lund',
            'MLB': 'Mastercraft',
            'MLC': 'Malibu',
            'SUN': 'Sunfish',
            'UWS': 'Uniflite',
            'WCL': 'Walker Bay',
        }

    def generate_micro(self, custom: Optional[str] = None,
                       use_state: bool = False,
                       state: Optional[str] = None) -> str:
        """Generate a 3-character Manufacturer's Identification Code (MIC)."""
        if custom:
            if len(custom) != 3:
                raise ValueError("Custom MIC must be exactly 3 characters")
            if not custom.isupper() or not custom.isalpha():
                raise ValueError("Custom MIC must be 3 uppercase letters")
            return custom

        if use_state and state:
            state = state.upper()
            if state not in self._us_state_codes:
                raise ValueError(f"Invalid state code: {state}")
            return state + random.choice(string.ascii_uppercase)

        if use_state:
            state = random.choice(list(self._us_state_codes))
            return state + random.choice(string.ascii_uppercase)

        return ''.join(random.choice(string.ascii_uppercase) for _ in range(3))

    def generate_serial(self, length: int = 5,
                        prefix: Optional[str] = None,
                        numeric: bool = False) -> str:
        """Generate the serial-number portion of the HIN."""
        chars = string.digits if numeric else string.ascii_uppercase + string.digits
        serial = ''.join(random.choice(chars) for _ in range(length))
        if prefix:
            prefix = prefix.upper()[:length]
            serial = prefix + serial[len(prefix):]
        return serial[:length]

    def generate_date_code(self, month: Optional[int] = None,
                           year: Optional[int] = None) -> str:
        """Generate the 4-character date code (MMYY format)."""
        if month is None:
            month = random.randint(1, 12)
        elif not 1 <= month <= 12:
            raise ValueError("Month must be between 1 and 12")

        if year is None:
            current_year = datetime.now().year % 100
            year = random.randint(max(0, current_year - 5), 99)
        elif not 0 <= year <= 99:
            raise ValueError("Year must be between 0 and 99")

        return f"{month:02d}{year:02d}"

    def generate_hin(self,
                     mic: Optional[str] = None,
                     serial: Optional[str] = None,
                     date_code: Optional[str] = None,
                     use_state: bool = False,
                     state: Optional[str] = None,
                     month: Optional[int] = None,
                     year: Optional[int] = None,
                     serial_length: int = 5) -> str:
        """Generate a complete 12-character HIN."""
        if mic:
            if len(mic) != 3:
                raise ValueError("MIC must be exactly 3 characters")
            generated_mic = mic.upper()
        else:
            generated_mic = self.generate_micro(use_state=use_state, state=state)

        if serial:
            if len(serial) != serial_length:
                raise ValueError(f"Serial must be exactly {serial_length} characters")
            generated_serial = serial.upper()
        else:
            generated_serial = self.generate_serial(length=serial_length)

        if date_code:
            if len(date_code) != 4:
                raise ValueError("Date code must be exactly 4 characters")
            generated_date = date_code
        else:
            generated_date = self.generate_date_code(month=month, year=year)

        hin = generated_mic + generated_serial + generated_date
        if len(hin) != 12:
            raise ValueError(f"Generated HIN has invalid length: {len(hin)}")

        return hin

    def validate_hin(self, hin: str) -> Tuple[bool, Optional[str]]:
        """Validate a HIN string. Returns (is_valid, error_message)."""
        if not hin:
            return False, "HIN cannot be empty"
        if len(hin) != 12:
            return False, f"HIN must be exactly 12 characters, got {len(hin)}"

        mic = hin[:3]
        if not mic.isalpha() or not mic.isupper():
            return False, f"MIC must be 3 uppercase letters, got '{mic}'"

        serial = hin[3:8]
        if not serial.isalnum():
            return False, f"Serial number must be alphanumeric, got '{serial}'"

        date_code = hin[8:]
        if not date_code.isdigit():
            return False, f"Date code must be 4 digits, got '{date_code}'"

        try:
            month = int(date_code[:2])
            year = int(date_code[2:])
            if not 1 <= month <= 12:
                return False, f"Invalid month in date code: {month}"
            if year < 0 or year > 99:
                return False, f"Invalid year in date code: {year}"
        except ValueError:
            return False, "Date code contains invalid digits"

        return True, None

    def parse_hin(self, hin: str) -> Optional[dict]:
        """Parse a valid HIN into its components. Returns None if invalid."""
        valid, _ = self.validate_hin(hin)
        if not valid:
            return None

        return {
            'hin': hin,
            'mic': hin[:3],
            'serial': hin[3:8],
            'month': int(hin[8:10]),
            'year': int(hin[10:12]),
        }

    def generate_multiple(self, count: int, **kwargs) -> list:
        """Generate multiple HINs."""
        return [self.generate_hin(**kwargs) for _ in range(count)]

    def get_known_micros(self) -> dict:
        """Return a copy of known manufacturer codes."""
        return dict(self._known_micros)


def main():
    """CLI interface for the HIN generator."""
    parser = argparse.ArgumentParser(
        description='Generate, validate, and parse Boat Hull Identification Numbers (HINs)',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Generate a random HIN
  python hin_generator.py

  # Generate HIN with custom MIC
  python hin_generator.py --mic ABC

  # Generate 10 HINs
  python hin_generator.py --count 10

  # Generate HIN for a specific date (March 2023)
  python hin_generator.py --month 3 --year 23

  # Validate a HIN
  python hin_generator.py --validate ABC123450125

  # Parse a HIN into components
  python hin_generator.py --parse ABC123450125

  # Output as JSON
  python hin_generator.py --json

  # List known manufacturer codes
  python hin_generator.py --list-micros
        """
    )

    parser.add_argument('--mic', type=str, help='Custom Manufacturer Code (3 letters)')
    parser.add_argument('--serial', type=str, help='Custom serial number (5 chars)')
    parser.add_argument('--date-code', type=str, help='Custom date code (MMYY format)')
    parser.add_argument('--state', type=str, help='State abbreviation for MIC generation')
    parser.add_argument('--use-state', action='store_true', help='Use random state for MIC')
    parser.add_argument('--month', type=int, help='Manufacture month (1-12)')
    parser.add_argument('--year', type=int, help='Manufacture year (2-digit)')
    parser.add_argument('--serial-length', type=int, default=5, help='Serial number length')
    parser.add_argument('--count', type=int, default=1, help='Number of HINs to generate')
    parser.add_argument('--validate', type=str, help='Validate a HIN string')
    parser.add_argument('--parse', type=str, help='Parse a HIN into components')
    parser.add_argument('--list-micros', action='store_true', help='List known manufacturer codes')
    parser.add_argument('--json', action='store_true', help='Output in JSON format')

    args = parser.parse_args()
    generator = HINGenerator()

    if args.list_micros:
        if args.json:
            print(json.dumps(generator.get_known_micros(), indent=2))
        else:
            print("Known Manufacturer Identification Codes (MIC):")
            print("-" * 40)
            for code, name in sorted(generator.get_known_micros().items()):
                print(f"  {code} - {name}")
        return

    if args.validate:
        valid, error = generator.validate_hin(args.validate)
        if args.json:
            print(json.dumps({'hin': args.validate, 'valid': valid, 'error': error}, indent=2))
        else:
            if valid:
                print(f"VALID HIN: {args.validate}")
                parsed = generator.parse_hin(args.validate)
                if parsed:
                    print(f"  MIC: {parsed['mic']}")
                    print(f"  Serial: {parsed['serial']}")
                    print(f"  Manufactured: {parsed['month']:02d}/{parsed['year']:02d}")
            else:
                print(f"INVALID HIN: {args.validate}")
                print(f"  Error: {error}")
        return

    if args.parse:
        parsed = generator.parse_hin(args.parse)
        if args.json:
            print(json.dumps(parsed if parsed else {'error': 'Invalid HIN'}, indent=2))
        else:
            if parsed:
                print(f"HIN: {args.parse}")
                print(f"  MIC: {parsed['mic']}")
                print(f"  Serial: {parsed['serial']}")
                print(f"  Manufactured: Month {parsed['month']:02d}, Year {parsed['year']:02d}")
            else:
                print(f"Invalid HIN: {args.parse}")
        return

    # When generating HINs, auto-enable use_state if state is provided
    use_state = args.use_state or bool(args.state)
    
    hin_list = generator.generate_multiple(
        count=args.count,
        mic=args.mic,
        serial=args.serial,
        date_code=args.date_code,
        use_state=use_state,
        state=args.state,
        month=args.month,
        year=args.year,
        serial_length=args.serial_length
    )

    if args.json:
        result = []
        for hin in hin_list:
            parsed = generator.parse_hin(hin)
            result.append({
                'hin': hin,
                'mic': parsed['mic'],
                'serial': parsed['serial'],
                'manufactured': f"{parsed['month']:02d}/{parsed['year']:02d}"
            })
        print(json.dumps(result, indent=2))
    else:
        for i, hin in enumerate(hin_list, 1):
            parsed = generator.parse_hin(hin)
            print(f"HIN #{i}: {hin}")
            print(f"  MIC: {parsed['mic']}")
            print(f"  Serial: {parsed['serial']}")
            print(f"  Manufactured: {parsed['month']:02d}/{parsed['year']:02d}")
            print()


if __name__ == '__main__':
    main()
