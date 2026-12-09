"""Backend-owned ``?tf=`` resample + EMAs for the nifty/options reports.

The report endpoints accept ``tf=1m|5m|15m`` (default 1m, unchanged):
wider grids serve session-binned (09:15 IST anchored) candles with the
``emas`` block realigned onto them, computed by the existing
``ema_sma_seed`` on resampled closes. ``strength.ema9/ema20`` scalars
stay 1m-based. No network: handlers are called directly with every
Query param explicit, upstream layers monkeypatched.
"""

from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, Query

import api.reports_api.nifty as nifty
from api.reports_api import nifty_verdicts as nv
from api.reports_api import options_report

pytestmark = pytest.mark.unit


def _bars(n, start_min=555, date="2026-10-13", close0=100.0):
    out = []
    for i in range(n):
        hh, mm = divmod(start_min + i, 60)
        c = float(close0 + i)
        out.append({
            "time": f"{date}T{hh:02d}:{mm:02d}:00+05:30",
            "open": c, "high": c + 2, "low": c - 2, "close": c, "volume": 10,
        })
    return out


def _manual_ema(closes, period):
    """SMA-seeded EMA written out independently of the implementation."""
    out = [None] * len(closes)
    if len(closes) < period:
        return out
    k = 2.0 / (period + 1.0)
    e = sum(closes[:period]) / period
    out[period - 1] = e
    for i in range(period, len(closes)):
        e = closes[i] * k + e * (1.0 - k)
        out[i] = e
    return out


class TestResolveReportTf:
    def test_defaults_and_aliases(self):
        assert nv.resolve_report_tf(None) == "1m"
        assert nv.resolve_report_tf("1m") == "1m"
        assert nv.resolve_report_tf("5M") == "5m"
        assert nv.resolve_report_tf(" 15m ") == "15m"

    @pytest.mark.parametrize("tf", ["3m", "60m", "1d", ""])
    def test_unsupported_is_400(self, tf):
        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(tf)
        assert exc.value.status_code == 400

    def test_query_param_object_unwraps_to_default(self):
        # Direct handler calls bypass FastAPI, so the Query(...) Param
        # object itself reaches the resolver: unwrap its .default.
        assert nv.resolve_report_tf(Query(default=None)) == "1m"
        assert nv.resolve_report_tf(Query(default="5m")) == "5m"
        assert nv.resolve_report_tf(Query("15m")) == "15m"
        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(Query(default="3m"))
        assert exc.value.status_code == 400
        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(Query(default=5))
        assert exc.value.status_code == 400
        assert "'5'" in exc.value.detail

    @pytest.mark.parametrize("tf", [5, True, b"5m", [], object()])
    def test_bare_non_str_without_default_is_400(self, tf):
        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(tf)
        assert exc.value.status_code == 400
        assert "unsupported timeframe" in exc.value.detail

    def test_raising_default_is_400(self):
        class _RaisingDefault:
            @property
            def default(self):
                raise RuntimeError("boom")

        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(_RaisingDefault())
        assert exc.value.status_code == 400
        assert "unsupported timeframe" in exc.value.detail

    def test_raising_str_default_is_400(self):
        class _RaisingStr:
            def __str__(self):
                raise RuntimeError("boom")

        class _QueryLike:
            default = _RaisingStr()

        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(_QueryLike())
        assert exc.value.status_code == 400
        assert "unsupported timeframe" in exc.value.detail

    def test_raising_str_and_repr_is_400_unformattable(self):
        class _RaisingBoth:
            def __str__(self):
                raise RuntimeError("boom")

            def __repr__(self):
                raise RuntimeError("boom")

        class _QueryLike:
            default = _RaisingBoth()

        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(_QueryLike())
        assert exc.value.status_code == 400
        assert "<unformattable>" in exc.value.detail

        # A bare object with no usable default reaches _unsupported via
        # the default-access failure; its raising repr must not leak.
        class _RaisingRepr:
            def __repr__(self):
                raise RuntimeError("boom")

        with pytest.raises(HTTPException) as exc:
            nv.resolve_report_tf(_RaisingRepr())
        assert exc.value.status_code == 400
        assert "<unformattable>" in exc.value.detail


