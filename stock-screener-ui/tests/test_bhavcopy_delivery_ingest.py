"""Unit tests for scripts/ingest_bhavcopy_delivery.py (parse + merge only,
no network). Fixture CSV mimics sec_bhavdata_full spacing/quirks."""
import pickle
import sys
from datetime import date
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ingest_bhavcopy_delivery as ingest  # noqa: E402

pytestmark = pytest.mark.unit

FIXTURE = """SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER
RELIANCE, EQ, 14-Dec-2026, 1284.70, 1285.50, 1294.10, 1276.80, 1283.70, 1283.70, 1283.06, 8438357, 108269.56, 147005, 4402295, 52.17
TINYBE, BE, 14-Dec-2026, 46.55, 46.55, 48.69, 46.10, 48.69, 48.32, 47.09, 3969, 1.87, 37, -, -
"""


def test_session_ts_mapping():
    # IST session 2026-12-14 (Mon) -> cache index 2026-12-13 18:30 UTC.
    ts = ingest.session_ts(date(2026, 12, 14))
    assert str(ts) == "2026-12-13 18:30:00+00:00"


def test_parse_handles_spacing_and_dash():
    delivery, closemap = ingest.parse_delivery_csv(FIXTURE.encode())
    ts = ingest.session_ts(date(2026, 12, 14))
    assert delivery["RELIANCE"][ts] == (4402295.0, 52.17)
    qty, per = delivery["TINYBE"][ts]
    assert qty != qty and per != per  # NaN for '-' entries
    assert closemap["RELIANCE"][ts] == 1283.70


def _write_frame(cache_dir: Path, symbol: str) -> Path:
    idx = pd.DatetimeIndex(
        [ingest.session_ts(date(2026, 12, 11)), ingest.session_ts(date(2026, 12, 14))],
        name="datetime",
    )
    frame = pd.DataFrame(
        {
            "open": [1274.0, 1285.5],
            "high": [1291.0, 1294.1],
            "low": [1269.0, 1276.8],
            "close": [1284.7, 1283.7],
            "volume": [13572546.0, 8438357.0],
            "oi": [0.0, 0.0],
        },
        index=idx,
    )
    path = cache_dir / f"{symbol}.lb500.v3.pkl"
    with open(path, "wb") as fh:
        pickle.dump(frame, fh)
    return path


def test_merge_delivery_writes_columns(tmp_path):
    path = _write_frame(tmp_path, "RELIANCE")
    delivery, closemap = ingest.parse_delivery_csv(FIXTURE.encode())
    stats = ingest.merge_delivery(tmp_path, delivery, closemap)
    assert stats["files_written"] == 1
    assert stats["rows_matched"] == 1  # only Dec-14 in fixture; Dec-11 row untouched
    assert stats["symbols_missing_file"] == 1  # TINYBE has no cache file
    assert stats["close_mismatch"] == 0
    out = pickle.load(open(path, "rb"))
    ts = ingest.session_ts(date(2026, 12, 14))
    assert out.at[ts, "deliv_qty"] == 4402295.0
    assert out.at[ts, "deliv_per"] == 52.17
    # Pre-existing Dec-11 row: columns exist, value NaN (not in fixture).
    ts11 = ingest.session_ts(date(2026, 12, 11))
    assert out.at[ts11, "deliv_qty"] != out.at[ts11, "deliv_qty"]


def test_target_files_skips_dated_pins(tmp_path):
    _write_frame(tmp_path, "RELIANCE")
    (tmp_path / "RELIANCE.2026-11-16.lb500.v3.pkl").write_bytes(b"x")
    (tmp_path / "TCS.v3.pkl").write_bytes(b"x")
    files = ingest.target_files(tmp_path)
    assert list(files) == ["RELIANCE"]


if __name__ == "__main__":
    pytest.main([__file__, "-q"])
