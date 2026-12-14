"""Unit tests for scripts/ingest_corp_actions.py (parser + artefact audit,
no network). Fixture rows are verbatim live NSE API rows fetched 2026-12-14."""
import sys
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ingest_corp_actions as ingest  # noqa: E402

pytestmark = pytest.mark.unit

ROWS = [
    {"bcEndDate": "-", "bcStartDate": "-", "caBroadcastDate": None,
     "comp": "Sukhjit Starch & Chemicals Limited", "exDate": "08-Dec-2026",
     "faceVal": "5", "ind": "-", "isin": "INE450E01011", "ndEndDate": "-",
     "ndStartDate": "-", "recDate": "08-Dec-2026", "series": "EQ",
     "subject": "Buy Back", "symbol": "SUKHJITS"},
    {"bcEndDate": "-", "bcStartDate": "-", "caBroadcastDate": None,
     "comp": "Steel City Securities Limited", "exDate": "09-Dec-2026",
     "faceVal": "10", "ind": "-", "isin": "INE395H01011", "ndEndDate": "-",
     "ndStartDate": "-", "recDate": "09-Dec-2026", "series": "EQ",
     "subject": "Interim Dividend - Re 1 Per Share", "symbol": "STEELCITY"},
    {"bcEndDate": "-", "bcStartDate": "-", "caBroadcastDate": None,
     "comp": "S. P. Apparels Limited", "exDate": "10-Dec-2026",
     "faceVal": "2", "ind": "-", "isin": "INE212I01016", "ndEndDate": "-",
     "ndStartDate": "-", "recDate": "10-Dec-2026", "series": "EQ",
     "subject": "Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share",
     "symbol": "SPAL"},
    {"bcEndDate": "-", "bcStartDate": "-", "caBroadcastDate": None,
     "comp": "Surya Roshni Limited", "exDate": "01-Jan-2025",
     "faceVal": "5", "ind": "-", "isin": "INE335A01012", "ndEndDate": "-",
     "ndStartDate": "-", "recDate": "01-Jan-2025", "series": "EQ",
     "subject": "Bonus 1:1", "symbol": "SURYAROSNI"},
    # Government security row (series GS) — must be dropped
    {"comp": "GOVERNMENT OF INDIA", "exDate": "01-Jan-2024", "faceVal": "100",
     "isin": "IN0020100031", "recDate": "01-Jan-2024", "series": "GS",
     "subject": "Interest Payment", "symbol": "83GS2040"},
]


@pytest.mark.parametrize(
    "subject,expected",
    [
        ("Interim Dividend - Rs 2 Per Share", "dividend"),
        ("Final Dividend - 2025", "dividend"),
        ("Bonus 1:1", "bonus"),
        ("Bonus 4:1", "bonus"),
        ("Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share", "split"),
        ("Buy Back", "buyback"),
        ("Rights Issue of Equity Shares", "rights"),
        ("Scheme of Arrangement - Amalgamation", "merger"),
        ("Extra Ordinary General Meeting", "other"),
        ("", "other"),
    ],
)
def test_classify_subject(subject, expected):
    assert ingest.classify_subject(subject) == expected


def test_extract_ratio():
    assert ingest.extract_ratio("Bonus 1:1") == "1:1"
    assert ingest.extract_ratio("Bonus 4:1") == "4:1"
    assert ingest.extract_ratio("Face Value Split - From Rs 10/- To Rs 2/-") == ""


def test_parse_actions_filters_series_and_dates():
    df = ingest.parse_actions(ROWS)
    assert list(df["symbol"]) == ["SURYAROSNI", "SUKHJITS", "STEELCITY", "SPAL"]
    by_symbol = df.set_index("symbol")
    assert by_symbol.loc["SURYAROSNI", "action_type"] == "bonus"
    assert by_symbol.loc["SURYAROSNI", "ratio"] == "1:1"
    assert by_symbol.loc["SURYAROSNI", "ex_date"] == "2025-01-01"
    assert by_symbol.loc["SPAL", "action_type"] == "split"
    assert by_symbol.loc["STEELCITY", "action_type"] == "dividend"
    assert by_symbol.loc["SUKHJITS", "action_type"] == "buyback"


def test_month_chunks():
    from datetime import date

    chunks = list(ingest.month_chunks(date(2026, 11, 15), date(2027, 1, 10)))
    assert chunks[0] == (date(2026, 11, 15), date(2026, 11, 30))
    assert chunks[1] == (date(2026, 12, 1), date(2026, 12, 31))
    assert chunks[-1] == (date(2027, 1, 1), date(2027, 1, 10))


def test_explain_artefacts_matches_price_affecting_only():
    actions = ingest.parse_actions(ROWS)
    artefacts = pd.DataFrame(
        [
            {"symbol": "SURYAROSNI", "date": "2025-01-01", "move_pct": -49.2},
            {"symbol": "SPAL", "date": "2026-12-10", "move_pct": -78.0},
            {"symbol": "UNKNOWN", "date": "2026-12-10", "move_pct": -55.0},
        ]
    )
    report = ingest.explain_artefacts(artefacts, actions)
    assert report["explained"].tolist() == [True, True, False]
    assert report.loc[0, "action_type"] == "bonus"
    assert report.loc[1, "action_type"] == "split"
