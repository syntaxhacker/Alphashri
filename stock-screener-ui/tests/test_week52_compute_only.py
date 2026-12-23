"""Compute-only 52W runner: JSON payload contract and catch-up no-op exit.

These tests never touch the network, the DB or Redis: the Upstox client is
replaced with a stub module, symbol loading and range computation are patched,
and any DB/Redis call is an assertion failure.
"""
import gzip
import json
import sys
from datetime import date, datetime
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config
from scripts import compute_52w_ranges_upstox as batch

pytestmark = pytest.mark.unit

#: Runs before the runner imports it, so no token file / HTTP client is touched.
UPSTOX_MODULE = "upstox_trader.config_and_utils.upstox_api"


class _FakeUpstoxAPI:
    def __init__(self, *args, **kwargs):
        self.args = args
        self.kwargs = kwargs
        self.auth_handler = SimpleNamespace(access_token=None)


class _ExplodingSession:
    def query(self, *args, **kwargs):
        raise AssertionError("compute-only run must not open a DB session")


def _forbid(name):
    def _fail(*args, **kwargs):
        raise AssertionError(f"compute-only run must not call {name}")

    return _fail


@pytest.fixture
def compute_only_env(monkeypatch, tmp_path):
    stub = ModuleType(UPSTOX_MODULE)
    stub.UpstoxAPI = _FakeUpstoxAPI
    monkeypatch.setitem(sys.modules, UPSTOX_MODULE, stub)
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "compute-only-test-token")
    monkeypatch.setattr(config, "UPSTOX_API_KEY", "test-key")
    monkeypatch.setattr(config, "UPSTOX_API_SECRET", "test-secret")
    monkeypatch.setattr(batch, "SessionLocal", _ExplodingSession)
    monkeypatch.setattr(batch, "persist_ranges", _forbid("persist_ranges"))
    for name in (
        "get_job_status",
        "start_job",
        "update_job_progress",
        "finish_job",
        "fail_job",
    ):
        monkeypatch.setattr(batch, name, _forbid(name))
    return tmp_path


def _run(monkeypatch, argv):
    monkeypatch.setattr(sys, "argv", ["compute_52w_ranges_upstox", *argv])
    batch.main()


