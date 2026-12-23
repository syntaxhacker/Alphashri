#!/usr/bin/env python3
"""Load instruments from the master JSON files into the instruments table.

The reload is atomic: the table is emptied and refilled inside one
transaction, so API readers see either the old rows or the complete new set
(never the empty gap a DROP/CREATE left), and a parse error or failed insert
rolls the whole thing back. Nothing is touched when no file yields rows.
"""

import sys
import json
from pathlib import Path
from datetime import datetime

sys.path.insert(0, str(Path(__file__).parent.parent))

from db.database import SessionLocal, engine
from db.models import Instrument

INSTRUMENT_FILES = [
    Path(__file__).parent.parent.parent / 'upstox_trader' / 'config_and_utils' / 'nse_instruments.json',
]

BATCH_SIZE = 1000


def parse_date(date_str):
    if not date_str:
        return None
    try:
        return datetime.strptime(date_str, '%Y-%m-%d').date()
    except (TypeError, ValueError):
        return None


def _row(item: dict) -> dict:
    return {
        'instrument_key': item.get('instrument_key', ''),
        'trading_symbol': item.get('trading_symbol', ''),
        'name': item.get('name', item.get('trading_symbol', '')),
        'exchange': item.get('exchange', ''),
        'segment': item.get('segment', ''),
        'lot_size': item.get('lot_size', 1),
        'tick_size': item.get('tick_size', 0),
        'expiry': parse_date(item.get('expiry')) if item.get('expiry') else None,
        'strike_price': item.get('strike_price'),
        'isin': item.get('isin', ''),
    }


def load_instruments(files=None) -> list[dict]:
    """Parse every readable file first; return [] when nothing was found."""
    files = INSTRUMENT_FILES if files is None else files
    rows: list[dict] = []
    for file_path in files:
        if not file_path.exists():
            print(f"File not found: {file_path}")
            continue

        print(f"Loading instruments from {file_path}...")
        file_size_mb = file_path.stat().st_size / (1024 * 1024)
        print(f"File size: {file_size_mb:.2f} MB")

        with open(file_path, 'r') as f:
            data = json.load(f)

        print(f"Found {len(data)} instruments")
        rows.extend(_row(item) for item in data)
        break

    # Skip records without a key: it is the primary key and cannot be stored.
    return [row for row in rows if row['instrument_key']]


def seed() -> int:
    rows = load_instruments()
    if not rows:
        print("No instruments parsed - leaving the existing table untouched.")
        return 1

    Instrument.__table__.create(engine, checkfirst=True)

    db = SessionLocal()
    try:
        with db.begin():
            db.query(Instrument).delete(synchronize_session=False)
            for start in range(0, len(rows), BATCH_SIZE):
                db.bulk_insert_mappings(Instrument, rows[start:start + BATCH_SIZE])
                db.flush()
                print(f"Inserted {min(start + BATCH_SIZE, len(rows))} instruments...")

        count = db.query(Instrument).count()
        print(f"\nTotal instruments in DB: {count}")
    finally:
        db.close()

    print(f"\nSeeding complete! Total: {len(rows)} instruments imported.")
    return 0


if __name__ == "__main__":
    sys.exit(seed())