class TestResampleCandles:
    def test_15m_bins_anchor_at_session_open(self):
        out = nv.resample_candles(_bars(30), 15)
        assert len(out) == 2
        assert out[0]["time"] == "2026-10-13T09:15:00+05:30"
        assert out[0]["open"] == 100.0 and out[0]["close"] == 114.0
        assert out[0]["high"] == 116.0 and out[0]["low"] == 98.0
        assert out[0]["volume"] == 150
        assert out[1]["time"] == "2026-10-13T09:30:00+05:30"
        assert out[1]["close"] == 129.0

    def test_partial_first_bin_labels_session_open(self):
        # Feed starts 09:17: the first 5m bin is still the 09:15 open bin.
        out = nv.resample_candles(_bars(8, start_min=557), 5)
        assert [b["time"][11:16] for b in out] == ["09:15", "09:20"]
        assert out[0]["open"] == 100.0 and out[0]["close"] == 102.0
        assert out[0]["volume"] == 30

    def test_bins_never_span_days(self):
        bars = _bars(3) + _bars(3, date="2026-10-14")
        out = nv.resample_candles(bars, 15)
        assert [b["time"][:10] for b in out] == ["2026-10-13", "2026-10-14"]

    def test_1m_passthrough_same_dicts(self):
        bars = _bars(5)
        out = nv.resample_candles(bars, 1)
        assert out == bars
        assert all(a is b for a, b in zip(out, bars))

    def test_bin_without_finite_close_is_dropped(self):
        bars = _bars(15)
        for b in bars[5:10]:
            b["close"] = None
        out = nv.resample_candles(bars, 5)
        assert [b["close"] for b in out] == [104.0, 114.0]


class TestBuildEmasBlock:
    def test_5m_emas_match_manual_sma_seed(self):
        bars = _bars(60)  # closes 100..159 -> 12 5m bins
        display, emas = nv.build_emas_block(bars, "5m")
        bin_closes = [104.0 + 5 * k for k in range(12)]
        assert [b["close"] for b in display] == bin_closes
        assert [e["period"] for e in emas] == [9, 20]
        for e in emas:
            assert len(e["data"]) == len(display)
        assert emas[0]["data"] == pytest.approx(_manual_ema(bin_closes, 9))
        assert emas[1]["data"] == [None] * 12  # 12 bins < EMA20 seed

    def test_gap_inside_bin_keeps_bin_close(self):
        bars = _bars(45)
        bars[6]["close"] = None  # inside bin 1; bin close is bar 9's
        display, _ = nv.build_emas_block(bars, "5m")
        assert display[1]["close"] == 109.0

    def test_fully_missing_bin_shifts_seed_over_remaining(self):
        bars = _bars(60)
        for b in bars[10:15]:
            b["close"] = None
        display, emas = nv.build_emas_block(bars, "5m")
        remaining = [104.0, 109.0] + [119.0 + 5 * k for k in range(9)]
        assert [b["close"] for b in display] == remaining
        assert emas[0]["data"] == pytest.approx(_manual_ema(remaining, 9))

    def test_1m_gap_stays_aligned_null(self):
        bars = _bars(25)
        bars[12]["close"] = None
        display, emas = nv.build_emas_block(bars, "1m")
        assert display == bars
        assert emas[0]["data"][12] is None
        valid = [b["close"] for i, b in enumerate(bars) if i != 12]
        assert emas[0]["data"][-1] == pytest.approx(
            _manual_ema(valid, 9)[-1])

    def test_empty_candles_no_emas(self):
        assert nv.build_emas_block([], "5m") == ([], [])


class TestApplyReportTf:
    def _report(self):
        bars = _bars(45)
        return {
            "intraday": bars,
            "candles": list(bars),
            "emas": [{"period": 9, "data": [None] * 45}],
            "strength": {"ema9": 42.0, "ema20": 41.0},
        }

    def test_1m_is_untouched(self):
        report = self._report()
        out = nifty._apply_report_tf(report, "1m")
        assert out is report
        assert "timeframe" not in out

    def test_5m_copies_and_realigns_without_mutating(self):
        report = self._report()
        out = nifty._apply_report_tf(report, "5m")
        assert out["timeframe"] == "5m"
        assert len(out["intraday"]) == 9 and len(out["candles"]) == 9
        assert len(out["emas"][0]["data"]) == 9
        # Verdict scalars stay canonical-1m; cached source unmutated.
        assert out["strength"] == {"ema9": 42.0, "ema20": 41.0}
        assert len(report["intraday"]) == 45 and "timeframe" not in report

    def test_5M_canonicalized_with_candles_no_keyerror(self):
        # Direct call: build_emas_block canonicalizes internally, but the
        # candles indexing/echo must use the canonical value too.
        report = self._report()
        out = nifty._apply_report_tf(report, "5M")
        assert out["timeframe"] == "5m"
        assert len(out["intraday"]) == 9 and len(out["candles"]) == 9
        assert len(out["emas"][0]["data"]) == 9
        assert len(report["intraday"]) == 45
        assert len(report["candles"]) == 45 and "timeframe" not in report

    def test_none_tf_is_untouched_1m(self):
        report = self._report()
        assert nifty._apply_report_tf(report, None) is report
        assert nifty._apply_report_tf(report, "1M") is report


