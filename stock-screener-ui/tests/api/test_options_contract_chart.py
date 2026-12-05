"""``GET /api/options/contract-chart`` — one contract's premium candles.

The premium series comes from real chain prints only: DB snapshots first,
then the recorded 10-second chain (``chain10s``). No Upstox contract-candle
call may feed this chart, so the autouse fixture makes the token/candle seam
fail loudly and empties the snapshot provider unless a test wires its own.
"""

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import options_contract_chart as occ  # noqa: E402
from options_paper.replay_data import FileChainProvider as _RealFileChainProvider  # noqa: E402

CONTRACT = "NSE_FO|42750"
UNDERLYING = "NIFTY"
EXPIRY = "2026-12-08"
STRIKE = 25700.0

IDENTITY = {"underlying": UNDERLYING, "expiry": EXPIRY, "strike": STRIKE, "side": "CE"}


def _forbid_upstox(*_args, **_kwargs):
    raise AssertionError("contract chart must not call the Upstox candle path")


class _EmptySnapshotProvider:
    def premium_candles(self, *args, **kwargs):
        return []


@pytest.fixture(autouse=True)
def _reset_module_state(monkeypatch, tmp_path):
    # Saturday 2026-12-05: the market is closed, so ``days=1`` must still
    # reach the latest recorded session (Fri 2026-12-04) instead of today.
    fixed = datetime(2026, 12, 5, 11, 0, tzinfo=occ.config.IST)
    monkeypatch.setattr(occ, "_now", lambda: fixed)
    monkeypatch.setattr(occ, "_session_open", lambda: False)
    monkeypatch.setattr(occ, "get_upstox_token", _forbid_upstox)
    monkeypatch.setattr(occ, "_fetch_candles", _forbid_upstox)
    monkeypatch.setattr(occ, "SnapshotChainProvider", _EmptySnapshotProvider)
    monkeypatch.setattr(
        occ, "FileChainProvider", lambda root=None: _RealFileChainProvider(root=tmp_path)
    )
    occ._cache.clear()
    occ._locks.clear()
    yield
    occ._cache.clear()
    occ._locks.clear()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(occ.router)
    return TestClient(app)


def _get(client, **params):
    merged = {"instrument_key": CONTRACT, **IDENTITY}
    merged.update(params)
    return client.get("/api/options/contract-chart", params=merged)


def _write_tape(root: Path, symbol: str, day: str, frames, *, expiry: str = EXPIRY, strike: float = STRIKE):
    """Write one recorded-chain file; ``frames`` are ``(offset_seconds, ce, pe)``."""
    path = root / "options_chain10s" / symbol / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    start = datetime.fromisoformat(f"{day}T09:15:00+05:30")
    rows = []
    for offset, ce, pe in frames:
        rows.append(
            {
                "t": (start + timedelta(seconds=offset)).isoformat(),
                "spot": 25600.0,
                "expiry": expiry,
                "rows": [[strike, ce, 1000.0, 10.0, pe, 2000.0, 20.0]],
            }
        )
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    return path


def _minute_frames(prices, *, start_minute=0):
    return [(i * 60 + start_minute * 60, float(p), 100.0) for i, p in enumerate(prices)]


class TestRecordedChain:
    def test_tape_fallback_returns_real_ohlc_with_chain10s_source(self, client, tmp_path):
        # Four prints inside the 09:15 minute: a real wick, not a line's close.
        _write_tape(
            tmp_path,
            "NIFTY",
            "2026-12-04",
            [(0, 175.4, 167.05), (10, 180.0, 160.0), (20, 170.0, 170.0), (30, 172.5, 165.0)],
        )
        response = _get(client, days=1)
        body = response.json()

        assert response.status_code == 200
        assert body["source"] == "chain10s"
        assert body["empty_reason"] is None
        assert body["candles"] == [
            {
                "t": "2026-12-04T09:15:00+05:30",
                "o": 175.4,
                "h": 180.0,
                "l": 170.0,
                "c": 172.5,
                "v": 0,
                "oi": None,
            }
        ]

    def test_no_tape_returns_honest_no_chain_data(self, client):
        response = _get(client, days=1)
        body = response.json()

        assert response.status_code == 200
        assert body["candles"] == []
        assert body["empty_reason"] == "no_chain_data"
        assert body["source"] == "chain10s"

    def test_missing_identity_is_empty_not_a_substitute_series(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])
        response = client.get(
            "/api/options/contract-chart", params={"instrument_key": CONTRACT, "days": 1}
        )
        body = response.json()

        assert response.status_code == 200
        assert body["candles"] == []
        assert body["empty_reason"] == "no_chain_data"

    def test_unpriced_frames_open_no_bar(self, client, tmp_path):
        _write_tape(
            tmp_path,
            "NIFTY",
            "2026-12-04",
            [(0, None, 167.05), (60, 150.0, 160.0)],
        )
        body = _get(client, days=1).json()

        assert [c["t"] for c in body["candles"]] == ["2026-12-04T09:16:00+05:30"]
        assert body["candles"][0]["c"] == 150.0