class TestComputeOnlyJson:
    def test_payload_schema_and_compact_serialisation(self, monkeypatch, compute_only_env):
        ranges = {
            "HIGH": {"high": 120.5, "low": 80.0, "close": 110.25, "days_ago": 12},
            "LOW": {"high": 10.0, "low": 5.0, "close": 7.5},
        }
        monkeypatch.setattr(
            batch, "fetch_range_for_symbol", lambda api, symbol, to_date: ranges[symbol]
        )
        out = compute_only_env / "52w" / "2026-11-21.json"

        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "HIGH",
                "--symbol", "LOW",
                "--to-date", "2026-11-21",
                "--output-json", str(out),
            ],
        )

        raw = out.read_text(encoding="utf-8")
        assert "\n" not in raw, "payload must be compact (single line)"
        payload = json.loads(raw)
        # 2026-11-21 is a Saturday: the honest as_of is Friday's session.
        assert payload["as_of"] == "2026-11-20"
        assert payload["count"] == 2
        assert payload["symbols"] == {
            "HIGH": {"high": 120.5, "low": 80.0, "close": 110.25, "days_ago": 12},
            "LOW": {"high": 10.0, "low": 5.0, "close": 7.5, "days_ago": None},
        }
        assert not list(out.parent.glob("*.tmp")), "atomic write must leave no temp file"

    def test_gzip_output_is_readable_and_reproducible(self, monkeypatch, compute_only_env):
        monkeypatch.setattr(
            batch,
            "fetch_range_for_symbol",
            lambda api, symbol, to_date: {"high": 2.0, "low": 1.0, "close": 1.5, "days_ago": 1},
        )
        out = compute_only_env / "2026-11-21.json.gz"
        argv = [
            "--source", "json",
            "--symbol", "AAA",
            "--to-date", "2026-11-21",
            "--output-json", str(out),
        ]

        _run(monkeypatch, argv)
        first = out.read_bytes()
        _run(monkeypatch, argv)

        assert out.read_bytes() == first
        assert json.loads(gzip.decompress(first))["symbols"]["AAA"]["close"] == 1.5

    def test_run_as_of_is_the_data_session_not_the_wall_clock_date(
        self, monkeypatch, compute_only_env
    ):
        # 02:30 IST on Dec 8 processes Dec 7 bars: the payload must say Dec 7.
        monkeypatch.setattr(batch, "expected_session", lambda to_date: date(2026, 12, 7))
        monkeypatch.setattr(
            batch,
            "fetch_range_for_symbol",
            lambda api, symbol, to_date: {"high": 2.0, "low": 1.0, "close": 1.5},
        )
        out = compute_only_env / "52w" / "ranges.json"
        summary = compute_only_env / "52w" / "summary.json"

        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "AAA",
                "--to-date", "2026-12-08",
                "--output-json", str(out),
                "--summary-json", str(summary),
            ],
        )

        assert json.loads(out.read_text(encoding="utf-8"))["as_of"] == "2026-12-07"
        assert json.loads(summary.read_text(encoding="utf-8"))["as_of"] == "2026-12-07"

    def test_max_symbols_aliases_limit(self, monkeypatch, compute_only_env):
        monkeypatch.setattr(
            batch,
            "fetch_range_for_symbol",
            lambda api, symbol, to_date: {"high": 2.0, "low": 1.0, "close": 1.5, "days_ago": 1},
        )
        out = compute_only_env / "smoke.json"

        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "AAA",
                "--symbol", "BBB",
                "--max-symbols", "1",
                "--output-json", str(out),
            ],
        )

        payload = json.loads(out.read_text(encoding="utf-8"))
        assert payload["count"] == 1
        assert list(payload["symbols"]) == ["AAA"]

    def test_runner_never_imports_the_api_app(self):
        source = Path(batch.__file__).read_text(encoding="utf-8")
        assert "api_server_fastapi" not in source

    def test_job_status_comes_from_canonical_package_module(self):
        from trading.week52 import job as canonical_job

        source = Path(batch.__file__).read_text(encoding="utf-8")
        assert "trading.week52_job_status" not in source
        for name in (
            "get_job_status",
            "start_job",
            "update_job_progress",
            "finish_job",
            "fail_job",
        ):
            assert getattr(batch, name) is getattr(canonical_job, name)

    def test_run_summary_reports_fetch_outcomes(self, monkeypatch, compute_only_env):
        def fetch(api, symbol, to_date):
            if symbol == "BAD":
                raise RuntimeError("boom")
            if symbol == "SKIP":
                return None
            return {"high": 2.0, "low": 1.0, "close": 1.5}

        monkeypatch.setattr(batch, "fetch_range_for_symbol", fetch)
        out = compute_only_env / "52w" / "2026-11-21.json"
        summary = compute_only_env / "52w" / "2026-11-21.summary.json"

        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "GOOD",
                "--symbol", "BAD",
                "--symbol", "SKIP",
                "--to-date", "2026-11-21",
                "--output-json", str(out),
                "--summary-json", str(summary),
            ],
        )

        assert json.loads(summary.read_text(encoding="utf-8")) == {
            "as_of": "2026-11-20",
            "ok": 1,
            "failed": 1,
            "skipped": 1,
            "total": 3,
            "by_source": {"historical": 1},
            "failed_symbols": ["BAD"],
            "failure_reasons": {"BAD": "boom"},
            "skipped_symbols": ["SKIP"],
            "skip_reasons": {"SKIP": "no_data"},
        }

    def test_summary_caps_long_outcome_lists(self, monkeypatch, compute_only_env):
        monkeypatch.setattr(
            batch, "fetch_range_for_symbol", lambda api, symbol, to_date: None
        )
        symbols = [f"SKIP{i:02d}" for i in range(batch.DETAIL_CAP + 5)]
        argv = ["--source", "json"]
        for symbol in symbols:
            argv += ["--symbol", symbol]
        out = compute_only_env / "52w" / "capped.json"
        summary = compute_only_env / "52w" / "capped.summary.json"
        argv += ["--to-date", "2026-11-21", "--output-json", str(out)]
        argv += ["--summary-json", str(summary), "--delay", "0"]

        _run(monkeypatch, argv)

        payload = json.loads(summary.read_text(encoding="utf-8"))
        assert payload["skipped"] == len(symbols)
        assert payload["skipped_symbols"] == symbols[: batch.DETAIL_CAP]
        assert payload["truncated"] is True
        assert set(payload["skip_reasons"]) == set(payload["skipped_symbols"])