class TestHandlers:
    async def test_nifty_live_tf_unsupported_400(self, monkeypatch):
        monkeypatch.setattr(nifty, "_ensure_tape_task", lambda: None)
        with pytest.raises(HTTPException) as exc:
            await nifty.get_nifty_live(expiry=None, tf="3m")
        assert exc.value.status_code == 400

    async def test_nifty_live_tf5m_transforms_cached_report(self, monkeypatch):
        cached = {
            "intraday": _bars(45), "candles": [], "emas": [],
            "strength": {"ema9": 42.0},
        }
        monkeypatch.setattr(nifty, "_ensure_tape_task", lambda: None)
        monkeypatch.setattr(nifty, "get_cached_live",
                            AsyncMock(return_value=cached))
        out = await nifty.get_nifty_live(expiry=None, tf="5m")
        assert out["timeframe"] == "5m"
        assert len(out["intraday"]) == 9
        assert len(out["emas"][0]["data"]) == 9
        assert out["strength"]["ema9"] == 42.0
        assert len(cached["intraday"]) == 45 and "timeframe" not in cached

    def test_nifty_snapshot_tf_unsupported_400(self):
        with pytest.raises(HTTPException) as exc:
            nifty.get_nifty_report(date="2026-10-13", tf="3m")
        assert exc.value.status_code == 400

    async def test_options_live_tf_unsupported_400(self):
        with pytest.raises(HTTPException) as exc:
            await options_report.get_live_option_report(
                "RELIANCE", expiry="2026-11-26", candles=False, tf="3m")
        assert exc.value.status_code == 400

    def _patch_manual_snapshot(self, monkeypatch, persisted):
        bars = _bars(45)
        report = {"intraday": bars, "candles": [],
                  "emas": [{"period": 9, "data": [None] * 45}],
                  "spot": 144.0,
                  "snapshot_at": "2026-10-13T10:00:00+05:30"}
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")
        monkeypatch.setattr(nifty, "_compute_live",
                            AsyncMock(return_value=dict(report)))
        monkeypatch.setattr(
            nifty, "_build_snapshot_dict",
            lambda rep, date: {**rep, "mode": "snapshot", "date": date})
        monkeypatch.setattr(
            nifty, "write_snapshot",
            lambda date, snap: persisted.update(date=date, snap=snap))
        monkeypatch.setattr(nifty, "_append_snapshot_line", lambda *a: None)
        monkeypatch.setattr(nifty, "_get_cached_sensex",
                            AsyncMock(return_value=None))

    async def test_manual_snapshot_tf15m_projects_response_only(
            self, monkeypatch):
        persisted: dict = {}
        self._patch_manual_snapshot(monkeypatch, persisted)
        out = await nifty.create_nifty_snapshot(
            nifty.NiftySnapshotRequest(date="2026-10-13", tf="15m"))
        assert out["timeframe"] == "15m"
        assert len(out["intraday"]) == 3
        assert len(out["emas"][0]["data"]) == 3
        # Persisted snapshot stays canonical 1m (no echo, full series).
        assert len(persisted["snap"]["intraday"]) == 45
        assert "timeframe" not in persisted["snap"]

    async def test_manual_snapshot_tf_invalid_400_no_compute(
            self, monkeypatch, tmp_path):
        compute = AsyncMock(side_effect=AssertionError("must not compute"))
        monkeypatch.setattr(nifty, "_compute_live", compute)
        writes: list = []
        appends: list = []
        monkeypatch.setattr(
            nifty, "write_snapshot", lambda *a: writes.append(a))
        monkeypatch.setattr(
            nifty, "_append_snapshot_line", lambda *a: appends.append(a))
        archive_dir = tmp_path / "archive"
        monkeypatch.setattr(nifty, "SNAPSHOT_ARCHIVE_DIR", archive_dir)
        with pytest.raises(HTTPException) as exc:
            await nifty.create_nifty_snapshot(
                nifty.NiftySnapshotRequest(date="2026-10-13", tf="3m"))
        assert exc.value.status_code == 400
        compute.assert_not_called()
        # Validation precedes every persist path: no snapshot write, no
        # archive dir/file (the archive branch mkdirs before writing),
        # and no replay-log line.
        assert writes == [] and appends == []
        assert not archive_dir.exists()

    async def test_manual_snapshot_default_tf_unchanged(self, monkeypatch):
        persisted: dict = {}
        self._patch_manual_snapshot(monkeypatch, persisted)
        out = await nifty.create_nifty_snapshot(
            nifty.NiftySnapshotRequest(date="2026-10-13"))
        assert "timeframe" not in out
        assert len(out["intraday"]) == 45
        assert out is persisted["snap"]


class TestOptionsBuildEmas:
    def test_default_1m_unchanged(self):
        bars = _bars(25)
        closes = [b["close"] for b in bars]
        assert options_report.build_emas(bars)[0]["data"] == nv.ema_series(
            closes, 9)

    def test_5m_aligned_to_resampled_grid(self):
        bars = _bars(45)
        emas = options_report.build_emas(bars, "5m")
        bin_closes = [104.0 + 5 * k for k in range(9)]
        assert [e["period"] for e in emas] == [9, 20]
        assert len(emas[0]["data"]) == 9
        assert emas[0]["data"][-1] == pytest.approx(
            _manual_ema(bin_closes, 9)[-1])

    def test_empty(self):
        assert options_report.build_emas([], "5m") == []
        assert options_report.build_emas(None) == []
