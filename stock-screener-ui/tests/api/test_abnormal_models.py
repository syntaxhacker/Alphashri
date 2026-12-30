"""Persistence contract for the abnormal-radar models (insert/query/unique)."""
from datetime import datetime

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

import config
from db.models import (
    AbnormalEvent,
    AbnormalQuoteSnapshot,
    FnoDebutCohort,
    LinkedHoldingEdge,
)

pytestmark = pytest.mark.unit

IST_TS = datetime(2026, 12, 30, 10, 15, tzinfo=config.IST)


@pytest.fixture
def session_factory(test_engine):
    return sessionmaker(autocommit=False, autoflush=False, bind=test_engine)


def test_abnormal_quote_snapshot_insert_and_query(session_factory):
    with session_factory() as db:
        row = AbnormalQuoteSnapshot(
            instrument_key="NSE_EQ|INE002A01018",
            symbol="RELIANCE",
            ts=IST_TS,
            source="upstox",
            as_of="2026-12-30T10:15:00+05:30",
            latency_seconds=1.2,
            delayed=False,
            ltp=1420.5,
            prev_close=1400.0,
            open=1402.0,
            high=1425.0,
            low=1400.5,
            close=1420.5,
            volume=250000.0,
            vwap=1412.25,
            net_change=20.5,
            change_pct=1.46,
            lower_circuit_limit=1260.0,
            upper_circuit_limit=1540.0,
            circuit_status="none",
            total_buy_quantity=12000.0,
            total_sell_quantity=9000.0,
            best_bid_qty=500.0,
            best_ask_qty=450.0,
            buy_levels_json='[{"price": 1420.0, "qty": 500}]',
            sell_levels_json='[{"price": 1420.5, "qty": 450}]',
            oi=100000.0,
            previous_oi=98000.0,
            year_high=1600.0,
            year_low=1200.0,
            cas_eligible=True,
            indicative_imbalance_quantity_total=3000.0,
        )
        db.add(row)
        db.commit()
        db.refresh(row)

        found = (
            db.query(AbnormalQuoteSnapshot)
            .filter(
                AbnormalQuoteSnapshot.symbol == "RELIANCE",
                AbnormalQuoteSnapshot.instrument_key == "NSE_EQ|INE002A01018",
                AbnormalQuoteSnapshot.ts == IST_TS,
            )
            .one()
        )
        assert found.id == row.id
        assert found.delayed is False
        assert found.ltp == 1420.5
        assert found.circuit_status == "none"
        assert found.cas_eligible is True
        assert found.indicative_imbalance_quantity_total == 3000.0
        assert '"price": 1420.0' in found.buy_levels_json
        assert found.to_dict()["symbol"] == "RELIANCE"


def test_abnormal_event_insert_query_and_dedupe(session_factory):
    with session_factory() as db:
        row = AbnormalEvent(
            dedupe_key="2026-12-30:price_spike:RELIANCE",
            symbol="RELIANCE",
            instrument_key="NSE_EQ|INE002A01018",
            rule_id="price_spike",
            severity="high",
            direction="up",
            state="active",
            title="RELIANCE price spike",
            body="Unusual move",
            evidence_json='{"change_pct": 8.2}',
            score=87.5,
            session_date="2026-12-30",
            occurred_at=IST_TS,
        )
        db.add(row)
        db.commit()
        db.refresh(row)

        found = db.query(AbnormalEvent).filter_by(dedupe_key=row.dedupe_key).one()
        assert found.symbol == "RELIANCE"
        assert found.rule_id == "price_spike"
        assert found.state == "active"
        assert found.resolved_at is None
        assert found.to_dict()["score"] == 87.5

        db.add(
            AbnormalEvent(
                dedupe_key=row.dedupe_key,
                symbol="RELIANCE",
                rule_id="price_spike",
                severity="high",
                title="duplicate",
                occurred_at=IST_TS,
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
        assert db.query(AbnormalEvent).count() == 1


def test_fno_debut_cohort_insert_query_and_dedupe(session_factory):
    with session_factory() as db:
        row = FnoDebutCohort(
            symbol="NETWEB",
            instrument_key="NSE_EQ|INE201B01019",
            effective_date="2026-12-30",
            lot_size=500,
            source="upstox",
            as_of="2026-12-30",
        )
        db.add(row)
        db.commit()
        db.refresh(row)

        found = db.query(FnoDebutCohort).filter_by(symbol="NETWEB").one()
        assert found.effective_date == "2026-12-30"
        assert found.lot_size == 500
        assert found.to_dict()["source"] == "upstox"

        db.add(
            FnoDebutCohort(
                symbol="NETWEB",
                effective_date="2026-12-31",
                lot_size=600,
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
        assert db.query(FnoDebutCohort).count() == 1


def test_linked_holding_edge_insert_query_and_dedupe(session_factory):
    with session_factory() as db:
        row = LinkedHoldingEdge(
            source_symbol="NETWEB",
            linked_symbol="HCLTECH",
            relation="promoter_group",
            detail="Shared promoter",
            source="upstox",
            as_of="2026-12-30",
        )
        db.add(row)
        db.commit()
        db.refresh(row)

        found = (
            db.query(LinkedHoldingEdge)
            .filter_by(source_symbol="NETWEB", linked_symbol="HCLTECH")
            .one()
        )
        assert found.relation == "promoter_group"
        assert found.detail == "Shared promoter"

        # A different relation on the same symbol pair is allowed.
        db.add(
            LinkedHoldingEdge(
                source_symbol="NETWEB",
                linked_symbol="HCLTECH",
                relation="sector_peer",
            )
        )
        db.commit()
        assert db.query(LinkedHoldingEdge).count() == 2

        db.add(
            LinkedHoldingEdge(
                source_symbol="NETWEB",
                linked_symbol="HCLTECH",
                relation="promoter_group",
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
        assert db.query(LinkedHoldingEdge).count() == 2


def test_migration_chain_validation_passes():
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    result = subprocess.run(
        [sys.executable, "scripts/validate_migrations.py"],
        cwd=root,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK: All" in result.stdout
