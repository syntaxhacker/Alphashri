"""API tests for the options paper book (in-memory SQLite, no network)."""
from __future__ import annotations

from datetime import datetime

import pytest

pytestmark = pytest.mark.unit

from api_server_fastapi import app  # noqa: E402
from api.auth import get_current_user  # noqa: E402
from api.options_paper import service  # noqa: E402
from options_paper import spec  # noqa: E402
from db.models import User  # noqa: E402
from db.models.broker import Instrument  # noqa: E402
from db.models.option_snapshot import OptionChainSnapshot  # noqa: E402
from db.models.options_paper import OptionPaperLeg, OptionPaperPosition  # noqa: E402
from db.models.trade import Trade  # noqa: E402

UNDERLYING = "IRFC"
EXPIRY = "2026-11-23"
SESSION = "2026-11-17"
ENTRY_TS = f"{SESSION}T09:47:00+05:30"
STRIKES = (82.5, 85.0)


@pytest.fixture(autouse=True)
def _ci_mode(monkeypatch):
    """Set CI_MODE per test so it cannot leak to unrelated modules via xdist."""
    monkeypatch.setenv("CI_MODE", "1")


@pytest.fixture(autouse=True)
def _lot_size(monkeypatch):
    """Keep lot sizing independent of the real master and the live listing."""
    monkeypatch.setattr(service, "get_lot", lambda symbol: 1000)
    # Expiry-aware resolver is authoritative when expiry is passed; pin it
    # to the same fixture lot so money pins stay readable.
    monkeypatch.setattr(
        service, "resolve_lot_size",
        lambda underlying, expiry=None, **kw: 1000, raising=False)
    # Tests must never touch the network; individual tests override this seam
    # with hand-built contract rows. raising=False also allows the pre-fix code
    # (which has no live seam) to run these tests, so the regression is honest.
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [], raising=False)


@pytest.fixture(autouse=True)
def _frozen_clock(monkeypatch):
    """Pin the service clock to the recorded session, before the test expiry."""
    monkeypatch.setattr(
        service, "_now", lambda: datetime.fromisoformat("2026-11-22T10:00:00+05:30")
    )


@pytest.fixture(autouse=True)
def _clear_replay_sessions_cache():
    """Each test gets a cold ``replay_sessions`` cache (fresh DB per test)."""
    service._clear_sessions_cache()
    yield
    service._clear_sessions_cache()


@pytest.fixture
def chain(db):
    """Four minutes of IRFC snapshot quotes for a 2-leg bull call spread."""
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


def _live_chain(ce_85=0.9):
    async def fake(underlying, expiry):
        chain = []
        for strike in STRIKES:
            ce_ltp = 2.5 if strike == 82.5 else ce_85
            chain.append({
                "strike": strike,
                "ce": {"market_data": {"ltp": ce_ltp}, "instrument_key": f"NSE_FO|CE{int(strike)}"},
                "pe": {"market_data": {"ltp": 0.7 if strike == 82.5 else 1.4},
                       "instrument_key": f"NSE_FO|PE{int(strike)}"},
            })
        return chain, 83.0
    return fake


def _legs(action="BUY", opt="CE"):
    return [
        {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 1},
        {"action": "SELL", "opt": "CE", "strike": 85.0, "lots": 1},
    ]


def _order(**overrides):
    body = {
        "underlying": UNDERLYING,
        "expiry": EXPIRY,
        "source": "live",
        "legs": _legs(),
        "slippageTicks": 0,
        "name": "IRFC bull call",
        "notes": "dock order",
    }
    body.update(overrides)
    return body


def _replay_order(**overrides):
    return _order(source="replay", entryTs=ENTRY_TS, **overrides)