def _daily_frame_ending(session: str, n: int = 260) -> pd.DataFrame:
    index = pd.bdate_range(end=session, periods=n, tz="UTC")
    # ndarray, not Series: a RangeIndex Series would align to NaN on the date index.
    x = pd.Series(range(n), dtype=float).to_numpy()
    close = 100.0 + x
    return pd.DataFrame(
        {
            "open": close - 0.2,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0 + x,
        },
        index=index,
    )


class TestFreshnessGuard:
    def _run_symbol(self, monkeypatch, tmp_path, frame, expected):
        monkeypatch.setattr(batch, "expected_session", lambda to_date: expected)
        monkeypatch.setattr("market_feed.frame", lambda *a, **k: frame)
        out = tmp_path / "52w" / "ranges.json"
        summary = tmp_path / "52w" / "summary.json"
        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "AAA",
                "--to-date", "2026-12-07",
                "--output-json", str(out),
                "--summary-json", str(summary),
                "--delay", "0",
            ],
        )
        payload = json.loads(out.read_text(encoding="utf-8")) if out.exists() else None
        return json.loads(summary.read_text(encoding="utf-8")), payload

    def test_lagged_frame_is_counted_as_failure(self, monkeypatch, compute_only_env):
        summary, payload = self._run_symbol(
            monkeypatch,
            compute_only_env,
            _daily_frame_ending("2026-12-04"),
            date(2026, 12, 7),
        )

        assert summary["ok"] == 0
        assert summary["failed"] == 1
        assert "stale_frame" in summary["failure_reasons"]["AAA"]
        assert payload["count"] == 0

    def test_current_frame_computes_a_range(self, monkeypatch, compute_only_env):
        summary, payload = self._run_symbol(
            monkeypatch,
            compute_only_env,
            _daily_frame_ending("2026-12-07"),
            date(2026, 12, 7),
        )

        assert summary["ok"] == 1
        assert summary["failed"] == 0
        assert payload["count"] == 1
        assert summary["by_source"] == {"historical": 1}

    def _run_frames(self, monkeypatch, tmp_path, frames, expected):
        calls: list[dict] = []

        def fake(*args, **kwargs):
            calls.append(kwargs)
            return frames[min(len(calls) - 1, len(frames) - 1)]

        monkeypatch.setattr(batch, "expected_session", lambda to_date: expected)
        monkeypatch.setattr("market_feed.frame", fake)
        out = tmp_path / "52w" / "ranges.json"
        summary_path = tmp_path / "52w" / "summary.json"
        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "AAA",
                "--to-date", "2026-12-07",
                "--output-json", str(out),
                "--summary-json", str(summary_path),
                "--delay", "0",
            ],
        )
        payload = json.loads(out.read_text(encoding="utf-8")) if out.exists() else None
        return json.loads(summary_path.read_text(encoding="utf-8")), payload, calls

    def test_truncated_frame_is_retried_with_next_day_window(
        self, monkeypatch, compute_only_env
    ):
        summary, payload, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [_daily_frame_ending("2026-12-04"), _daily_frame_ending("2026-12-07")],
            date(2026, 12, 7),
        )

        assert (summary["ok"], summary["failed"]) == (1, 0)
        assert payload["count"] == 1
        assert len(calls) == 2
        assert calls[0]["to_date"] == "2026-12-07"
        assert calls[1]["to_date"] == "2026-12-08"
        assert calls[1]["from_date"] == calls[0]["from_date"]

    def test_fresh_first_frame_is_not_retried(self, monkeypatch, compute_only_env):
        summary, _, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [_daily_frame_ending("2026-12-07")],
            date(2026, 12, 7),
        )

        assert summary["ok"] == 1
        assert len(calls) == 1

    def test_recent_tail_is_merged_when_both_long_windows_lag(
        self, monkeypatch, compute_only_env
    ):
        summary, _, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [
                _daily_frame_ending("2026-12-04"),
                _daily_frame_ending("2026-12-04"),
                _daily_frame_ending("2026-12-07"),
            ],
            date(2026, 12, 7),
        )

        assert (summary["ok"], summary["failed"]) == (1, 0)
        assert len(calls) == 3

    def test_merge_tail_keeps_long_history_and_tail_values(self):
        long = _daily_frame_ending("2026-12-04", n=260)
        tail = _daily_frame_ending("2026-12-07", n=30)

        merged = batch._merge_tail(long, tail)

        assert merged.index.is_unique
        assert merged.index[0] == long.index[0]
        assert merged.index[-1] == tail.index[-1]
        shared = tail.index[0]
        assert shared in long.index
        # Duplicate bars keep the tail (the fresher computation).
        assert merged.loc[shared, "close"] == tail.loc[shared, "close"]

    def test_never_fresh_frame_fails_even_after_the_live_edge_splice(
        self, monkeypatch, compute_only_env
    ):
        summary, payload, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [_daily_frame_ending("2026-12-04")],
            date(2026, 12, 7),
        )

        assert (summary["ok"], summary["failed"]) == (0, 1)
        assert "stale_frame" in summary["failure_reasons"]["AAA"]
        assert payload["count"] == 0
        assert len(calls) == 4
        # Third call is the recent-only tail window merged onto the long
        # frame; the fourth is the live-edge splice (daily_only off) that
        # synthesizes the missing session from the minute tape.
        assert calls[2]["to_date"] == "2026-12-08"
        assert calls[2]["from_date"] > calls[0]["from_date"]
        assert calls[3]["daily_only"] is False
        assert calls[3]["to_date"] == "2026-12-07"

    def test_live_edge_splice_recovers_and_tags_intraday_agg(
        self, monkeypatch, compute_only_env
    ):
        summary, payload, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [
                _daily_frame_ending("2026-12-04"),
                _daily_frame_ending("2026-12-04"),
                _daily_frame_ending("2026-12-04"),
                _daily_frame_ending("2026-12-07"),
            ],
            date(2026, 12, 7),
        )

        assert (summary["ok"], summary["failed"]) == (1, 0)
        assert len(calls) == 4
        assert calls[3]["daily_only"] is False
        assert summary["by_source"] == {"intraday_agg": 1}
        entry = payload["symbols"]["AAA"]
        assert entry["session"] == "2026-12-07"
        assert entry["session_source"] == "intraday_agg"

    def test_intraday_tape_recovers_when_historical_tape_lags(
        self, monkeypatch, compute_only_env
    ):
        tape_calls = []

        def fake_tape(*args, **kwargs):
            tape_calls.append(kwargs)
            index = pd.date_range("2026-12-07T03:45:00Z", periods=375, freq="min")
            x = pd.Series(range(375), dtype=float).to_numpy()
            close = 200.0 + x
            return pd.DataFrame(
                {
                    "open": close - 0.2,
                    "high": close + 1.0,
                    "low": close - 1.0,
                    "close": close,
                    "volume": 10.0 + x,
                },
                index=index,
            )

        class _TapeAPI:
            auth_handler = SimpleNamespace(access_token=None)
            fetch_intraday_data_v3 = staticmethod(fake_tape)

        monkeypatch.setattr(
            sys.modules[UPSTOX_MODULE], "UpstoxAPI", lambda *a, **k: _TapeAPI()
        )
        summary, payload, calls = self._run_frames(
            monkeypatch,
            compute_only_env,
            [_daily_frame_ending("2026-12-04")],
            date(2026, 12, 7),
        )

        assert (summary["ok"], summary["failed"]) == (1, 0)
        # Historical x2 + tail + gateway splice via the feed; the intraday
        # tape fetch is the separate last resort.
        assert len(calls) == 4
        assert len(tape_calls) == 1
        assert summary["by_source"] == {"intraday_agg": 1}
        entry = payload["symbols"]["AAA"]
        assert entry["session"] == "2026-12-07"
        assert entry["session_source"] == "intraday_agg"
        assert entry["close"] == 200.0 + 374


