"""Tests for the forward 1m bar collector (NY-session NQ=F / MNQ=F).

Written before ``scripts/research/vwap_mss_fvg/forward_collect.py`` exists (RED
first). Every test injects a downloader, so ``yfinance.download`` is never called
by this module. The tests pin the data contract, the honest spread disclosure,
no-write-on-empty/error, manifest/W18 schema and the flock+fsync ledger append.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import forward_collect as fc  # noqa: E402
from scripts.research.vwap_mss_fvg import oos_yf  # noqa: E402

pytestmark = pytest.mark.unit


BARS = ("o", "h", "l", "c", "vol", "ticks", "spread_pts")


def _utc(*stamps: str) -> pd.DatetimeIndex:
    return pd.DatetimeIndex([pd.Timestamp(s) for s in stamps], tz="UTC", name="t")


def _contract_frame(index: pd.DatetimeIndex, **overrides: object) -> pd.DataFrame:
    frame = pd.DataFrame(
        {
            "o": np.full(len(index), 100.0),
            "h": np.full(len(index), 101.0),
            "l": np.full(len(index), 99.0),
            "c": np.full(len(index), 100.5),
            "vol": np.arange(1.0, len(index) + 1),
            "ticks": np.ones(len(index)),
            "spread_pts": np.full(len(index), np.nan),
        },
        index=index,
    )
    for col, value in overrides.items():
        frame[col] = value
    return frame[list(BARS)]


def _raw_frame(index: pd.DatetimeIndex, closes: list[float], multi: bool = False) -> pd.DataFrame:
    """Mimic the yfinance payload the imported loader knows how to flatten."""
    data = {
        "Open": [c - 0.5 for c in closes],
        "High": [c + 0.5 for c in closes],
        "Low": [c - 1.0 for c in closes],
        "Close": closes,
        "Volume": [float(i + 1) for i in range(len(closes))],
    }
    frame = pd.DataFrame(data, index=index)
    if multi:
        frame.columns = pd.MultiIndex.from_product(
            [frame.columns, ["MNQ=F"]], names=["Price", "Ticker"]
        )
    return frame


def _downloader_from(frames: dict[str, pd.DataFrame]):
    calls: list[tuple[str, str, str]] = []

    def downloader(symbol: str, start: str, end: str) -> pd.DataFrame:
        calls.append((symbol, start, end))
        return frames[symbol]

    return downloader, calls


def _as_of() -> str:
    return "2026-12-01"


# ---------------------------------------------------------------------------
# loader reuse / window
# ---------------------------------------------------------------------------

@pytest.mark.slow
def test_reuses_oos_yf_loader_by_import_and_fetches_one_recent_chunk(tmp_path):
    assert fc.chunk_windows is oos_yf.chunk_windows
    assert fc.frame_from_yahoo is oos_yf.frame_from_yahoo

    frames = {
        "NQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z"), [20000.0]),
        "MNQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z"), [20001.0]),
    }
    downloader, calls = _downloader_from(frames)
    manifest = fc.collect(
        symbols=["NQ=F", "MNQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    assert calls == [("NQ=F", "2026-11-24", "2026-12-01"), ("MNQ=F", "2026-11-24", "2026-12-01")]
    assert manifest["requested_window"]["chunk_windows"] == [["2026-11-24", "2026-12-01"]]


@pytest.mark.slow
def test_days_above_yahoo_ceiling_are_clamped_and_disclosed(tmp_path):
    frames = {"NQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z"), [20000.0])}
    downloader, calls = _downloader_from(frames)
    manifest = fc.collect(
        symbols=["NQ=F"], days=30, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    window = manifest["requested_window"]
    assert window["days_requested"] == 30
    assert window["days"] == 7
    assert window["clamped_to_ceiling"] is True
    assert window["yahoo_1m_request_ceiling_days"] == 8
    assert calls == [("NQ=F", "2026-11-24", "2026-12-01")]


# ---------------------------------------------------------------------------
# append / dedupe / NaN spread / no fabrication
# ---------------------------------------------------------------------------

@pytest.mark.slow
def test_append_dedupes_by_timestamp_preserves_utc_and_nan_spread(tmp_path):
    old = _contract_frame(_utc("2026-11-24T14:00:00Z", "2026-11-24T14:01:00Z"), c=777.0)
    path = tmp_path / fc.data_file_name("NQ=F")
    old.to_parquet(path)

    new_index = _utc(
        "2026-11-24T14:01:00Z",  # duplicate of existing -> must not overwrite
        "2026-11-24T14:02:00Z",
        "2026-11-24T14:03:00Z",
        "2026-11-24T14:04:00Z",  # invalid OHLC -> dropped by imported loader
    )
    closes = [999.0, 100.5, 101.5, float("nan")]
    frames = {"NQ=F": _raw_frame(new_index, closes)}
    downloader, _ = _downloader_from(frames)

    manifest = fc.collect(
        symbols=["NQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    got = pd.read_parquet(path)
    assert list(got.columns) == list(BARS)
    assert isinstance(got.index, pd.DatetimeIndex)
    assert str(got.index.tz) == "UTC"
    assert got.index.name == "t"
    assert got.index.is_monotonic_increasing
    assert len(got) == 4  # 2 existing + 2 genuinely new, invalid row dropped
    assert got["spread_pts"].isna().all()
    assert got.loc[pd.Timestamp("2026-11-24T14:01:00Z"), "c"] == 777.0  # existing kept
    assert got.loc[pd.Timestamp("2026-11-24T14:02:00Z"), "c"] == 100.5
    assert got.loc[pd.Timestamp("2026-11-24T14:03:00Z"), "c"] == 101.5
    assert manifest["per_symbol"]["NQ=F"]["rows_before"] == 2
    assert manifest["per_symbol"]["NQ=F"]["new_rows"] == 2
    assert manifest["per_symbol"]["NQ=F"]["rows_after"] == 4
    assert manifest["totals"]["new_rows"] == 2


@pytest.mark.slow
def test_spread_source_is_explicitly_not_observed(tmp_path):
    frames = {"NQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z"), [20000.0])}
    downloader, _ = _downloader_from(frames)
    manifest = fc.collect(
        symbols=["NQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    assert manifest["spread_source"] == "not_observed — must be assumed when running backtests"
    assert "frozen" not in json.dumps(manifest["library"]).lower()
    assert manifest["fabrication"]["synthesised_bars"] is False
    assert "must be assumed" in manifest["spread_source"]


@pytest.mark.slow
def test_multiindex_symbol_columns_are_flattened_without_fabrication(tmp_path, monkeypatch):
    import yfinance as yf

    def fake_download(symbol, **kwargs):
        assert symbol == "MNQ=F"
        return _raw_frame(_utc("2026-11-24T14:00:00Z"), [21000.0], multi=True)

    monkeypatch.setattr(yf, "download", fake_download)
    frame = fc.yahoo_downloader("MNQ=F")("2026-11-24", "2026-12-01")
    assert not isinstance(frame.columns, pd.MultiIndex)
    assert list(frame.columns) == ["Open", "High", "Low", "Close", "Volume"]
    assert frame["Close"].iloc[0] == 21000.0

    downloader, _ = _downloader_from({"MNQ=F": frame})
    fc.collect(
        symbols=["MNQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    got = pd.read_parquet(tmp_path / fc.data_file_name("MNQ=F"))
    assert len(got) == 1
    assert got["c"].iloc[0] == 21000.0


# ---------------------------------------------------------------------------
# no-write on empty / error, explicit statuses
# ---------------------------------------------------------------------------

def test_empty_payload_writes_no_file_and_states_zero_new_rows(tmp_path):
    empty = pd.DataFrame()
    downloader, _ = _downloader_from({"NQ=F": empty, "MNQ=F": empty})
    manifest = fc.collect(
        symbols=["NQ=F", "MNQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    assert list(tmp_path.iterdir()) == []
    for symbol in ("NQ=F", "MNQ=F"):
        entry = manifest["per_symbol"][symbol]
        assert entry["status"] == "empty"
        assert entry["new_rows"] == 0
        assert entry["sha256"] is None
    assert manifest["totals"]["new_rows"] == 0
    assert manifest["zero_new_rows"] is True
    assert "zero new rows" in manifest["zero_new_rows_statement"].lower()
    assert manifest["written_files"] == []


@pytest.mark.slow
def test_error_and_429_write_nothing_and_record_explicit_status(tmp_path):
    old = _contract_frame(_utc("2026-11-24T14:00:00Z"))
    path = tmp_path / fc.data_file_name("NQ=F")
    old.to_parquet(path)
    digest_before = hashlib.sha256(path.read_bytes()).hexdigest()

    def downloader(symbol: str, start: str, end: str) -> pd.DataFrame:
        if symbol == "NQ=F":
            raise RuntimeError("HTTP 429 Too Many Requests")
        raise OSError("network unreachable")

    manifest = fc.collect(
        symbols=["NQ=F", "MNQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest_before
    assert not (tmp_path / fc.data_file_name("MNQ=F")).exists()
    assert manifest["per_symbol"]["NQ=F"]["status"] == "rate_limited"
    assert manifest["per_symbol"]["NQ=F"]["rate_limited"] is True
    assert "429" in manifest["per_symbol"]["NQ=F"]["error"]
    assert manifest["per_symbol"]["MNQ=F"]["status"] == "error"
    assert manifest["per_symbol"]["MNQ=F"]["rate_limited"] is False
    assert manifest["totals"]["new_rows"] == 0
    assert manifest["zero_new_rows"] is True
    assert manifest["written_files"] == []


@pytest.mark.slow
def test_manifest_schema_and_sha256_of_written_files(tmp_path):
    frames = {
        "NQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z", "2026-11-24T14:01:00Z"), [20000.0, 20001.0]),
        "MNQ=F": _raw_frame(_utc("2026-11-24T15:00:00Z"), [21000.0]),
    }
    downloader, _ = _downloader_from(frames)
    manifest = fc.collect(
        symbols=["NQ=F", "MNQ=F"], days=7, out_dir=str(tmp_path),
        as_of=_as_of(), downloader=downloader,
    )
    required = {
        "schema", "symbols", "requested_window", "fetched_at_utc", "per_symbol",
        "totals", "zero_new_rows", "zero_new_rows_statement", "written_files",
        "spread_source", "ticks_source", "index", "fabrication", "library",
    }
    assert required <= set(manifest)
    assert pd.Timestamp(manifest["fetched_at_utc"]).tzinfo is not None
    assert manifest["symbols"] == ["NQ=F", "MNQ=F"]
    assert len(manifest["written_files"]) == 2
    for symbol in ("NQ=F", "MNQ=F"):
        entry = manifest["per_symbol"][symbol]
        assert entry["status"] == "ok"
        assert set(("status", "rows_fetched", "rows_before", "rows_after", "new_rows",
                    "date_range", "file", "sha256", "rate_limited")) <= set(entry)
        assert entry["date_range"]["first_utc"] <= entry["date_range"]["last_utc"]
        if symbol == "MNQ=F":
            assert entry["date_range"]["first_utc"] == entry["date_range"]["last_utc"]
        written = tmp_path / fc.data_file_name(symbol)
        assert entry["sha256"] == hashlib.sha256(written.read_bytes()).hexdigest()
        assert entry["file"] == str(written)
    assert manifest["library"]["loader"].startswith("scripts/research/vwap_mss_fvg/oos_yf.py")
    assert manifest["library"]["vendor"] == "Yahoo Finance via yfinance.download"


# ---------------------------------------------------------------------------
# W18 payload + ledger append
# ---------------------------------------------------------------------------

def _manifest_for(frames, tmp_path, as_of=_as_of()):
    downloader, _ = _downloader_from(frames)
    return fc.collect(
        symbols=list(frames), days=7, out_dir=str(tmp_path),
        as_of=as_of, downloader=downloader,
    )


@pytest.mark.slow
def test_w18_keys_and_gate_verdict_pass_only_on_real_rows(tmp_path):
    good = _manifest_for({"NQ=F": _raw_frame(_utc("2026-11-24T14:00:00Z"), [20000.0])}, tmp_path)
    payload = fc.w18_payload(good, artifact=str(tmp_path / "manifest.json"))
    assert set(payload) == {
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note",
        "novelty", "evidence_value",
    }
    assert payload["id"] == "W18"
    assert payload["topic"] == "forward_collect"
    assert payload["variant"] == "NQ=F|MNQ=F"
    assert payload["gate_result"] == "PASS"
    assert set(payload["numbers"]) == {"rows_before", "rows_after", "new_rows", "date_range", "status"}
    assert payload["numbers"]["new_rows"] == 1

    empty = _manifest_for(
        {"NQ=F": pd.DataFrame(), "MNQ=F": pd.DataFrame()}, tmp_path / "empty"
    )
    (tmp_path / "empty").mkdir(exist_ok=True)
    fail = fc.w18_payload(empty, artifact="x")
    assert fail["gate_result"] == "FAIL"
    assert fail["numbers"]["new_rows"] == 0

    def rate_limited(symbol, start, end):
        raise RuntimeError("Yahoo HTTP 429")

    manifest = fc.collect(
        symbols=["NQ=F", "MNQ=F"], days=7, out_dir=str(tmp_path / "blocked"),
        as_of=_as_of(), downloader=rate_limited,
    )
    blocked = fc.w18_payload(manifest, artifact="x")
    assert blocked["gate_result"] == "INSUFFICIENT"
    assert "429" in blocked["note"]


def test_ledger_append_flock_fsync_and_single_row(tmp_path, monkeypatch):
    ledger = tmp_path / "LEDGER.md"
    ledger.write_text("# LEDGER\n\n| W17 | prior row | x | INSUFFICIENT | no data | x | stop |\n")

    flock_calls: list[tuple[object, object]] = []
    fsync_calls: list[int] = []
    monkeypatch.setattr(fc.fcntl, "flock", lambda fd, op: flock_calls.append((fd, op)))
    monkeypatch.setattr(fc.os, "fsync", lambda fd: fsync_calls.append(fd))

    row = ["W18", "forward data collection", "NQ=F|MNQ=F|NY 1m|7d", "INSUFFICIENT",
           "no data", "artifacts", "retry when Yahoo unblocks"]
    fc.append_ledger_row(str(ledger), row)
    text = ledger.read_text()
    assert text.count("| W18 |") == 1
    assert "| W17 |" in text
    assert flock_calls and flock_calls[0][1] == fc.fcntl.LOCK_EX
    assert len(fsync_calls) == 1
    with pytest.raises(ValueError, match="W18"):
        fc.append_ledger_row(str(ledger), row)
    assert ledger.read_text().count("| W18 |") == 1


@pytest.mark.slow
def test_overlapping_prior_oos_window_is_not_usable_evidence(tmp_path):
    manifest = _manifest_for(
        {
            "NQ=F": _raw_frame(
                _utc("2026-11-24T14:00:00Z", "2026-11-27T17:59:00Z"),
                [20000.0, 20001.0],
            )
        },
        tmp_path,
    )
    novelty = manifest["novelty"]
    assert novelty["novelty"] == "OVERLAP_WITH_EXISTING_OOS"
    assert novelty["prior_windows"] == ["W15/W16: 2026-11-06→2026-11-27 ET"]
    assert novelty["unseen_session_count"] == 0
    assert novelty["reason"] == (
        "collector ran 2026-11-29 before the 2026-11-30 US session; "
        "re-downloaded the already-tested Nov 22–27 window"
    )
    assert manifest["evidence_value"] == "NONE — no unseen sessions; do not use as a holdout"

    payload = fc.w18_payload(manifest, artifact="x")
    assert payload["gate_result"] == "PASS"  # infrastructure only
    assert payload["novelty"] == novelty
    assert payload["evidence_value"] == manifest["evidence_value"]
    assert "USABLE" not in payload["evidence_value"]

    unseen = {k: v for k, v in manifest.items() if k not in ("novelty", "evidence_value")}
    unseen["per_symbol"] = {
        "NQ=F": {"date_range": {"first_utc": "2026-12-01 14:00:00+00:00",
                                "last_utc": "2026-12-01 17:00:00+00:00"}}
    }
    fresh = fc.annotate_manifest(unseen)
    assert fresh["novelty"]["novelty"] == "UNSEEN_SESSION_WINDOW"
    assert fresh["evidence_value"].startswith("USABLE")


def test_update_ledger_row_in_place_keeps_one_row_and_fsync(tmp_path, monkeypatch):
    ledger = tmp_path / "LEDGER.md"
    row = ["W18", "forward_collect", "NQ=F + MNQ=F", "PASS", "9,322 rows",
           "artifacts", "old next"]
    ledger.write_text("# LEDGER\n\n| " + " | ".join(row) + " |\n")

    flock_calls: list[tuple[object, object]] = []
    fsync_calls: list[int] = []
    monkeypatch.setattr(fc.fcntl, "flock", lambda fd, op: flock_calls.append((fd, op)))
    monkeypatch.setattr(fc.os, "fsync", lambda fd: fsync_calls.append(fd))

    fc.update_ledger_row(
        str(ledger), "W18",
        {3: "PASS (infrastructure only)", 4: "novelty=OVERLAP unseen=0", 6: "wait for 2026-11-30+"},
    )
    text = ledger.read_text()
    assert text.count("| W18 |") == 1
    assert "| PASS (infrastructure only) |" in text
    assert "wait for 2026-11-30+" in text
    assert flock_calls[0][1] == fc.fcntl.LOCK_EX
    assert len(fsync_calls) == 1