def _place(client, body):
    response = client.post("/api/options-paper/orders", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_lot_resolution_is_sourced_and_never_invented(db, monkeypatch):
    from options_paper.spec import get_lot as real_get_lot

    monkeypatch.setattr(service, "get_lot", real_get_lot)
    assert service._lot_size(db, "IRFC") == 5425
    with pytest.raises(service.OrderError, match="no verified lot size"):
        service._lot_size(db, "UNKNOWNXYZ")


def test_lot_resolves_from_trading_symbol_when_name_is_empty(db, monkeypatch):
    from options_paper.spec import get_lot as real_get_lot

    monkeypatch.setattr(service, "get_lot", real_get_lot)
    db.add(
        Instrument(
            instrument_key="NSE_FO|HINDZINC_TEST",
            trading_symbol="HINDZINC 730 CE 26 MAY 26",
            name="",
            exchange="NSE",
            segment="NSE_FO",
            lot_size=1225,
        )
    )
    db.flush()
    assert service._lot_size(db, "HINDZINC") == 1225


def test_expired_positions_settle_on_read(auth_client, db):
    position = OptionPaperPosition(
        user_id=1, source="live", status="open", underlying=UNDERLYING,
        expiry="2026-01-01", name="", entry_ts=datetime(2026, 1, 1, 9, 15),
        entry_spot=83.0, lots=1, net_debit=1600.0, costs_est=60.0,
        max_profit=0.0, max_loss=1600.0, breakevens="[]",
    )
    db.add(position)
    db.flush()
    db.add(OptionPaperLeg(
        position_id=position.id, action="BUY", opt_type="CE", strike=82.5,
        lots=1, qty=1000, entry_premium=2.5, mark_premium=2.5,
    ))
    db.commit()

    response = auth_client.get("/api/options-paper/positions", params={"status": "expired"})
    assert response.status_code == 200, response.text
    rows = response.json()["positions"]
    assert len(rows) == 1
    assert rows[0]["status"] == "expired"
    assert rows[0]["closeReason"] == "EXPIRED"
    assert db.query(Trade).filter(Trade.exit_reason == "EXPIRED").count() == 1

    # Idempotent: a second read must not book the same leg twice.
    auth_client.get("/api/options-paper/positions", params={"status": "expired"})
    assert db.query(Trade).filter(Trade.exit_reason == "EXPIRED").count() == 1


def test_live_order_persists_position_and_legs(auth_client, monkeypatch):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    result = _place(auth_client, _order())

    assert result["dryRun"] is False
    assert result["replay"] is None
    position = result["position"]
    assert position["source"] == "live"
    assert position["status"] == "open"
    assert position["userId"] == 1
    assert position["expiry"] == EXPIRY
    assert position["entrySpot"] == 83.0
    assert position["netDebit"] > 0
    assert position["costsEst"] > 0
    assert len(position["legs"]) == 2
    assert {leg["action"] for leg in position["legs"]} == {"BUY", "SELL"}
    assert {leg["entryPremium"] for leg in position["legs"]} == {2.5, 0.9}
    assert all(leg["markPremium"] == leg["entryPremium"] for leg in position["legs"])
    # Frozen clock is 2026-11-22, the order expiry is 2026-11-23.
    assert position["dte"] == 1
    assert position["unrealizedPnl"] <= 0  # entry costs are paid


def test_live_order_writes_no_db_on_dry_run(auth_client, monkeypatch, db):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    first = _place(auth_client, _order(dryRun=True))
    second = _place(auth_client, _order(dryRun=True))

    assert first == second
    assert first["dryRun"] is True
    assert first["position"] is None
    assert first["replay"] is not None
    assert first["replay"]["frames"] == []
    assert first["replay"]["source"] == "live"
    assert first["replay"]["coverage"]["expectedFrames"] is None
    assert first["replay"]["coverage"]["cadenceSec"] is None
    assert first["replay"]["coverage"]["distinctDays"] == 0
    assert first["replay"]["coverage"]["marketState"] is None
    assert first["replay"]["coverage"]["source"] == "live"
    assert first["replay"]["skippedCode"] is None
    assert db.query(OptionPaperPosition).count() == 0
    assert db.query(OptionPaperLeg).count() == 0


def test_backdated_replay_order_commits_with_fill_premiums(auth_client, chain, db):
    result = _place(auth_client, _replay_order())

    assert result["dryRun"] is False
    assert result["replay"] is None
    position = result["position"]
    assert position["source"] == "replay"
    assert position["status"] == "open"
    assert position["entryTs"].startswith(SESSION)
    assert position["entrySpot"] == 83.0
    assert len(position["legs"]) == 2
    assert {leg["entryPremium"] for leg in position["legs"]} == {2.5, 0.9}
    assert db.query(OptionPaperPosition).count() == 1
    assert db.query(OptionPaperLeg).count() == 2


def test_dry_run_replay_is_deterministic_and_writes_nothing(auth_client, chain, db):
    first = _place(auth_client, _replay_order(dryRun=True))
    second = _place(auth_client, _replay_order(dryRun=True))

    assert first == second
    assert first["dryRun"] is True
    assert first["position"] is None
    assert len(first["replay"]["frames"]) >= 2
    assert first["replay"]["summary"]["costs"] > 0
    assert first["replay"]["skipped"] is None
    assert db.query(OptionPaperPosition).count() == 0


@pytest.mark.parametrize("leg,expected", [
    ({"action": "HOLD", "opt": "CE", "strike": 82.5, "lots": 1}, "action"),
    ({"action": "BUY", "opt": "CE", "strike": "ATM+99", "lots": 1}, "strike"),
    ({"action": "BUY", "opt": "CE", "strike": 999, "lots": 1}, "strike"),
    ({"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 0}, "lots"),
    ({"action": "BUY", "opt": "XX", "strike": 82.5, "lots": 1}, "opt"),
])
def test_invalid_leg_returns_400_naming_field(auth_client, monkeypatch, leg, expected):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    body = _order(legs=[leg, _legs()[1]])
    response = auth_client.post("/api/options-paper/orders", json=body)
    assert response.status_code == 400, response.text
    assert expected in response.json()["detail"].lower()


@pytest.mark.parametrize("dry_run", [False, True])
def test_duplicate_initial_legs_are_400(auth_client, monkeypatch, db, dry_run):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    legs = [
        {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 1},
        {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 1},
    ]
    response = auth_client.post(
        "/api/options-paper/orders", json=_order(legs=legs, dryRun=dry_run)
    )
    assert response.status_code == 400, response.text
    assert "duplicate" in response.json()["detail"].lower()
    assert db.query(OptionPaperPosition).count() == 0
    assert db.query(OptionPaperLeg).count() == 0


def test_live_chain_zero_spot_is_400(auth_client, monkeypatch, db):
    base = _live_chain()

    async def _zero_spot(underlying, expiry):
        chain, _ = await base(underlying, expiry)
        return chain, 0.0

    monkeypatch.setattr("api.options._fetch_chain_rows", _zero_spot)
    response = auth_client.post("/api/options-paper/orders", json=_order())
    assert response.status_code == 400, response.text
    assert "spot" in response.json()["detail"].lower()
    assert db.query(OptionPaperPosition).count() == 0
    assert db.query(OptionPaperLeg).count() == 0


def test_replay_with_all_spots_missing_is_400(auth_client, db):
    for offset in range(4):
        ts = datetime.fromisoformat(f"{SESSION}T09:{47 + offset}:00")
        for strike in STRIKES:
            for side, ltp in (("CE", 2.5 if strike == 82.5 else 0.9),
                              ("PE", 0.7 if strike == 82.5 else 1.4)):
                db.add(OptionChainSnapshot(
                    ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=strike,
                    side=side, ltp=ltp, iv=18.0, oi=1200, volume=80,
                    spot=None, session_date=SESSION, quotes_live=False,
                    iv_source="upstox",
                ))
    db.commit()

    response = auth_client.post("/api/options-paper/orders", json=_replay_order())
    assert response.status_code == 400, response.text
    assert "spot" in response.json()["detail"].lower()
    assert db.query(OptionPaperPosition).count() == 0
    assert db.query(OptionPaperLeg).count() == 0


def test_unpriced_leg_returns_400(auth_client, monkeypatch):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain(ce_85=0))
    response = auth_client.post("/api/options-paper/orders", json=_order())
    assert response.status_code == 400, response.text
    assert "unpriced" in response.json()["detail"].lower()


def test_mixed_expiry_returns_400(auth_client, monkeypatch):
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    legs = _legs()
    legs[1]["expiry"] = "2026-12-23"
    response = auth_client.post("/api/options-paper/orders", json=_order(legs=legs))
    assert response.status_code == 400, response.text
    assert "expiry" in response.json()["detail"].lower()


def test_positions_list_marks_held_strike(auth_client, chain, db):
    position = _place(auth_client, _replay_order())["position"]
    db.add(OptionChainSnapshot(
        ts=datetime.fromisoformat(f"{SESSION}T09:55:00"),
        underlying=UNDERLYING, expiry=EXPIRY, strike=82.5, side="CE",
        ltp=5.0, iv=20.0, oi=1500, volume=90, spot=84.0,
        session_date=SESSION, quotes_live=False, iv_source="upstox",
    ))
    db.commit()

    response = auth_client.get("/api/options-paper/positions?status=open")
    assert response.status_code == 200, response.text
    rows = response.json()["positions"]
    assert len(rows) == 1
    assert rows[0]["id"] == position["id"]
    marked = next(leg for leg in rows[0]["legs"] if leg["strike"] == 82.5)
    assert marked["markPremium"] == 5.0
    assert rows[0]["markSpot"] == 84.0
    assert rows[0]["unrealizedPnl"] > position["unrealizedPnl"]
    assert rows[0]["totalPnl"] == pytest.approx(
        rows[0]["unrealizedPnl"] + rows[0]["realizedPnl"]
    )


def _seed_open_position(db):
    """Two-leg open position booked at the fixture prices (no snapshots)."""
    position = OptionPaperPosition(
        user_id=1, source="replay", status="open", underlying=UNDERLYING,
        expiry=EXPIRY, name="mark fixture",
        entry_ts=datetime.fromisoformat(ENTRY_TS), entry_spot=83.0, lots=1,
        net_debit=1600.0, costs_est=0.0, max_profit=0.0, max_loss=1600.0,
        breakevens="[]",
    )
    db.add(position)
    db.flush()
    for strike, action, entry in ((82.5, "BUY", 2.5), (85.0, "SELL", 0.9)):
        db.add(OptionPaperLeg(
            position_id=position.id, action=action, opt_type="CE",
            strike=strike, lots=1, qty=1000, entry_premium=entry,
            mark_premium=entry, mark_ts=datetime.fromisoformat(ENTRY_TS),
            exit_premium=None,
        ))
    db.commit()
    db.refresh(position)
    return position


def _write_file_chain(tmp_path, day="2026-11-21"):
    """Recorded-tape session: 82.5-CE walks 3.5 -> 3.75, 85-CE ends at 1.1."""
    import json
    from datetime import timedelta

    path = tmp_path / "options_chain10s" / UNDERLYING / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    base = datetime.fromisoformat(f"{day}T09:15:00+05:30")
    rows = []
    for i, (ce82, ce85) in enumerate(((3.5, 1.0), (3.75, 1.1))):
        rows.append({
            "t": (base + timedelta(minutes=15 * i)).isoformat(), "spot": 84.0,
            "expiry": EXPIRY,
            "rows": [[82.5, ce82, 0, 0, 0.7, 0, 0], [85.0, ce85, 0, 0, 1.9, 0, 0]],
        })
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    return path


def _patch_file_root(monkeypatch, tmp_path):
    from options_paper.replay_data import FileChainProvider

    monkeypatch.setattr(
        service, "FileChainProvider",
        lambda *a, **k: FileChainProvider(root=tmp_path),
    )


def test_serialize_mark_from_file_only_session(db, tmp_path, monkeypatch):
    """No DB snapshot: the composite (snapshot -> file) supplies the mark."""
    _patch_file_root(monkeypatch, tmp_path)
    _write_file_chain(tmp_path)
    position = _seed_open_position(db)

    payload = service.serialize_position(db, position)
    legs = {leg["strike"]: leg for leg in payload["legs"]}
    assert legs[82.5]["markPremium"] == pytest.approx(3.75)
    assert legs[82.5]["markSource"] == "file"
    assert legs[82.5]["markStale"] is False
    assert legs[82.5]["markTs"].startswith("2026-11-21")
    # Frozen clock 2026-11-22T10:00 IST minus the newest file print
    # 2026-11-21T09:30 IST = 24h30m.
    assert legs[82.5]["markAgeSec"] == 88200
    assert legs[85.0]["markPremium"] == pytest.approx(1.1)
    assert legs[85.0]["markSource"] == "file"


def test_composite_mark_prefers_newest_print_and_flags_stale_snapshot(
        db, tmp_path, monkeypatch):
    """Twin precedence: newest real print wins; >5d prints flag stale."""
    _patch_file_root(monkeypatch, tmp_path)
    position = _seed_open_position(db)
    db.add(OptionChainSnapshot(
        ts=datetime.fromisoformat(f"{SESSION}T09:55:00"),
        underlying=UNDERLYING, expiry=EXPIRY, strike=82.5, side="CE",
        ltp=9.9, iv=20.0, oi=1500, volume=90, spot=83.0,
        session_date=SESSION, quotes_live=False, iv_source="upstox",
    ))
    db.commit()

    # Snapshot only, ~5 days before the frozen clock: real but stale.
    payload = service.serialize_position(db, position)
    leg = next(item for item in payload["legs"] if item["strike"] == 82.5)
    assert leg["markPremium"] == pytest.approx(9.9)
    assert leg["markSource"] == "snapshot"
    assert leg["markStale"] is True

    # A newer recorded-file print beats the older snapshot print.
    _write_file_chain(tmp_path)
    payload = service.serialize_position(db, position)
    leg = next(item for item in payload["legs"] if item["strike"] == 82.5)
    assert leg["markPremium"] == pytest.approx(3.75)
    assert leg["markSource"] == "file"
    assert leg["markStale"] is False

    # A still-newer snapshot print wins back (snapshot priority on recency).
    db.add(OptionChainSnapshot(
        ts=datetime.fromisoformat("2026-11-22T09:00:00"),
        underlying=UNDERLYING, expiry=EXPIRY, strike=82.5, side="CE",
        ltp=4.4, iv=20.0, oi=1500, volume=90, spot=84.0,
        session_date="2026-11-22", quotes_live=False, iv_source="upstox",
    ))
    db.commit()
    payload = service.serialize_position(db, position)
    leg = next(item for item in payload["legs"] if item["strike"] == 82.5)
    assert leg["markPremium"] == pytest.approx(4.4)
    assert leg["markSource"] == "snapshot"


def test_close_without_any_mark_is_refused_not_booked_at_entry(
        db, tmp_path, monkeypatch):
    """No snapshot and no file print: refuse; an override still closes."""
    _patch_file_root(monkeypatch, tmp_path)  # empty tape root: no prints
    position = _seed_open_position(db)

    with pytest.raises(service.OrderError, match="no market mark"):
        service.close_position(db, position, None)
    db.refresh(position)
    assert position.status == "open"
    assert float(position.realized_pnl or 0.0) == 0.0

    closed = service.close_position(
        db, position, {"82.5-CE": 4.0, "85-CE": 1.2})
    assert closed["status"] == "closed"
    assert closed["realizedPnl"] > 0


def test_close_books_trades_row(auth_client, chain, db):
    position = _place(auth_client, _replay_order())["position"]
    response = auth_client.post(
        f"/api/options-paper/positions/{position['id']}/close",
        json={"premiums": {"82.5-CE": 4.0, "85-CE": 1.2}},
    )
    assert response.status_code == 200, response.text
    closed = response.json()
    assert closed["status"] == "closed"
    assert closed["closeReason"] == "MANUAL"
    assert closed["closedAt"]
    assert closed["realizedPnl"] > 0
    assert closed["unrealizedPnl"] == 0
    assert {leg["exitPremium"] for leg in closed["legs"]} == {4.0, 1.2}

    trades = db.query(Trade).all()
    assert len(trades) == 2
    assert {t.source for t in trades} == {"options_paper_replay"}
    assert {t.exit_reason for t in trades} == {"MANUAL"}
    assert all(t.symbol.startswith(UNDERLYING) for t in trades)
    assert all("manual exit:" in (t.notes or "") for t in trades)


def test_replay_sessions_from_snapshots(auth_client, chain):
    response = auth_client.get("/api/options-paper/replay/sessions")
    assert response.status_code == 200, response.text
    sessions = response.json()["sessions"]
    assert any(
        s["underlying"] == UNDERLYING and s["date"] == SESSION and s["expiry"] == EXPIRY
        for s in sessions
    )


def test_replay_frames_recomputed_for_position(auth_client, chain):
    position = _place(auth_client, _replay_order())["position"]
    response = auth_client.get(f"/api/options-paper/replay/{position['id']}")
    assert response.status_code == 200, response.text
    replay = response.json()
    assert replay["positionId"] == position["id"]
    assert replay["skipped"] is None
    assert len(replay["frames"]) >= 2
    assert replay["frames"][-1]["t"] >= replay["frames"][0]["t"]
    assert replay["summary"]["costs"] > 0
    assert replay["payoff"]["spots"]


def test_saved_position_replay_uses_booked_entry_premium(auth_client, chain, db):
    """Replay of a saved leg reprices from its BOOKED premium, not the fill bar.

    The stored 82.5-CE leg is booked at 1.0 (as an evening booking would
    be, against a 2.5 tape fill); saved-position replay must keep 1.0 for
    gross/net/entry-costs while the dry-run preview still derives 2.5
    from the fill bar.
    """
    from options_paper.costs import option_entry_cost

    position = _place(auth_client, _replay_order())["position"]
    url = f"/api/options-paper/replay/{position['id']}"
    before = auth_client.get(url).json()
    legs_before = {leg["key"]: leg for leg in before["legs"]}
    assert legs_before["82.5-CE"]["entryPremium"] == pytest.approx(2.5)

    stored = db.query(OptionPaperPosition).get(position["id"])
    for leg in stored.legs:
        if float(leg.strike) == 82.5:
            leg.entry_premium = 1.0
    db.commit()

    replay = auth_client.get(url).json()
    assert replay["skipped"] is None
    legs = {leg["key"]: leg for leg in replay["legs"]}
    assert legs["82.5-CE"]["entryPremium"] == pytest.approx(1.0)
    assert legs["85-CE"]["entryPremium"] == pytest.approx(0.9)
    # Last marks are the fixture's flat 2.5 / 0.9 prints, qty 1000 each:
    # gross = (2.5-1.0)*1000 - (0.9-0.9)*1000; costs at booked premiums.
    expected_costs = (
        option_entry_cost(1.0, 1000, is_short=False)["costs"]
        + option_entry_cost(0.9, 1000, is_short=True)["costs"]
    )
    assert replay["summary"]["total"] == pytest.approx(
        1500.0 - expected_costs, abs=0.02)
    assert replay["frames"][-1]["netPnl"] == pytest.approx(
        replay["summary"]["total"], abs=0.01)
    assert legs["82.5-CE"]["entryCosts"] == pytest.approx(
        option_entry_cost(1.0, 1000, is_short=False)["costs"], abs=0.01)

    # Preview of the same structure is unchanged: fill-bar pricing (2.5).
    preview = _place(auth_client, _replay_order(dryRun=True))["replay"]
    preview_legs = {leg["key"]: leg for leg in preview["legs"]}
    assert preview_legs["82.5-CE"]["entryPremium"] == pytest.approx(2.5)


def test_closed_position_default_replay_reconciles_to_realized(
        auth_client, chain, db):
    """Closed: default replay ends at closed_at with total == realized."""
    from options_paper.costs import option_round_trip_cost

    position = _place(auth_client, _replay_order())["position"]
    # Open pin: default replay is the open MTM (realized 0, no settled flag).
    open_replay = auth_client.get(
        f"/api/options-paper/replay/{position['id']}").json()
    assert open_replay["summary"]["realized"] == pytest.approx(0.0)
    assert open_replay["summary"]["unrealized"] == pytest.approx(
        open_replay["summary"]["total"])
    assert "settled" not in open_replay

    closed_response = auth_client.post(
        f"/api/options-paper/positions/{position['id']}/close", json={})
    assert closed_response.status_code == 200, closed_response.text
    closed = closed_response.json()

    # Round-trip at the last fixture marks (2.5 / 0.9 prints, entries equal).
    expected = round(
        option_round_trip_cost(2.5, 2.5, 1000)["net_pnl"]
        + option_round_trip_cost(0.9, 0.9, 1000, is_short=True)["net_pnl"], 2)

    replay = auth_client.get(
        f"/api/options-paper/replay/{position['id']}").json()
    assert replay["skipped"] is None
    assert replay["summary"]["realized"] == pytest.approx(expected, abs=0.02)
    assert replay["summary"]["total"] == pytest.approx(expected, abs=0.02)
    assert replay["summary"]["unrealized"] == pytest.approx(0.0)
    assert replay["summary"]["netIfClosed"] == pytest.approx(expected, abs=0.02)
    closed_instant = service._as_ist(datetime.fromisoformat(closed["closedAt"]))
    assert service._as_ist(
        datetime.fromisoformat(replay["summary"]["closedAt"])) == closed_instant
    assert replay["summary"]["realized"] == pytest.approx(
        closed["realizedPnl"], abs=0.02)
    assert all(
        service._as_ist(datetime.fromisoformat(frame["t"])) <= closed_instant
        for frame in replay["frames"])

    # Explicit endTs still wins: open MTM total plus the closed view.
    bounded = auth_client.get(
        f"/api/options-paper/replay/{position['id']}",
        params={"endTs": f"{SESSION}T09:49:00+05:30"}).json()
    assert bounded["summary"]["total"] == pytest.approx(
        bounded["frames"][-1]["netPnl"], abs=0.01)
    assert "netIfClosed" in bounded["summary"]


def test_expired_open_position_replay_settles_intrinsic(auth_client, chain, db):
    """Expired-but-open: default replay realized == intrinsic settlement."""
    from options_paper.costs import option_round_trip_cost

    position = _place(auth_client, _replay_order())["position"]
    stored = db.query(OptionPaperPosition).get(position["id"])
    stored.expiry = "2026-11-20"  # before the frozen clock's 2026-11-22
    db.query(OptionChainSnapshot).update(
        {"expiry": "2026-11-20"}, synchronize_session=False)
    db.commit()

    # Final spot is the fixture's flat 83.0 print.
    expected = round(
        option_round_trip_cost(2.5, 0.5, 1000)["net_pnl"]       # BUY 82.5 CE
        + option_round_trip_cost(0.9, 0.0, 1000, is_short=True)["net_pnl"],
        2)                                                      # SELL 85 CE

    replay = service.replay_for_position(db, stored)
    assert replay["skipped"] is None
    assert replay["settled"] is True
    assert replay["settlementSpot"] == pytest.approx(83.0)
    assert replay["summary"]["realized"] == pytest.approx(expected, abs=0.02)
    assert replay["summary"]["total"] == pytest.approx(expected, abs=0.02)
    assert replay["summary"]["unrealized"] == pytest.approx(0.0)
    assert replay["frames"]  # MTM curve still the recorded prints
    db.refresh(stored)
    assert stored.status == "open"  # replay shaping never settles the row

    # The real settlement path books the identical number.
    assert service.settle_expired(db) == 1
    db.refresh(stored)
    serialized = service.serialize_position(db, stored)
    assert serialized["realizedPnl"] == pytest.approx(expected, abs=0.02)
    assert replay["summary"]["realized"] == pytest.approx(
        serialized["realizedPnl"], abs=0.02)

    # Once settled (status expired), default replay keeps reconciling.
    settled_replay = service.replay_for_position(db, stored)
    assert settled_replay["settled"] is True
    assert settled_replay["summary"]["realized"] == pytest.approx(
        expected, abs=0.02)
    assert settled_replay["summary"]["total"] == pytest.approx(
        expected, abs=0.02)


def test_replay_payload_carries_leg_candles(auth_client, chain, db):
    result = _place(auth_client, _replay_order(dryRun=True))
    replay = result["replay"]
    assert replay["skipped"] is None
    assert isinstance(replay["legCandles"], dict)
    assert set(replay["legCandles"]) == {"82.5-CE", "85-CE"}
    for candles in replay["legCandles"].values():
        assert isinstance(candles, list) and candles
        assert set(candles[0]) == {"t", "o", "h", "l", "c"}


def test_replay_payload_carries_per_leg_entry_costs_and_frame_charges(auth_client, chain):
    from options_paper.costs import COSTS_VERSION, option_entry_cost

    replay = _place(auth_client, _replay_order(dryRun=True))["replay"]
    assert replay["skipped"] is None
    assert replay["maxProfitUnbounded"] is False
    assert replay["maxLossUnbounded"] is False

    legs = {leg["key"]: leg for leg in replay["legs"]}
    assert set(legs) == {"82.5-CE", "85-CE"}
    for leg in legs.values():
        expected = option_entry_cost(
            leg["entryPremium"], leg["qty"],
            is_short=(leg["action"] == "SELL"))
        assert leg["entryCosts"] == pytest.approx(expected["costs"], abs=0.01)
        assert set(leg["entryCostBreakdown"]) == {
            "brokerage", "txn", "sebi", "ipft", "gst", "stamp", "stt", "total"}
        assert leg["entryCostBreakdown"]["total"] == pytest.approx(
            leg["entryCosts"], abs=0.01)
        assert leg["costsVersion"] == COSTS_VERSION

    summary = replay["summary"]
    assert summary["entryCosts"] == pytest.approx(
        sum(leg["entryCosts"] for leg in legs.values()), abs=0.02)
    assert summary["costs"] == pytest.approx(summary["entryCosts"], abs=1e-9)
    assert summary["costsVersion"] == COSTS_VERSION

    frames = replay["frames"]
    assert frames[0]["chargesBooked"] == 0.0
    assert all(cell["entryCostsBooked"] == 0.0
               for cell in frames[0]["legs"].values())
    # Both legs fill on the second frame: the full entry cost lands there.
    assert frames[1]["chargesBooked"] == pytest.approx(
        summary["entryCosts"], abs=0.01)
    assert frames[1]["grossPnl"] == 0.0
    last = frames[-1]
    assert last["chargesBooked"] == pytest.approx(
        summary["entryCosts"], abs=0.01)
    assert set(last["legs"]) == set(last["marks"])
    for key, cell in last["legs"].items():
        assert cell["entryCostsBooked"] == pytest.approx(
            legs[key]["entryCosts"], abs=0.01)
        assert cell["netPnl"] == pytest.approx(
            cell["grossPnl"] - cell["entryCostsBooked"], abs=0.02)
    assert last["netPnl"] == pytest.approx(
        sum(cell["netPnl"] for cell in last["legs"].values()), abs=0.02)
    drawdowns = [frame["maxDrawdown"] for frame in frames]
    assert drawdowns == sorted(drawdowns)
    # Exit costs stay summary-bound (the dry-run preview's closed view).
    assert all("exitCosts" not in frame for frame in frames)
    assert set(summary["exitCostsByLeg"]) == set(legs)
    assert set(summary["netIfClosedByLeg"]) == set(legs)
    assert sum(summary["exitCostsByLeg"].values()) == pytest.approx(
        summary["exitCosts"], abs=0.02)
    assert sum(summary["netIfClosedByLeg"].values()) == pytest.approx(
        summary["netIfClosed"], abs=0.02)


def test_closed_at_view_keys_exit_costs_by_leg_key_not_position():
    """Marks are looked up by leg key; dict order must not reprice a leg."""
    from options_paper.costs import option_entry_cost, option_round_trip_cost
    from options_paper.multi_day_replay import ReplayResult

    # Leg order is the reverse of the marks dict order on purpose: the old
    # positional zip would price the 85 leg at the 82.5 mark and vice versa.
    result = ReplayResult(
        legs=[
            {"key": "85-CE", "action": "BUY", "opt": "CE", "strike": 85.0,
             "qty": 10, "entryPremium": 1.0},
            {"key": "82.5-CE", "action": "BUY", "opt": "CE", "strike": 82.5,
             "qty": 10, "entryPremium": 2.5},
        ],
        frames=[{
            "t": f"{SESSION}T09:50:00+05:30", "priced": True,
            "marks": {"82.5-CE": 4.0, "85-CE": 0.5},
        }],
    )
    view = service._closed_at_view(
        result, datetime.fromisoformat(f"{SESSION}T09:50:00+05:30"))

    expected = {}
    for key, entry_px, exit_px in (("85-CE", 1.0, 0.5), ("82.5-CE", 2.5, 4.0)):
        trip = option_round_trip_cost(entry_px, exit_px, 10)
        entry = option_entry_cost(entry_px, 10)
        expected[key] = (trip["costs"] - entry["costs"], trip["net_pnl"])
        assert view["exitCostsByLeg"][key] == pytest.approx(
            expected[key][0], abs=0.01)
        assert view["netIfClosedByLeg"][key] == pytest.approx(
            expected[key][1], abs=0.01)
    assert view["exitCosts"] == pytest.approx(
        sum(item[0] for item in expected.values()), abs=0.02)
    assert view["netIfClosed"] == pytest.approx(
        sum(item[1] for item in expected.values()), abs=0.02)


def test_shape_replay_and_schema_derive_unbounded_from_none():
    from api.options_paper.schemas import OptionReplayResultOut
    from options_paper.multi_day_replay import ReplayResult

    payload = service._shape_replay(ReplayResult(max_profit=None, max_loss=-5.0))
    assert payload["maxProfit"] is None
    assert payload["maxProfitUnbounded"] is True
    assert payload["maxLoss"] == pytest.approx(-5.0, abs=1e-9)
    assert payload["maxLossUnbounded"] is False

    derived = OptionReplayResultOut(maxProfit=None, maxLoss=-5.0)
    assert derived.maxProfit is None
    assert derived.maxProfitUnbounded is True
    assert derived.maxLossUnbounded is False

    explicit = OptionReplayResultOut(
        maxProfit=None, maxLoss=None, maxProfitUnbounded=False)
    assert explicit.maxProfitUnbounded is False
    assert explicit.maxLossUnbounded is True


def test_shape_replay_drops_wire_duplicates_only():
    """Slimming lives in the wire shape; the engine result keeps its fields."""
    from options_paper.multi_day_replay import ReplayResult

    result = ReplayResult(
        frames=[{
            "t": f"{SESSION}T09:50:00+05:30", "spot": 83.0, "marks": {},
            "active": {}, "priced": True, "netPnl": 1.5,
            "spotObservedAt": f"{SESSION}T09:50:00+05:30",
            "markObservedAt": {}, "equity": 1.5, "netDebit": 10.0,
        }],
        path=[{"t": f"{SESSION}T09:50:00+05:30", "pnl": 1.5}],
        coverage={"frames": 1},
        payoff={"spots": [80.0, 90.0], "expiry": [-5.0, 5.0]},
    )
    payload = service._shape_replay(result)

    for dropped in ("path", "stats", "costsTotal", "realized", "unrealized", "total"):
        assert dropped not in payload
    assert "coverage" not in payload["summary"]
    frame = payload["frames"][0]
    for dropped in ("equity", "netDebit"):
        assert dropped not in frame
    # Observed-at stamps pass through verbatim (Lane B contract supersedes
    # the earlier slimming pin for these fields).
    assert frame["spotObservedAt"] == f"{SESSION}T09:50:00+05:30"
    assert frame["markObservedAt"] == {}
    # Canonical values survive: summary money, payoff spots/expiry, coverage.
    assert payload["summary"]["total"] == pytest.approx(0.0)
    assert payload["payoff"]["spots"] == [80.0, 90.0]
    assert payload["coverage"]["frames"] == 1
    assert frame["netPnl"] == 1.5


def test_replay_end_ts_clamps_frames_and_marks(auth_client, chain, db):
    position = _place(auth_client, _replay_order())["position"]
    db.add(OptionChainSnapshot(
        ts=datetime.fromisoformat(f"{SESSION}T09:55:00"),
        underlying=UNDERLYING, expiry=EXPIRY, strike=82.5, side="CE",
        ltp=99.0, iv=20.0, oi=1500, volume=90, spot=200.0,
        session_date=SESSION, quotes_live=False, iv_source="upstox",
    ))
    db.commit()

    end = f"{SESSION}T09:49:00+05:30"
    response = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": end}
    )
    assert response.status_code == 200, response.text
    replay = response.json()
    assert replay["endTs"] == end
    assert replay["summary"]["closedAt"] == end
    assert all(frame["t"] <= end for frame in replay["frames"])
    assert replay["frames"][-1]["t"] <= end
    # The 09:55 print is after the bound and must not leak into a mark.
    assert replay["frames"][-1]["marks"]["82.5-CE"] == 2.5
    assert replay["summary"]["total"] == replay["frames"][-1]["netPnl"]


def test_replay_end_ts_before_first_mark_is_400(auth_client, chain):
    position = _place(auth_client, _replay_order())["position"]
    response = auth_client.get(
        f"/api/options-paper/replay/{position['id']}",
        params={"endTs": f"{SESSION}T09:40:00+05:30"},
    )
    assert response.status_code == 400, response.text
    assert "endts" in response.json()["detail"].lower()


def test_replay_end_ts_summary_books_exit_costs(auth_client, chain):
    position = _place(auth_client, _replay_order())["position"]
    response = auth_client.get(
        f"/api/options-paper/replay/{position['id']}",
        params={"endTs": f"{SESSION}T09:50:00+05:30"},
    )
    assert response.status_code == 200, response.text
    summary = response.json()["summary"]
    assert summary["exitCosts"] > 0
    assert summary["netIfClosed"] == pytest.approx(
        summary["total"] - summary["exitCosts"], abs=0.05
    )
    assert summary["netIfClosed"] < summary["total"]
    assert summary["markPriced"] is True
    assert summary["markAt"] == f"{SESSION}T09:50:00+05:30"


def test_replay_end_ts_beyond_last_frame_clamps_to_last_frame(auth_client, chain):
    position = _place(auth_client, _replay_order())["position"]
    # The chain fixture ends at 09:50; 15:50 is hours past the last frame,
    # like the frontend's now-clock bound after the close.
    last = f"{SESSION}T09:50:00+05:30"
    beyond_end = f"{SESSION}T15:50:00+05:30"

    at_last = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": last}
    )
    assert at_last.status_code == 200, at_last.text
    beyond = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": beyond_end}
    )
    assert beyond.status_code == 200, beyond.text

    at_last = at_last.json()
    beyond = beyond.json()
    assert beyond["frames"] == at_last["frames"]
    assert beyond["summary"] == at_last["summary"]
    assert beyond["coverage"] == at_last["coverage"]
    assert beyond["summary"]["closedAt"] == last
    assert beyond["endTs"] == last

    # Within the recorded range the requested bound is unchanged.
    within_end = f"{SESSION}T09:49:00+05:30"
    within = auth_client.get(
        f"/api/options-paper/replay/{position['id']}", params={"endTs": within_end}
    )
    assert within.status_code == 200, within.text
    within = within.json()
    assert within["endTs"] == within_end
    assert within["summary"]["closedAt"] == within_end
    assert len(within["frames"]) == 3


