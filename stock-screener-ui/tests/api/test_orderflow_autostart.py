"""Unit tests for the order-flow auto-start decision loop.

The decision function is synchronous and takes a fake recorder plus an
explicit market-open flag and date, so every branch is deterministic: no
broker socket, no real clock, no market dependency. The background task
itself is only exercised for the disabled-env path (an infinite loop is not
suitable for a unit test).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta

import config
import pytest
from unittest import mock

from api.orderflow.recorder import RecorderUnavailable

import api.orderflow.auto_start as autostart


TODAY = "2026-12-04"
NOW = datetime(2026, 12, 4, 12, 40, 0, tzinfo=config.IST)


@pytest.fixture(autouse=True)
def _pin_today(monkeypatch):
    """Pin the module clock so the fixture dates stay deterministic after IST midnight."""
    monkeypatch.setattr(autostart, "_today", lambda: TODAY)


def _iso(seconds_ago: int) -> str:
    return (NOW - timedelta(seconds=seconds_ago)).isoformat(timespec="seconds")


class FakeRecorder:
    def __init__(self) -> None:
        self.running = False
        self.date: str | None = None
        self.started_at: str | None = None
        self.last_tick: str | None = None
        self.started = 0
        self.stopped = 0
        self.start_raises: BaseException | None = None
        self.start_calls: list[dict] = []

    def status(self) -> dict:
        return {
            "running": self.running,
            "date": self.date,
            "started_at": self.started_at,
            "last_tick": self.last_tick,
        }

    def start(self, *, underlying: str | None = None, feed: str | None = None):
        self.started += 1  # count attempts, even when the start fails
        self.start_calls.append({"underlying": underlying, "feed": feed})
        if self.start_raises is not None:
            raise self.start_raises
        self.running = True
        self.date = TODAY
        self.started_at = _iso(0)
        self.last_tick = _iso(0)
        return {
            "running": True,
            "date": TODAY,
            "underlying": underlying or "NIFTY",
            "feed": feed or "fyers",
        }

    def stop(self) -> dict:
        self.running = False
        self.date = None
        self.last_tick = None
        self.stopped += 1
        return {"running": False}


@pytest.fixture(autouse=True)
def _reset_state():
    def _reset():
        autostart.manual_stop_date = None
        autostart.auto_started_date = None
        autostart._last_unavailable_log = None
        autostart.backfilled_date = None
        autostart._last_backfill_log = None
        autostart._arming_persist_mtime = None
        autostart._last_arming_persist_log = None
        for name in ("_backfill_today", "backfill_today", "_eod_backfill", "eod_backfill",
                     "backfill_fn", "BACKFILL_FN",
                     "_arming_persist_today", "arming_persist_today",
                     "arming_persist_fn", "ARMING_PERSIST_FN"):
            setattr(autostart, name, None)

    _reset()
    yield
    _reset()


class TestDecide:
    def test_market_open_idle_starts_recorder(self):
        rec = FakeRecorder()
        actions = autostart.decide(rec, is_open=True, today=TODAY)
        assert actions == ["start"]
        assert rec.started == 1 and rec.stopped == 0 and rec.running is True
        assert rec.start_calls[0] == {"underlying": "NIFTY", "feed": "fyers"}
        assert autostart.auto_started_date == TODAY

    def test_closed_market_stops_auto_recorder_and_never_starts(self):
        rec = FakeRecorder()
        rec.running = True
        rec.date = TODAY
        autostart.auto_started_date = TODAY
        actions = autostart.decide(rec, is_open=False, today=TODAY)
        assert actions == ["stop"]
        assert rec.stopped == 1 and rec.started == 0 and rec.running is False

    def test_closed_market_leaves_manual_recorder_alone(self):
        rec = FakeRecorder()
        rec.running = True
        rec.date = TODAY
        # Started by the user, not by this task: close must not stop it.
        assert autostart.decide(rec, is_open=False, today=TODAY) == []
        assert rec.stopped == 0 and rec.started == 0

    def test_manual_stop_today_blocks_start(self):
        autostart.mark_manual_stop(TODAY)
        rec = FakeRecorder()
        assert autostart.decide(rec, is_open=True, today=TODAY) == []
        assert rec.started == 0 and rec.stopped == 0

    def test_explicit_start_clears_manual_stop(self):
        autostart.mark_manual_stop(TODAY)
        rec = FakeRecorder()
        # Stopped today: the auto task does not restart.
        assert autostart.decide(rec, is_open=True, today=TODAY) == []
        assert rec.started == 0
        # Explicit start clears the marker; the next poll starts.
        autostart.clear_manual_stop()
        actions = autostart.decide(rec, is_open=True, today=TODAY)
        assert actions == ["start"]
        assert rec.started == 1
        assert autostart.manual_stop_date is None

    def test_wrong_date_while_running_stops_then_starts_today(self):
        rec = FakeRecorder()
        rec.running = True
        rec.date = "2026-12-03"  # a session left running overnight
        autostart.auto_started_date = "2026-12-03"
        actions = autostart.decide(rec, is_open=True, today=TODAY)
        assert actions == ["stop", "start"]
        assert rec.stopped == 1 and rec.started == 1
        assert rec.running is True and rec.date == TODAY
        assert autostart.auto_started_date == TODAY

    def test_token_failure_does_not_crash_and_retries(self, caplog):
        rec = FakeRecorder()
        rec.start_raises = RecorderUnavailable("no token", code="orderflow_no_token")
        with caplog.at_level(logging.WARNING, logger="orderflow.autostart"):
            actions = autostart.decide(rec, is_open=True, today=TODAY)
        assert actions == ["retry"]
        assert rec.started == 1 and rec.running is False
        warnings = [r for r in caplog.records if "unavailable" in r.getMessage()]
        assert len(warnings) == 1
        # Immediate retry still attempts the start but does not log again
        # within the 5-minute window.
        assert autostart.decide(rec, is_open=True, today=TODAY) == ["retry"]
        assert rec.started == 2
        assert len([r for r in caplog.records if "unavailable" in r.getMessage()]) == 1

    def test_env_override_flows_to_start(self, monkeypatch):
        rec = FakeRecorder()
        monkeypatch.setattr(autostart, "UNDERLYING", "BANKNIFTY")
        monkeypatch.setattr(autostart, "FEED", "upstox")
        actions = autostart.decide(rec, is_open=True, today=TODAY)
        assert actions == ["start"]
        assert rec.start_calls == [{"underlying": "BANKNIFTY", "feed": "upstox"}]


class TestStaleTickWatchdog:
    def _running(self, *, last_tick: str | None, started_at: str | None) -> FakeRecorder:
        rec = FakeRecorder()
        rec.running = True
        rec.date = TODAY
        rec.last_tick = last_tick
        rec.started_at = started_at
        return rec

    def test_fresh_last_tick_takes_no_action(self):
        rec = self._running(last_tick=_iso(10), started_at=_iso(600))
        assert autostart.decide(rec, is_open=True, today=TODAY, now=NOW) == []
        assert rec.started == 0 and rec.stopped == 0 and rec.running is True

    def test_stale_last_tick_stops_and_starts(self):
        rec = self._running(last_tick=_iso(120), started_at=_iso(600))
        actions = autostart.decide(rec, is_open=True, today=TODAY, now=NOW)
        assert actions == ["stop", "start"]
        assert rec.stopped == 1 and rec.started == 1 and rec.running is True
        assert autostart.auto_started_date == TODAY

    def test_null_last_tick_with_recent_start_is_fresh(self):
        rec = self._running(last_tick=None, started_at=_iso(15))
        assert autostart.decide(rec, is_open=True, today=TODAY, now=NOW) == []
        assert rec.started == 0 and rec.stopped == 0

    def test_null_last_tick_with_old_start_stops_and_starts(self):
        rec = self._running(last_tick=None, started_at=_iso(300))
        actions = autostart.decide(rec, is_open=True, today=TODAY, now=NOW)
        assert actions == ["stop", "start"]
        assert rec.stopped == 1 and rec.started == 1

    def test_stale_restart_survives_start_failure_and_retries_next_poll(self, caplog):
        rec = self._running(last_tick=_iso(120), started_at=_iso(600))
        rec.start_raises = RecorderUnavailable("no token", code="orderflow_no_token")
        with caplog.at_level(logging.WARNING, logger="orderflow.autostart"):
            actions = autostart.decide(rec, is_open=True, today=TODAY, now=NOW)
        assert actions == ["stop", "retry"]
        assert rec.stopped == 1 and rec.started == 1 and rec.running is False
        assert any("no tick" in r.getMessage() for r in caplog.records)

        # Next poll: idle recorder, token back — the normal branch starts it.
        rec.start_raises = None
        actions = autostart.decide(rec, is_open=True, today=TODAY, now=NOW)
        assert actions == ["start"]
        assert rec.started == 2 and rec.running is True

    def test_stale_running_recorder_restarts_even_after_manual_stop(self):
        autostart.mark_manual_stop(TODAY)
        rec = self._running(last_tick=_iso(120), started_at=_iso(600))
        actions = autostart.decide(rec, is_open=True, today=TODAY, now=NOW)
        assert actions == ["stop", "start"]
        assert rec.stopped == 1 and rec.started == 1

    def test_market_closed_never_stale_restarts(self):
        rec = self._running(last_tick=_iso(3600), started_at=_iso(7200))
        assert autostart.decide(rec, is_open=False, today=TODAY, now=NOW) == []
        assert rec.started == 0 and rec.stopped == 0


class TestTask:
    async def test_disabled_env_never_starts_recorder(self, monkeypatch):
        rec = FakeRecorder()
        monkeypatch.setattr(autostart, "ENABLED", False)
        await autostart.orderflow_auto_start_task()
        assert rec.started == 0

    async def test_first_poll_starts_when_market_open(self, monkeypatch):
        from api.orderflow.recorder import reset_recorder

        rec = FakeRecorder()
        reset_recorder(rec)  # the task pulls the process singleton; inject ours
        try:
            monkeypatch.setattr(autostart, "_is_market_open", lambda: True)
            # The intraday writer would read today's real chain file; this
            # test only covers the recorder start decision.
            monkeypatch.setattr(autostart, "ARMING_PERSIST_ENABLED", False)
            calls = {"n": 0}

            class _FakeAsyncio:
                def __getattr__(self, name):
                    return getattr(asyncio, name)

                async def sleep(self, _delay):
                    calls["n"] += 1
                    if calls["n"] >= 1:
                        raise asyncio.CancelledError("stop after first poll")

            monkeypatch.setattr(autostart, "asyncio", _FakeAsyncio())
            with pytest.raises(asyncio.CancelledError):
                await autostart.orderflow_auto_start_task()
            assert rec.started == 1 and rec.stopped == 0
            assert rec.start_calls[0] == {"underlying": "NIFTY", "feed": "fyers"}
            assert autostart.auto_started_date == datetime.now(config.IST).date().isoformat()
        finally:
            reset_recorder(None)


class TestEodBackfill:
    def test_market_closed_calls_backfill_once(self):
        rec = FakeRecorder()
        rec.running = True
        rec.date = TODAY
        autostart.auto_started_date = TODAY
        fake = mock.Mock(return_value=True)
        actions = autostart.decide(rec, is_open=False, today=TODAY, backfill=fake)
        assert fake.call_count == 1
        assert fake.call_args.args[0] == TODAY
        assert autostart.backfilled_date == TODAY
        assert "backfill" in actions

    def test_repeated_poll_same_date_does_not_call_again(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=True)
        autostart.decide(rec, is_open=False, today=TODAY, backfill=fake)
        assert fake.call_count == 1
        # second poll same date: not called again
        autostart.decide(rec, is_open=False, today=TODAY, backfill=fake)
        assert fake.call_count == 1

    def test_backfill_raises_task_continues_and_retries(self):
        rec = FakeRecorder()
        fake = mock.Mock(side_effect=RuntimeError("boom"))
        # first attempt raises
        actions = autostart.decide(rec, is_open=False, today=TODAY, backfill=fake)
        assert fake.call_count == 1
        assert autostart.backfilled_date is None
        # retry on next poll
        fake.side_effect = None
        fake.return_value = True
        actions = autostart.decide(rec, is_open=False, today=TODAY, backfill=fake)
        assert fake.call_count == 2
        assert autostart.backfilled_date == TODAY

    def test_market_open_does_not_call_backfill(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=True)
        actions = autostart.decide(rec, is_open=True, today=TODAY, backfill=fake)
        assert fake.call_count == 0
        assert autostart.backfilled_date is None


class TestRunEodBackfillCombined:
    """The EOD writer must not truncate downside events written intraday."""

    def test_eod_backfill_writes_combined_up_and_down_sorted(self, tmp_path, monkeypatch):
        from api.reports_api import nifty_arming

        (tmp_path / "nifty_chain10s").mkdir(parents=True)
        (tmp_path / "nifty_tape").mkdir(parents=True)
        report_dir = tmp_path / "nifty_reports"
        report_dir.mkdir(parents=True)
        (tmp_path / "nifty_chain10s" / f"{TODAY}.jsonl").write_text("")
        (tmp_path / "nifty_tape" / f"{TODAY}.jsonl").write_text("")
        (report_dir / f"{TODAY}.json").write_text("{}")
        monkeypatch.setattr(nifty_arming, "DATA_ROOT", tmp_path)
        monkeypatch.setattr(nifty_arming, "REPORT_DIR", report_dir)
        monkeypatch.setattr(
            nifty_arming, "points_for_date",
            lambda _date: [{"t": f"{TODAY}T10:00:00+05:30", "spot": 23000.0}])
        monkeypatch.setattr(nifty_arming, "load_tape", lambda _date: [])
        monkeypatch.setattr(nifty_arming, "read_regime", lambda _date: None)
        monkeypatch.setattr(nifty_arming, "arming_events", lambda *_a: [{
            "id": f"arm:{TODAY}:10:00:00", "date": TODAY,
            "t": f"{TODAY}T10:00:00+05:30", "score": 7, "max": 11,
            "reasons": ["up fake"], "spot": 23000.0,
            "phase": "historical", "side": "up",
        }])
        monkeypatch.setattr(nifty_arming, "arming_events_down", lambda *_a: [{
            "id": f"arm:{TODAY}:09:50:00:down", "date": TODAY,
            "t": f"{TODAY}T09:50:00+05:30", "score": 6, "max": 11,
            "reasons": ["down fake"], "spot": 23000.0,
            "phase": "historical", "side": "down",
        }])
        written: dict = {}
        monkeypatch.setattr(
            nifty_arming, "write_events",
            lambda date_str, events, **_kw: written.update(events=list(events)))

        assert autostart._run_eod_backfill(TODAY) is True
        assert [event["side"] for event in written["events"]] == ["down", "up"]


class TestArmingPersist:
    """Intraday arming persistence piggybacks on the 60 s poll."""

    def test_market_open_with_changed_mtime_persists_once(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=3)
        actions = autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 1
        assert fake.call_args.args[0] == TODAY
        assert "arming-persist" in actions

    def test_unchanged_mtime_skips_recompute_until_it_moves(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=3)
        autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: 1000)
        autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: 1000)
        assert fake.call_count == 1
        autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: 2000)
        assert fake.call_count == 2

    def test_none_result_does_not_cache_mtime_and_retries_same_mtime(self):
        # persist returns None when nothing was computed (tape missing yet);
        # decide must not mark the chain mtime done, so the next poll retries
        # at the *same* mtime once the tape has appeared.
        rec = FakeRecorder()
        fake = mock.Mock(side_effect=[None, 3])
        actions = autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 1
        assert autostart._arming_persist_mtime is None
        assert "arming-persist" not in actions

        actions = autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 2
        assert autostart._arming_persist_mtime == (TODAY, 1000)
        assert "arming-persist" in actions

        autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 2

    def test_zero_events_is_computed_and_caches_mtime(self):
        # 0 (an int) means "computed, genuinely no events" — unlike None it
        # must cache the mtime so an idle recorder is not re-parsed each poll.
        rec = FakeRecorder()
        fake = mock.Mock(return_value=0)
        actions = autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 1
        assert autostart._arming_persist_mtime == (TODAY, 1000)
        assert "arming-persist" in actions
        autostart.decide(
            rec, is_open=True, today=TODAY, arming_persist=fake,
            arming_mtime=lambda _date: 1000,
        )
        assert fake.call_count == 1

    def test_no_chain_file_skips_persist(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=0)
        autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: None)
        assert fake.call_count == 0

    def test_market_closed_does_not_persist(self):
        rec = FakeRecorder()
        fake = mock.Mock(return_value=3)
        autostart.decide(rec, is_open=False, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: 1000)
        assert fake.call_count == 0

    def test_failure_is_logged_once_and_retried(self, caplog):
        rec = FakeRecorder()
        fake = mock.Mock(side_effect=RuntimeError("boom"))
        with caplog.at_level(logging.ERROR, logger="orderflow.autostart"):
            actions = autostart.decide(rec, is_open=True, today=TODAY,
                                       arming_persist=fake,
                                       arming_mtime=lambda _date: 1000)
            assert actions == ["start"]
            autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                             arming_mtime=lambda _date: 1000)
        assert fake.call_count == 2
        errors = [r for r in caplog.records if "arming persist" in r.getMessage()]
        assert len(errors) == 1
        # A failed persist is never marked as done.
        assert autostart._arming_persist_mtime is None

    def test_kill_switch_disables_the_hook(self, monkeypatch):
        monkeypatch.setattr(autostart, "ARMING_PERSIST_ENABLED", False)
        rec = FakeRecorder()
        fake = mock.Mock(return_value=3)
        autostart.decide(rec, is_open=True, today=TODAY, arming_persist=fake,
                         arming_mtime=lambda _date: 1000)
        assert fake.call_count == 0


class TestApiStartStop:
    def test_start_success_clears_manual_stop_then_stop_marks_it(self, auth_client):
        fake = mock.Mock()
        fake.start.return_value = {"running": True, "date": TODAY}
        fake.stop.return_value = {"running": False, "date": None}
        autostart.mark_manual_stop(TODAY)
        assert autostart.manual_stop_date == TODAY

        with mock.patch("api.orderflow.router.get_recorder", return_value=fake):
            response = auth_client.post("/api/orderflow/start", json={"underlying": "NIFTY"})
        assert response.status_code == 200, response.text
        assert response.json()["started"] is True
        # Explicit start cleared today's manual-stop marker.
        assert autostart.manual_stop_date is None

        with mock.patch("api.orderflow.router.get_recorder", return_value=fake):
            response = auth_client.post("/api/orderflow/stop")
        assert response.status_code == 200, response.text
        # Manual stop re-marks today so the auto task will not restart.
        assert autostart.manual_stop_date == TODAY
        autostart.clear_manual_stop()
