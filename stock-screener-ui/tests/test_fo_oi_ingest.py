"""Unit tests for scripts/ingest_fo_oi.py (UDIFF parse/aggregate/quadrant,
no network). Fixture rows are trimmed verbatim from the real
BhavCopy_NSE_FO_0_0_0_20261214_F_0000.csv."""
import sys
from datetime import date
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ingest_fo_oi as ingest  # noqa: E402

pytestmark = pytest.mark.unit

HEADER = (
    "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,"
    "FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,"
    "LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,"
    "TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4"
)
FIXTURE = "\n".join(
    [
        HEADER,
        # ABCAPITAL STF x3 expiries (2026-12-14 file, verbatim)
        "2026-12-14,2026-12-14,FO,NSE,STF,54754,,ABCAPITAL,,2027-01-25,2027-01-25,,,ABCAPITAL27JANFUT,418.10,421.60,413.90,416.05,415.80,417.85,413.40,416.05,1342300,29450,62,40111520.00,55,F1,1550,,,,,",
        "2026-12-14,2026-12-14,FO,NSE,STF,58880,,ABCAPITAL,,2026-12-29,2026-12-29,,,ABCAPITAL26DECFUT,416.15,418.50,410.60,413.40,413.30,415.65,413.40,413.40,30507100,72850,1174,752979770.00,1087,F1,1550,,,,,",
        "2026-12-14,2026-12-14,FO,NSE,STF,67130,,ABCAPITAL,,2027-02-23,2027-02-23,,,ABCAPITAL27FEBFUT,421.00,421.50,416.50,419.00,419.00,421.00,413.40,418.46,71300,6200,10,6499150.00,10,F1,1550,,,,,",
        # RELIANCE STF x3 expiries (verbatim)
        "2026-12-14,2026-12-14,FO,NSE,STF,59097,,RELIANCE,,2026-12-29,2026-12-29,,,RELIANCE26DECFUT,1292.00,1301.70,1283.00,1285.70,1285.10,1291.00,1283.70,1285.70,154383000,-539500,11354,7321735600.00,9035,F1,500,,,,,",
        "2026-12-14,2026-12-14,FO,NSE,STF,55121,,RELIANCE,,2027-01-25,2027-01-25,,,RELIANCE27JANFUT,1303.80,1310.00,1292.30,1295.00,1295.50,1300.70,1283.70,1295.00,68496500,681500,2399,1559545450.00,2033,F1,500,,,,,",
        # ABCAPITAL STO option row (verbatim) — must be filtered out
        "2026-12-14,2026-12-14,FO,NSE,STO,68452,,ABCAPITAL,,2027-01-25,2027-01-25,450.00,PE,ABCAPITAL27JAN450PE,0.00,0.00,0.00,37.05,37.05,37.05,413.40,40.12,3100,0,0,0.00,0,F1,1550,,,,,",
        # BANKNIFTY IDF index future (verbatim shape) — must be filtered out
        "2026-12-14,2026-12-14,FO,NSE,IDF,12345,,BANKNIFTY,,2026-12-29,2026-12-29,,,BANKNIFTY26DECFUT,64000.00,64500.00,64300.00,64438.40,64438.40,64300.00,64438.40,64438.40,1719060,0,14540,936000000.00,100,F1,50,,,,,",
    ]
)


def test_parse_filters_to_stock_futures_and_aggregates():
    df = ingest.parse_futures_csv(FIXTURE, date(2026, 12, 14))
    assert sorted(df["symbol"]) == ["ABCAPITAL", "RELIANCE"]
    abc = df.loc[df["symbol"] == "ABCAPITAL"].iloc[0]
    assert abc["fut_oi"] == 1342300 + 30507100 + 71300
    assert abc["fut_oi_near"] == 30507100  # nearest expiry 2026-12-29
    assert abc["fut_vol"] == 62 + 1174 + 10
    assert abc["fut_settle_near"] == 413.40
    assert abc["n_contracts"] == 3
    rel = df.loc[df["symbol"] == "RELIANCE"].iloc[0]
    assert rel["fut_oi"] == 154383000 + 68496500
    assert rel["fut_oi_near"] == 154383000
    assert rel["n_contracts"] == 2


def test_parse_rejects_missing_udiff_columns():
    with pytest.raises(ValueError, match="missing UDIFF columns"):
        ingest.parse_futures_csv("Foo,Bar\n1,2", date(2026, 12, 14))


@pytest.mark.parametrize(
    "price,oi,expected",
    [
        (1.5, 10.0, "long-buildup"),
        (1.5, -10.0, "short-covering"),
        (-1.5, 10.0, "short-buildup"),
        (-1.5, -10.0, "long-unwinding"),
        (0.0, 10.0, "neutral"),
        (1.5, 0.0, "neutral"),
        (float("nan"), 10.0, "neutral"),
    ],
)
def test_quadrant_logic(price, oi, expected):
    assert ingest.quadrant(price, oi) == expected


def test_add_derived_oi_chg_and_quadrant():
    rows = []
    for day, oi in [("2026-12-11", 1000.0), ("2026-12-14", 1100.0)]:
        rows.append(
            {
                "date": day, "symbol": "ABCAPITAL", "fut_oi": oi,
                "fut_oi_near": oi, "fut_vol": 10.0, "fut_settle_near": 100.0,
                "n_contracts": 1,
            }
        )
    df = pd.DataFrame(rows)
    # cache closes indexed by session date: 11th flat-start, 14th +2%
    closes = pd.Series(
        [100.0, 102.0, 103.0],
        index=pd.Index([date(2026, 12, 10), date(2026, 12, 11), date(2026, 12, 14)]),
    )
    out = ingest.add_derived(df, {"ABCAPITAL": closes})
    assert pd.isna(out.loc[out["date"] == "2026-12-11", "oi_chg_pct"].iloc[0])
    day14 = out.loc[out["date"] == "2026-12-14"].iloc[0]
    assert day14["oi_chg_pct"] == pytest.approx(10.0)
    assert day14["price_chg_pct"] == pytest.approx(100.0 / 102.0 * 0 + (103.0 / 102.0 - 1) * 100, abs=0.01)
    assert day14["quadrant"] == "long-buildup"


def test_weekdays_skips_weekends():
    days = list(ingest.weekdays(date(2026, 12, 11), date(2026, 12, 14)))  # Fri..Mon
    assert days == [date(2026, 12, 11), date(2026, 12, 14)]