def test_preview_end_ts_beyond_last_frame_clamps_closed_view(auth_client, chain):
    last = f"{SESSION}T09:50:00+05:30"
    beyond_end = f"{SESSION}T15:50:00+05:30"

    at_last = _place(auth_client, _replay_order(dryRun=True, endTs=last))["replay"]
    beyond = _place(
        auth_client, _replay_order(dryRun=True, endTs=beyond_end))["replay"]

    assert beyond["frames"] == at_last["frames"]
    assert beyond["summary"] == at_last["summary"]
    assert beyond["summary"]["closedAt"] == last
    assert beyond["endTs"] == last


def test_order_request_parses_end_ts_camel_and_snake():
    from api.options_paper.schemas import OptionPaperOrderRequest

    base = _replay_order()
    camel = OptionPaperOrderRequest(**{**base, "endTs": "2026-11-17T09:49:00+05:30"})
    snake = OptionPaperOrderRequest(
        **{**base, "end_ts": "2026-11-17T09:49:00+05:30"})
    assert camel.end_ts.isoformat() == "2026-11-17T09:49:00+05:30"
    assert snake.end_ts == camel.end_ts
    assert OptionPaperOrderRequest(**base).end_ts is None


def test_preview_end_ts_bounds_frames_and_carries_closed_view(auth_client, chain, db):
    unbounded = _place(auth_client, _replay_order(dryRun=True))["replay"]
    assert len(unbounded["frames"]) == 4
    assert unbounded["summary"]["markAt"] == unbounded["frames"][-1]["t"]
    assert unbounded["summary"]["markAt"].startswith(f"{SESSION}T09:50")

    end = f"{SESSION}T09:49:00+05:30"
    result = _place(auth_client, _replay_order(dryRun=True, endTs=end))
    replay = result["replay"]
    assert result["dryRun"] is True
    assert replay["endTs"] == end
    assert len(replay["frames"]) == 3
    assert all(frame["t"] <= end for frame in replay["frames"])
    assert replay["frames"][-1]["t"].startswith(f"{SESSION}T09:49")

    summary = replay["summary"]
    assert summary["closedAt"] == end
    assert summary["markAt"] == replay["frames"][-1]["t"]
    assert summary["markPriced"] is True
    assert summary["exitCosts"] > 0
    assert summary["netIfClosed"] == pytest.approx(
        summary["total"] - summary["exitCosts"], abs=0.05
    )
    assert summary["netIfClosed"] < summary["total"]

    coverage = replay["coverage"]
    assert coverage["frames"] == 3
    assert coverage["expectedFrames"] == 3
    assert coverage["cadenceSec"] == 60
    assert coverage["distinctDays"] == 1
    assert coverage["marketState"] == "open"
    assert "snapshot" in coverage["source"]
    assert replay["skippedCode"] is None
    assert db.query(OptionPaperPosition).count() == 0