class TestTapeSettleWait:
    @staticmethod
    def _ist(hour, minute, second=0):
        return datetime(2026, 12, 7, hour, minute, second, tzinfo=config.IST)

    def test_waits_only_before_the_settle_buffer_on_the_expected_day(self):
        expected = date(2026, 12, 7)

        assert batch.settle_wait_seconds(expected, self._ist(15, 40)) == 300
        assert batch.settle_wait_seconds(expected, self._ist(15, 44, 59)) == 1
        assert batch.settle_wait_seconds(expected, self._ist(15, 45)) == 0
        assert batch.settle_wait_seconds(expected, self._ist(16, 10)) == 0

    def test_older_expected_session_never_waits(self):
        assert batch.settle_wait_seconds(date(2026, 12, 4), self._ist(15, 40)) == 0

    def test_wait_sleeps_out_the_buffer_with_a_clear_message(
        self, monkeypatch, capsys
    ):
        slept = []
        monkeypatch.setattr(batch.time, "sleep", slept.append)

        batch._wait_for_settled_tape(date(2026, 12, 7), self._ist(15, 40))

        assert slept == [300]
        assert "waiting 5m00s for the minute tape to settle" in capsys.readouterr().out

    def test_main_waits_before_the_first_fetch(self, monkeypatch, compute_only_env):
        events = []

        def fake_wait(expected, now=None):
            events.append(("wait", expected))

        def fake_frame(*args, **kwargs):
            events.append(("fetch", None))
            return _daily_frame_ending("2026-12-07")

        monkeypatch.setattr(batch, "_wait_for_settled_tape", fake_wait)
        monkeypatch.setattr(batch, "expected_session", lambda to_date: date(2026, 12, 7))
        monkeypatch.setattr("market_feed.frame", fake_frame)
        _run(
            monkeypatch,
            [
                "--source", "json",
                "--symbol", "AAA",
                "--to-date", "2026-12-07",
                "--output-json", str(compute_only_env / "52w" / "ranges.json"),
                "--delay", "0",
            ],
        )

        assert events == [("wait", date(2026, 12, 7)), ("fetch", None)]