class TestIntervalAggregation:
    @pytest.mark.parametrize(
        ("interval", "expected_starts"),
        [
            ("1m", [f"2026-12-04T09:{m:02d}:00+05:30" for m in range(15, 30)]),
            (
                "5m",
                [
                    "2026-12-04T09:15:00+05:30",
                    "2026-12-04T09:20:00+05:30",
                    "2026-12-04T09:25:00+05:30",
                ],
            ),
            ("15m", ["2026-12-04T09:15:00+05:30"]),
        ],
    )
    def test_interval_buckets_real_prints(self, client, tmp_path, interval, expected_starts):
        prices = [10, 12, 11, 13, 14, 15, 9, 16, 17, 12, 18, 11, 19, 20, 13]
        _write_tape(tmp_path, "NIFTY", "2026-12-04", _minute_frames(prices))

        body = _get(client, interval=interval, days=1).json()

        assert [c["t"] for c in body["candles"]] == expected_starts
        first = body["candles"][0]
        if interval == "1m":
            assert (first["o"], first["h"], first["l"], first["c"]) == (10.0, 10.0, 10.0, 10.0)
        elif interval == "5m":
            assert (first["o"], first["h"], first["l"], first["c"]) == (10.0, 14.0, 10.0, 14.0)
        else:
            assert (first["o"], first["h"], first["l"], first["c"]) == (10.0, 20.0, 9.0, 13.0)
        assert all(c["v"] == 0 and c["oi"] is None for c in body["candles"])


class TestSessionSelection:
    def test_days_one_on_closed_session_returns_latest_recorded_session(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-03", [(0, 100.0, 90.0)])
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, days=1).json()

        # Today (Sat 2026-12-05) has no tape; the chart shows the latest
        # recorded session only — it never merges the older one at days=1.
        assert [c["t"] for c in body["candles"]] == ["2026-12-04T09:15:00+05:30"]
        assert body["source"] == "chain10s"

    def test_days_two_merges_the_two_latest_sessions_in_order(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-02", [(0, 90.0, 80.0)])
        _write_tape(tmp_path, "NIFTY", "2026-12-03", [(0, 100.0, 90.0)])
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, days=2).json()

        assert [c["t"][:10] for c in body["candles"]] == ["2026-12-03", "2026-12-04"]


class TestSnapshotPriority:
    def test_snapshot_prints_win_over_the_tape(self, client, tmp_path, monkeypatch):
        seen = {}

        class SnapshotProvider:
            def premium_candles(self, underlying, expiry, strike, opt, from_ts, to_ts, interval_min=5):
                seen.update(
                    underlying=underlying,
                    expiry=expiry,
                    strike=strike,
                    opt=opt,
                    interval_min=interval_min,
                )
                t = datetime(2026, 12, 4, 9, 15, tzinfo=occ.config.IST)
                return [{"t": t, "o": 42.0, "h": 45.0, "l": 40.0, "c": 44.0}]

        monkeypatch.setattr(occ, "SnapshotChainProvider", SnapshotProvider)
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, interval="5m", days=1).json()

        assert body["source"] == "snapshot"
        assert body["candles"] == [
            {
                "t": "2026-12-04T09:15:00+05:30",
                "o": 42.0,
                "h": 45.0,
                "l": 40.0,
                "c": 44.0,
                "v": 0,
                "oi": None,
            }
        ]
        assert seen == {
            "underlying": "NIFTY",
            "expiry": EXPIRY,
            "strike": STRIKE,
            "opt": "CE",
            "interval_min": 5,
        }

    def test_snapshot_failure_falls_through_to_the_tape(self, client, tmp_path, monkeypatch):
        class BrokenSnapshotProvider:
            def premium_candles(self, *args, **kwargs):
                raise RuntimeError("snapshot store down")

        monkeypatch.setattr(occ, "SnapshotChainProvider", BrokenSnapshotProvider)
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, days=1).json()

        assert body["source"] == "chain10s"
        assert body["candles"][0]["c"] == 175.4