def test_marks_never_use_a_print_after_as_of(auth_client, chain, db):
    position = _place(auth_client, _replay_order())["position"]
    db.add(OptionChainSnapshot(
        ts=datetime.fromisoformat("2026-11-22T10:05:00"),
        underlying=UNDERLYING, expiry=EXPIRY, strike=82.5, side="CE",
        ltp=99.0, iv=20.0, oi=1500, volume=90, spot=200.0,
        session_date="2026-11-22", quotes_live=False, iv_source="upstox",
    ))
    db.commit()

    rows = auth_client.get("/api/options-paper/positions?status=open").json()["positions"]
    marked = next(leg for leg in rows[0]["legs"] if leg["strike"] == 82.5)
    assert marked["markPremium"] == 2.5
    assert rows[0]["markSpot"] == 83.0

    closed = auth_client.post(
        f"/api/options-paper/positions/{position['id']}/close", json={}
    )
    assert closed.status_code == 200, closed.text
    leg = next(leg for leg in closed.json()["legs"] if leg["strike"] == 82.5)
    assert leg["exitPremium"] == 2.5


def test_replay_entry_on_missing_session_rejects_stale_chain(auth_client, chain, db):
    response = auth_client.post(
        "/api/options-paper/orders",
        json=_order(
            source="replay", entryTs="2026-11-18T09:47:00+05:30"
        ),
    )
    assert response.status_code == 400, response.text
    detail = response.json()["detail"].lower()
    assert "stale prior-day chain" in detail
    assert "session" in detail
    assert db.query(OptionPaperPosition).count() == 0


