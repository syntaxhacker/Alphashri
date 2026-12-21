"""Replay result cache: hits skip the rebuild, edits/data changes miss.

The cache fingerprints legs, position identity, the explicit end bound and
the underlying data (chain-file stats + snapshot probe), so a hit may only
serve the exact payload a rebuild would produce today.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta

import pytest

pytestmark = pytest.mark.unit

import config  # noqa: E402
from api.options_paper import service  # noqa: E402
from options_paper import spec  # noqa: E402
from options_paper.replay_data import FileChainProvider, _clear_file_rows_cache  # noqa: E402
from db.models.option_snapshot import OptionChainSnapshot  # noqa: E402
from db.models.options_paper import OptionPaperPosition  # noqa: E402

IST = config.IST
UNDERLYING = "IRFC"
EXPIRY = "2026-11-23"
SESSION = "2026-11-17"
ENTRY_TS = f"{SESSION}T09:47:00+05:30"
END_TS = f"{SESSION}T09:50:00+05:30"
STRIKES = (82.5, 85.0)


@pytest.fixture(autouse=True)
def _ci_mode(monkeypatch):
    """Set CI_MODE per test so it cannot leak to unrelated modules via xdist."""
    monkeypatch.setenv("CI_MODE", "1")


@pytest.fixture(autouse=True)
def _lot_size(monkeypatch):
    monkeypatch.setattr(service, "get_lot", lambda symbol: 1000)
    monkeypatch.setattr(
        service, "resolve_lot_size",
        lambda underlying, expiry=None, **kw: 1000, raising=False)
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [], raising=False)


@pytest.fixture(autouse=True)
def _frozen_clock(monkeypatch):
    monkeypatch.setattr(
        service, "_now", lambda: datetime.fromisoformat("2026-11-22T10:00:00+05:30")
    )


@pytest.fixture(autouse=True)
def _clear_caches():
    service._clear_sessions_cache()
    service._clear_replay_cache()
    _clear_file_rows_cache()
    yield
    service._clear_sessions_cache()
    service._clear_replay_cache()
    _clear_file_rows_cache()


@pytest.fixture
def chain(db):
    for offset in range(4):
        ts = datetime.fromisoformat(f"{SESSION}T09:{47 + offset}:00")
        for strike in STRIKES:
            ce = 2.5 if strike == 82.5 else 0.9
            pe = 0.7 if strike == 82.5 else 1.4
            for side, ltp in (("CE", ce), ("PE", pe)):
                db.add(OptionChainSnapshot(
                    ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=strike,
                    side=side, ltp=ltp, iv=18.0, oi=1200, volume=80,
                    spot=83.0, session_date=SESSION, quotes_live=False,
                    iv_source="upstox",
                ))
    db.commit()


def _replay_body(**overrides):
    body = {
        "underlying": UNDERLYING,
        "expiry": EXPIRY,
        "source": "replay",
        "entryTs": ENTRY_TS,
        "legs": [
            {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 1},
            {"action": "SELL", "opt": "CE", "strike": 85.0, "lots": 1},
        ],
        "slippageTicks": 0,
    }
    body.update(overrides)
    return body


def _place(client, body):
    response = client.post("/api/options-paper/orders", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _count_builds(monkeypatch):
    calls = []
    real = service.build_replay

    def counting(**kwargs):
        calls.append(1)
        return real(**kwargs)

    monkeypatch.setattr(service, "build_replay", counting)
    return calls


def test_position_replay_second_call_hits_cache(auth_client, chain, monkeypatch):
    position = _place(auth_client, _replay_body())["position"]
    calls = _count_builds(monkeypatch)

    first = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": END_TS})
    second = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": END_TS})

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert first.json() == second.json()
    assert len(calls) == 1


def test_position_replay_cache_invalidates_on_leg_edit(
        auth_client, chain, db, monkeypatch):
    position = _place(auth_client, _replay_body())["position"]
    calls = _count_builds(monkeypatch)
    url = f"/api/options-paper/replay/{position['id']}"

    assert auth_client.get(url, params={"endTs": END_TS}).status_code == 200
    assert len(calls) == 1

    leg = db.query(OptionPaperPosition).get(position["id"]).legs[0]
    leg.qty = 2000
    db.commit()

    payload = auth_client.get(url, params={"endTs": END_TS}).json()
    assert len(calls) == 2
    assert payload["legs"][0]["qty"] == 2000


def test_position_replay_cache_invalidates_on_entry_premium_edit(
        auth_client, chain, db, monkeypatch):
    """Stored entry premium is part of the fingerprint (booked-price fix)."""
    position = _place(auth_client, _replay_body())["position"]
    calls = _count_builds(monkeypatch)
    url = f"/api/options-paper/replay/{position['id']}"

    first = auth_client.get(url, params={"endTs": END_TS}).json()
    assert len(calls) == 1
    first_leg = next(l for l in first["legs"] if l["key"] == "82.5-CE")
    assert first_leg["entryPremium"] == pytest.approx(2.5)

    leg = next(
        item for item in db.query(OptionPaperPosition).get(position["id"]).legs
        if float(item.strike) == 82.5
    )
    leg.entry_premium = 1.0
    db.commit()

    second = auth_client.get(url, params={"endTs": END_TS}).json()
    assert len(calls) == 2
    second_leg = next(l for l in second["legs"] if l["key"] == "82.5-CE")
    assert second_leg["entryPremium"] == pytest.approx(1.0)


def test_position_replay_cache_invalidates_on_new_snapshot(
        auth_client, chain, db, monkeypatch):
    position = _place(auth_client, _replay_body())["position"]
    calls = _count_builds(monkeypatch)
    url = f"/api/options-paper/replay/{position['id']}"
    end = f"{SESSION}T09:58:00+05:30"

    first = auth_client.get(url, params={"endTs": end}).json()
    assert first["frames"][-1]["t"].startswith(f"{SESSION}T09:50")
    assert len(calls) == 1

    ts = datetime.fromisoformat(f"{SESSION}T09:51:00")
    for strike in STRIKES:
        for side, ltp in (("CE", 3.1), ("PE", 0.8)):
            db.add(OptionChainSnapshot(
                ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=strike,
                side=side, ltp=ltp, iv=18.0, oi=1200, volume=80,
                spot=83.5, session_date=SESSION, quotes_live=False,
                iv_source="upstox",
            ))
    db.commit()

    second = auth_client.get(url, params={"endTs": end}).json()
    assert len(calls) == 2
    assert second["frames"][-1]["t"].startswith(f"{SESSION}T09:51")


def _write_chain_file(path, spot=100.0, count=8, base_price=8.0):
    path.parent.mkdir(parents=True, exist_ok=True)
    base = datetime(2026, 11, 17, 9, 15, tzinfo=IST)
    rows = [
        {"t": (base + timedelta(minutes=i)).isoformat(), "spot": spot + i,
         "expiry": EXPIRY,
         "rows": [[100.0, base_price + i, 0, 0, base_price + i, 0, 0],
                  [110.0, base_price + i, 0, 0, base_price + i, 0, 0]]}
        for i in range(count)
    ]
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")


def test_position_replay_cache_invalidates_on_file_mtime_change(
        auth_client, db, tmp_path, monkeypatch):
    path = tmp_path / "options_chain10s" / UNDERLYING / f"{SESSION}.jsonl"
    _write_chain_file(path)
    monkeypatch.setattr(
        service, "FileChainProvider",
        lambda *a, **k: FileChainProvider(root=tmp_path),
    )
    position = _place(auth_client, _replay_body(
        entryTs=f"{SESSION}T09:15:00+05:30",
        legs=[{"action": "BUY", "opt": "CE", "strike": 100.0, "lots": 1}],
    ))["position"]
    calls = _count_builds(monkeypatch)
    url = f"/api/options-paper/replay/{position['id']}"
    end = f"{SESSION}T09:22:00+05:30"

    first = auth_client.get(url, params={"endTs": end}).json()
    assert len(calls) == 1
    first_mark = first["frames"][-1]["marks"]["100-CE"]

    # Rewrite the recorded day with different prints and one extra frame:
    # (mtime_ns, size) changes, so the cached payload must not be served.
    _write_chain_file(path, spot=200.0, count=9, base_price=28.0)
    second = auth_client.get(url, params={"endTs": end}).json()

    assert len(calls) == 2
    assert second["frames"][-1]["marks"]["100-CE"] != first_mark


def test_dry_run_preview_cache_hit_and_spec_change(auth_client, chain, monkeypatch):
    calls = _count_builds(monkeypatch)

    first = _place(auth_client, _replay_body(dryRun=True))
    second = _place(auth_client, _replay_body(dryRun=True))
    assert first == second
    assert len(calls) == 1

    changed = _replay_body(dryRun=True, legs=[
        {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 2},
        {"action": "SELL", "opt": "CE", "strike": 85.0, "lots": 1},
    ])
    third = _place(auth_client, changed)
    assert len(calls) == 2
    assert third["replay"]["legs"][0]["qty"] == 2000
    assert third != first


def test_replay_cache_returned_payload_is_isolated_copy(auth_client, chain, db):
    position = _place(auth_client, _replay_body())["position"]
    pos = db.query(OptionPaperPosition).get(position["id"])
    end = datetime.fromisoformat(END_TS)

    first = service.replay_for_position(db, pos, end)
    first["frames"][0]["marks"]["82.5-CE"] = 999.0

    second = service.replay_for_position(db, pos, end)
    assert second["frames"][0]["marks"]["82.5-CE"] != 999.0


def test_file_provider_series_and_candles_share_day_scan(tmp_path, monkeypatch):
    path = tmp_path / "options_chain10s" / UNDERLYING / f"{SESSION}.jsonl"
    _write_chain_file(path)
    reads = []
    orig = FileChainProvider._read

    def counting(self, underlying, day):
        reads.append((underlying, day))
        return orig(self, underlying, day)

    monkeypatch.setattr(FileChainProvider, "_read", counting)
    provider = FileChainProvider(root=tmp_path)
    t0 = datetime(2026, 11, 17, 9, 15, tzinfo=IST)

    series = provider.premium_series(
        UNDERLYING, EXPIRY, 100.0, "CE", t0, t0 + timedelta(minutes=7))
    assert [point[1] for point in series] == [8.0 + i for i in range(8)]
    candles = provider.premium_candles(
        UNDERLYING, EXPIRY, 100.0, "CE", t0, t0 + timedelta(minutes=7))
    assert candles
    # Series built the per-leg day list; candles reuse it (one day scan).
    assert reads == [(UNDERLYING, t0.date())]

    provider.premium_series(
        UNDERLYING, EXPIRY, 100.0, "PE", t0, t0 + timedelta(minutes=7))
    assert len(reads) == 2