class TestNoUpstoxPath:
    def test_chart_never_collects_upstox_contract_candles(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, days=1).json()

        # ``_fetch_candles``/token are rigged to raise in the fixture; reaching
        # the tape at all proves the premium path never went near Upstox.
        assert body["candles"]
        assert not hasattr(occ, "_collect")


class TestValidation:
    @pytest.mark.parametrize(
        "instrument_key",
        ["NSE_EQ|INE002A01018", "NSE_FO|106-407", "NSE_FO|", "nse_fo|106407", "NSE_FO|106407/x"],
    )
    def test_non_nse_fo_contract_keys_are_rejected(self, client, instrument_key):
        response = client.get(
            "/api/options/contract-chart",
            params={"instrument_key": instrument_key, **IDENTITY},
        )
        assert response.status_code == 400
        assert response.json()["detail"] == occ.INVALID_INSTRUMENT_KEY_DETAIL

    def test_unknown_interval_is_rejected(self, client):
        response = _get(client, interval="2m")
        assert response.status_code == 400
        assert response.json()["detail"] == occ.INVALID_INTERVAL_DETAIL

    @pytest.mark.parametrize("days", [0, 4, -1])
    def test_days_outside_one_to_three_is_rejected(self, client, days):
        response = _get(client, days=days)
        assert response.status_code == 400
        assert response.json()["detail"] == occ.INVALID_DAYS_DETAIL

    @pytest.mark.parametrize(
        ("overrides", "detail"),
        [
            ({"underlying": "../etc/passwd"}, occ.INVALID_UNDERLYING_DETAIL),
            ({"underlying": "NIFTY/evil"}, occ.INVALID_UNDERLYING_DETAIL),
            ({"expiry": "2026/12/08"}, occ.INVALID_EXPIRY_DETAIL),
            ({"expiry": "2026-13-01"}, occ.INVALID_EXPIRY_DETAIL),
            ({"strike": 0}, occ.INVALID_STRIKE_DETAIL),
            ({"strike": -5}, occ.INVALID_STRIKE_DETAIL),
            ({"side": "CALL"}, occ.INVALID_SIDE_DETAIL),
            ({"side": "XX"}, occ.INVALID_SIDE_DETAIL),
        ],
    )
    def test_invalid_chain_identity_is_rejected(self, client, overrides, detail):
        response = _get(client, **overrides)
        assert response.status_code == 400
        assert response.json()["detail"] == detail

    def test_lowercase_identity_is_normalised(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        body = _get(client, underlying="nifty", side="ce", days=1).json()

        assert body["candles"] and body["candles"][0]["c"] == 175.4


class TestCache:
    def test_second_request_is_served_from_cache_with_its_source(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        first = _get(client, days=1).json()
        second = _get(client, days=1).json()

        assert first["cached"] is False
        assert second["cached"] is True
        assert second["source"] == "chain10s"
        assert second["candles"] == first["candles"]

    def test_cache_is_separated_by_days(self, client, tmp_path):
        _write_tape(tmp_path, "NIFTY", "2026-12-03", [(0, 100.0, 90.0)])
        _write_tape(tmp_path, "NIFTY", "2026-12-04", [(0, 175.4, 167.05)])

        one = _get(client, days=1).json()
        two = _get(client, days=2).json()

        assert one["cached"] is False and two["cached"] is False
        assert [c["t"][:10] for c in one["candles"]] == ["2026-12-04"]
        assert [c["t"][:10] for c in two["candles"]] == ["2026-12-03", "2026-12-04"]

    def test_empty_result_is_cached_honestly(self, client):
        _get(client, days=1)
        body = _get(client, days=1).json()

        assert body["cached"] is True
        assert body["empty_reason"] == "no_chain_data"
        assert body["candles"] == []