def test_replay_sessions_reports_distinct_frames(auth_client, chain):
    sessions = auth_client.get("/api/options-paper/replay/sessions").json()["sessions"]
    row = next(
        s for s in sessions
        if s["underlying"] == UNDERLYING and s["date"] == SESSION
        and s["expiry"] == EXPIRY
    )
    # Four timestamps carry a 2-strike x 2-side ladder (16 rows).
    assert row["frames"] == 4
    assert row["usableFrames"] == 4
    assert row["firstTs"] == f"{SESSION}T09:47:00+05:30"
    assert row["lastTs"] == f"{SESSION}T09:50:00+05:30"
    assert row["replayable"] is True


def test_replay_sessions_usable_frames_are_per_expiry(auth_client, db):
    other_expiry = "2026-11-30"
    unpriced_expiry = "2026-12-07"

    def add(minute, expiry, ltp):
        db.add(OptionChainSnapshot(
            ts=datetime.fromisoformat(f"{SESSION}T09:{minute}:00"),
            underlying=UNDERLYING, expiry=expiry, strike=82.5, side="CE",
            ltp=ltp, iv=18.0, oi=1200, volume=80, spot=83.0,
            session_date=SESSION, quotes_live=False, iv_source="upstox",
        ))

    for minute in ("47", "48", "49", "50"):
        add(minute, EXPIRY, 2.5)
    for minute in ("48", "50"):
        add(minute, other_expiry, 1.1)
    add("47", other_expiry, 0.0)
    add("51", other_expiry, 0.0)
    for minute in ("47", "49"):
        add(minute, unpriced_expiry, 0.0)
    db.commit()

    sessions = auth_client.get("/api/options-paper/replay/sessions").json()["sessions"]
    by_expiry = {
        s["expiry"]: s for s in sessions
        if s["underlying"] == UNDERLYING and s["date"] == SESSION
    }
    # `frames` stays pooled across expiries: five distinct timestamps that day.
    assert by_expiry[EXPIRY]["frames"] == 5
    assert by_expiry[EXPIRY]["usableFrames"] == 4
    assert by_expiry[EXPIRY]["firstTs"] == f"{SESSION}T09:47:00+05:30"
    assert by_expiry[EXPIRY]["lastTs"] == f"{SESSION}T09:50:00+05:30"

    assert by_expiry[other_expiry]["frames"] == 5
    assert by_expiry[other_expiry]["usableFrames"] == 2
    assert by_expiry[other_expiry]["firstTs"] == f"{SESSION}T09:48:00+05:30"
    assert by_expiry[other_expiry]["lastTs"] == f"{SESSION}T09:50:00+05:30"

    assert by_expiry[unpriced_expiry]["frames"] == 5
    assert by_expiry[unpriced_expiry]["usableFrames"] == 0
    assert by_expiry[unpriced_expiry]["firstTs"] is None
    assert by_expiry[unpriced_expiry]["lastTs"] is None