class _FreshRange:
    symbol = "AAA"
    computed_at = None
    updated_at = datetime.now(config.IST).replace(tzinfo=None)

class _FakeSession:
    def query(self, *args, **kwargs):
        return self

    def filter(self, *args, **kwargs):
        return self

    def all(self):
        return [_FreshRange()]

    def close(self):
        pass


class TestCatchUpNoOp:
    def test_zero_remaining_symbols_exits_zero_with_allow_empty(
        self, monkeypatch, compute_only_env
    ):
        monkeypatch.setattr(batch, "load_symbols", lambda *a, **k: ["AAA"])
        monkeypatch.setattr(batch, "SessionLocal", lambda: _FakeSession())
        monkeypatch.setattr(batch, "fetch_range_for_symbol", _forbid("fetch_range_for_symbol"))
        # No key set: reaching the API stage would exit 1 with a config error.
        monkeypatch.setattr(config, "UPSTOX_API_KEY", "")
        monkeypatch.setattr(config, "UPSTOX_API_SECRET", "")

        _run(
            monkeypatch,
            ["--source", "json", "--skip-updated-today", "--allow-empty", "--no-redis"],
        )

        assert batch.JOB_STATUS_ENABLED is False

    def test_zero_remaining_symbols_still_fails_without_allow_empty(
        self, monkeypatch, compute_only_env
    ):
        monkeypatch.setattr(batch, "load_symbols", lambda *a, **k: ["AAA"])
        monkeypatch.setattr(batch, "SessionLocal", lambda: _FakeSession())
        monkeypatch.setattr(batch, "fetch_range_for_symbol", _forbid("fetch_range_for_symbol"))
        monkeypatch.setattr(config, "UPSTOX_API_KEY", "")
        monkeypatch.setattr(config, "UPSTOX_API_SECRET", "")

        with pytest.raises(SystemExit) as excinfo:
            _run(monkeypatch, ["--source", "json", "--skip-updated-today", "--no-redis"])

        assert excinfo.value.code == 1


class TestWeek52CacheModule:
    def test_bulk_store_defaults_to_24h_ttl(self, monkeypatch):
        import cache.week52 as week52

        calls = {}
        monkeypatch.delenv("SCREENER_52W_CACHE_TTL", raising=False)
        monkeypatch.setattr(
            "cache.redis_client.cache_set",
            lambda key, value, ttl=None: calls.update(key=key, value=value, ttl=ttl),
        )

        week52.store_52w_ranges(
            {"AAA": {"high": 2.0, "low": 1.0, "close": 1.5}},
            stamp_from_db=False,
            clear_paper_cache=False,
        )

        assert calls["key"] == "52w_range:all"
        assert calls["ttl"] == 24 * 60 * 60
        assert calls["value"]["AAA"] == {"high": 2.0, "low": 1.0, "close": 1.5}

    def test_ttl_is_configurable_by_env(self, monkeypatch):
        import cache.week52 as week52

        from trading.week52.config import cache_ttl_sec

        monkeypatch.setenv("SCREENER_52W_CACHE_TTL", "600")
        assert cache_ttl_sec() == 600
        assert week52.resolve_ttl() == 600
        assert week52.resolve_ttl(30) == 30