def test_replay_sessions_omits_non_replayable_session(auth_client, db):
    for offset in range(2):
        ts = datetime.fromisoformat(f"{SESSION}T09:{47 + offset}:00")
        for side, ltp in (("CE", 2.5), ("PE", 0.7)):
            db.add(OptionChainSnapshot(
                ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=82.5,
                side=side, ltp=ltp, iv=18.0, oi=1200, volume=80,
                spot=83.0, session_date=SESSION, quotes_live=False,
                iv_source="upstox",
            ))
    db.commit()

    sessions = auth_client.get("/api/options-paper/replay/sessions").json()["sessions"]
    assert not any(
        s["underlying"] == UNDERLYING and s["date"] == SESSION for s in sessions
    )


def test_replay_sessions_underlying_filter_matches_full_list(
        auth_client, chain, db, tmp_path, monkeypatch):
    # Isolate from the real recorded-tape tree: DB-snapshot sessions only
    # (the unpatched full-list compute parses every real day file, ~20s).
    from options_paper.replay_data import FileChainProvider

    monkeypatch.setattr(
        service, "FileChainProvider",
        lambda *a, **k: FileChainProvider(root=tmp_path),
    )
    monkeypatch.setattr(service, "available_sessions", lambda *a, **k: [SESSION])
    # A second replayable underlying so the filter has something to exclude.
    for offset in range(4):
        ts = datetime.fromisoformat(f"{SESSION}T09:{47 + offset}:00")
        db.add(OptionChainSnapshot(
            ts=ts, underlying="RELIANCE", expiry=EXPIRY, strike=1300.0,
            side="CE", ltp=12.0, iv=18.0, oi=900, volume=40, spot=1300.0,
            session_date=SESSION, quotes_live=False, iv_source="upstox",
        ))
    db.commit()

    full = auth_client.get("/api/options-paper/replay/sessions").json()["sessions"]
    assert {s["underlying"] for s in full} >= {UNDERLYING, "RELIANCE"}

    filtered = auth_client.get(
        "/api/options-paper/replay/sessions", params={"underlying": UNDERLYING}
    )
    assert filtered.status_code == 200, filtered.text
    filtered = filtered.json()["sessions"]
    # Server-side filter == full list filtered client-side, exactly.
    assert filtered == [s for s in full if s["underlying"] == UNDERLYING]
    assert filtered and all(s["underlying"] == UNDERLYING for s in filtered)

    # Case-insensitive symbol, and a valid-but-unknown symbol is an empty
    # list (not an error); a path-traversal attempt is a 400.
    lowered = auth_client.get(
        "/api/options-paper/replay/sessions", params={"underlying": "irfc"}
    ).json()["sessions"]
    assert lowered == filtered
    unknown = auth_client.get(
        "/api/options-paper/replay/sessions", params={"underlying": "ZZTOP"}
    )
    assert unknown.status_code == 200 and unknown.json()["sessions"] == []
    hostile = auth_client.get(
        "/api/options-paper/replay/sessions", params={"underlying": "../IRFC"}
    )
    assert hostile.status_code == 400, hostile.text


def test_chain_at_returns_tuple_legs(auth_client, chain):
    response = auth_client.get(
        "/api/options-paper/chain-at",
        params={"underlying": UNDERLYING, "date": SESSION, "time": "09:48"},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["expiry"] == EXPIRY
    assert payload["spot"] == 83.0
    assert payload["source"] == "snapshot"
    assert len(payload["legs"]) == 2
    row = next(row for row in payload["legs"] if row[0] == 82.5)
    assert row[1] == 2.5  # CE LTP


def test_wrong_user_cannot_read_or_close(auth_client, chain, db):
    position = _place(auth_client, _replay_order())["position"]
    other = User(
        id=2, email="other@example.com", hashed_password="x",
        display_name="Other", is_active=True,
    )
    db.add(other)
    db.commit()

    app.dependency_overrides[get_current_user] = lambda: other
    try:
        assert auth_client.get(f"/api/options-paper/positions/{position['id']}").status_code == 404
        assert auth_client.post(
            f"/api/options-paper/positions/{position['id']}/close", json={}
        ).status_code == 404
        assert auth_client.get(f"/api/options-paper/replay/{position['id']}").status_code == 404
    finally:
        app.dependency_overrides[get_current_user] = lambda: db.query(User).filter(User.id == 1).one()


# ---------------------------------------------------------------------------
# Lot-size resolution: the CURRENT expiry's lot, never the smallest historical
# ---------------------------------------------------------------------------
def _live_rows(*pairs):
    """Hand-built ``api.options_underlying._listing`` rows for one symbol."""
    return [{"date": date, "lot_size": lot} for date, lot in pairs]


@pytest.mark.parametrize("symbol,rows,expected", [
    # The nearer/default expiry is authoritative; later expiries can carry a
    # different lot (e.g. CROMPTON 2325 in Jan/Feb, current 2150).
    ("KAYNES", _live_rows(("2027-01-21", 150), ("2027-02-18", 150)), 150),
    ("CROMPTON", _live_rows(("2027-01-21", 2150), ("2027-02-18", 2325)), 2150),
    ("TATAELXSI", _live_rows(("2027-01-21", 125), ("2027-02-18", 175)), 125),
    ("HINDZINC", _live_rows(("2027-01-21", 1225)), 1225),
])
def test_lot_uses_live_default_expiry_for_non_static_symbols(
    db, monkeypatch, symbol, rows, expected
):
    from options_paper.spec import get_lot as real_get_lot

    monkeypatch.setattr(service, "get_lot", real_get_lot)
    monkeypatch.setattr(spec, "_live_listing", lambda sym: rows)
    assert service._lot_size(db, symbol) == expected


@pytest.mark.parametrize("symbol,rows,expected", [
    # Master rows carrying several historical expiries: the NEWEST expiry
    # encoded in trading_symbol wins, not the smallest lot (100/1800/100).
    ("KAYNES", [
        ("KAYNES 150 CE 17 DEC 26", 100),
        ("KAYNES 150 CE 28 JUL 27", 150),
    ], 150),
    ("CROMPTON", [
        ("CROMPTON 2150 CE 17 DEC 26", 1800),
        ("CROMPTON 2150 CE 28 JUL 27", 2150),
    ], 2150),
    ("TATAELXSI", [
        ("TATAELXSI 125 CE 17 DEC 26", 100),
        ("TATAELXSI 125 CE 28 JUL 27", 125),
    ], 125),
])
def test_master_fallback_prefers_newest_trading_symbol_expiry(
    db, monkeypatch, symbol, rows, expected
):
    def _missing(_symbol):
        raise KeyError(_symbol)

    monkeypatch.setattr(service, "get_lot", _missing)
    for trading_symbol, lot in rows:
        db.add(Instrument(
            instrument_key=f"NSE_FO|{symbol}|{trading_symbol}",
            trading_symbol=trading_symbol, name="", exchange="NSE",
            segment="NSE_FO", lot_size=lot,
        ))
    db.flush()
    assert service._lot_size(db, symbol) == expected


@pytest.mark.parametrize("symbol,expected", [("IRFC", 5425), ("NIFTY", 65)])
def test_static_lots_remain_authoritative(symbol, expected):
    assert spec.get_lot(symbol) == expected


def test_unknown_symbol_still_raises_from_spec(db, monkeypatch):
    monkeypatch.setattr(spec, "_lookup_master_lot", lambda symbol: None)
    with pytest.raises(KeyError):
        spec.get_lot("UNKNOWNXYZ")
    monkeypatch.setattr(service, "get_lot", spec.get_lot)
    with pytest.raises(service.OrderError, match="no verified lot size"):
        service._lot_size(db, "UNKNOWNXYZ")


# ---------------------------------------------------------------------------
# R6/R8/R9/R11/R12 root-cause sweep (service layer)
# ---------------------------------------------------------------------------
def test_live_order_at_closed_market_flags_market_closed(
        auth_client, monkeypatch):
    """R6 fallback (gate broke 5 api pins incl. validation masking):
    after-hours live booking succeeds but is flagged marketClosed."""
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    # Frozen clock is Sunday 2026-11-22 10:00 IST: market closed, no entryTs.
    result = _place(auth_client, _order())
    assert result["position"]["marketClosed"] is True

    got = auth_client.get(
        f"/api/options-paper/positions/{result['position']['id']}").json()
    assert got["marketClosed"] is True


def test_live_order_future_entry_ts_not_flagged(auth_client, monkeypatch):
    """R6 exception hatch: an explicit future entry time is not flagged."""
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    result = _place(auth_client, _order(entryTs="2026-11-23T09:15:00+05:30"))
    assert result["position"].get("marketClosed") in (None, False)


def test_serialize_leg_entry_costs_wire(db):
    """R8: per-leg entryCosts/costsVersion/breakdown from stored premium;
    stored costs_est surfaces when present, computed only when missing."""
    from options_paper.costs import COSTS_VERSION, option_entry_cost

    position = _seed_open_position(db)  # costs_est=0.0 legacy-missing
    payload = service.serialize_position(db, position)
    legs = {leg["strike"]: leg for leg in payload["legs"]}
    expected = option_entry_cost(2.5, 1000, is_short=False)
    assert legs[82.5]["entryCosts"] == pytest.approx(expected["costs"], abs=0.01)
    assert legs[82.5]["costsVersion"] == COSTS_VERSION
    assert set(legs[82.5]["entryCostBreakdown"]) == {
        "brokerage", "txn", "sebi", "ipft", "gst", "stamp", "stt", "total"}
    assert legs[82.5]["entryCostBreakdown"]["total"] == pytest.approx(
        legs[82.5]["entryCosts"], abs=0.01)
    assert payload["costsEst"] == pytest.approx(
        sum(leg["entryCosts"] for leg in payload["legs"]), abs=0.02)

    position.costs_est = 123.45
    db.commit()
    payload = service.serialize_position(db, position)
    assert payload["costsEst"] == pytest.approx(123.45)


def test_live_slippage_ticks_convert_to_points(auth_client, monkeypatch):
    """R8: slippageTicks are TICKS (0.05pts each), not raw rupees."""
    monkeypatch.setattr("api.options._fetch_chain_rows", _live_chain())
    result = _place(auth_client, _order(slippageTicks=2))
    legs = {leg["strike"]: leg for leg in result["position"]["legs"]}
    assert legs[82.5]["entryPremium"] == pytest.approx(2.6)   # 2.5 + 2*0.05
    assert legs[85.0]["entryPremium"] == pytest.approx(0.8)   # 0.9 - 2*0.05
    assert result["position"]["slippageTicks"] == pytest.approx(2)
    assert result["position"]["slippagePoints"] == pytest.approx(0.1)


def test_replay_preview_slippage_ticks_convert(auth_client, chain):
    """R8: replay preview applies tick->points conversion too."""
    preview = _place(
        auth_client, _replay_order(dryRun=True, slippageTicks=2))["replay"]
    legs = {leg["key"]: leg for leg in preview["legs"]}
    assert legs["82.5-CE"]["entryPremium"] == pytest.approx(2.6)
    assert legs["85-CE"]["entryPremium"] == pytest.approx(0.8)


def test_serialize_timestamps_aware_ist(db):
    """R9: entry/mark/created timestamps serialize with +05:30 offset."""
    position = _seed_open_position(db)
    payload = service.serialize_position(db, position)
    assert payload["entryTs"].endswith("+05:30")
    assert payload["createdAt"].endswith("+05:30")
    for leg in payload["legs"]:
        assert leg["entryTs"].endswith("+05:30")
        assert leg["markTs"].endswith("+05:30")
    direct = position.to_dict()
    assert direct["entryTs"].endswith("+05:30")
    assert direct["createdAt"].endswith("+05:30")


def test_serialize_markspot_from_file_with_observed_at(
        db, tmp_path, monkeypatch):
    """R11: markSpot follows the composite spot; spotObservedAt additive."""
    _patch_file_root(monkeypatch, tmp_path)
    _write_file_chain(tmp_path)  # spot 84.0 on 2026-11-21, no DB rows
    position = _seed_open_position(db)
    payload = service.serialize_position(db, position)
    assert payload["markSpot"] == pytest.approx(84.0)
    assert payload["spotObservedAt"].startswith("2026-11-21")


def test_serialize_leg_fill_time(db):
    """R12: fillTime surfaces the leg entry time (no fill column exists)."""
    position = _seed_open_position(db)
    payload = service.serialize_position(db, position)
    for leg in payload["legs"]:
        assert leg["fillTime"] == payload["entryTs"]
    leg = position.legs[0]
    from datetime import timedelta

    leg.entry_ts = datetime.fromisoformat(ENTRY_TS) + timedelta(hours=1)
    db.commit()
    payload = service.serialize_position(db, position)
    first = next(item for item in payload["legs"] if item["id"] == leg.id)
    assert first["fillTime"].startswith("2026-11-17T10:47")
    assert first["fillTime"].endswith("+05:30")


def test_replay_frames_carry_observed_at_passthrough(auth_client, chain):
    """Lane B contract: _shape_replay passes observed-at/source verbatim."""
    replay = _place(auth_client, _replay_order(dryRun=True))["replay"]
    frame = replay["frames"][0]
    assert "spotObservedAt" in frame
    assert "markObservedAt" in frame
    assert frame["markSource"]["82.5-CE"] == "snapshot"

