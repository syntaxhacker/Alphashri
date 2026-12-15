"""Unit tests for scripts/ingest_nse_deals.py (no network).

Fixtures are trimmed from real NSE responses captured live on
2026-12-14 (JSON ``BD_*`` rows and the ``csv=true`` download), so the
parsers are pinned to the actual wire formats, incl. the BOM/quoted
CSV header, Indian-grouped quantities and the 70-row JSON cap.
"""
import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ingest_nse_deals as ingest  # noqa: E402

pytestmark = pytest.mark.unit

# Real bulk_deals JSON rows, 01-OCT-2026 (quarter-range probe).
BULK_JSON = {
    "data": [
        {"BD_DT_DATE": "01-OCT-2026", "BD_DT_ORDER": "2026-09-30T18:30:00.000Z",
         "BD_SYMBOL": "ADVANCE", "BD_SCRIP_NAME": "Advance Agrolife Limited",
         "BD_CLIENT_NAME": "GROWVIA TRADE PRIVATE LIMITED",
         "BD_BUY_SELL": "BUY", "BD_QTY_TRD": 350000, "BD_TP_WATP": 116.75,
         "BD_REMARKS": "-"},
        {"BD_DT_DATE": "01-OCT-2026", "BD_DT_ORDER": "2026-09-30T18:30:00.000Z",
         "BD_SYMBOL": "ADVANCE", "BD_SCRIP_NAME": "Advance Agrolife Limited",
         "BD_CLIENT_NAME": "L7 HITECH PRIVATE LIMITED",
         "BD_BUY_SELL": "SELL", "BD_QTY_TRD": 350000, "BD_TP_WATP": 116.75,
         "BD_REMARKS": "-"},
        {"BD_DT_DATE": "01-OCT-2026", "BD_DT_ORDER": "2026-09-30T18:30:00.000Z",
         "BD_SYMBOL": "AGARWALTUF", "BD_SCRIP_NAME": "Agarwal Tough Glass Ind L",
         "BD_CLIENT_NAME": "VAIBHAV RAJENDRA DOSHI",
         "BD_BUY_SELL": "BUY", "BD_QTY_TRD": 144000, "BD_TP_WATP": 167.02,
         "BD_REMARKS": "-"},
    ]
}

# Real block_deals JSON rows (remarks are null in the JSON form).
BLOCK_JSON = {
    "data": [
        {"BD_DT_DATE": "08-DEC-2026", "BD_DT_ORDER": "2026-12-07T18:30:00.000Z",
         "BD_SYMBOL": "SHILPAMED", "BD_SCRIP_NAME": "Shilpa Medicare Ltd",
         "BD_CLIENT_NAME": "ABU DHABI INVESTMENT AUTHORITY",
         "BD_BUY_SELL": "BUY", "BD_QTY_TRD": 440000, "BD_TP_WATP": 896,
         "BD_REMARKS": None},
        {"BD_DT_DATE": "09-DEC-2026", "BD_DT_ORDER": "2026-12-08T18:30:00.000Z",
         "BD_SYMBOL": "BLACKBUCK", "BD_SCRIP_NAME": "BLACKBUCK LIMITED",
         "BD_CLIENT_NAME": "ACCEL INDIA IV (MAURITIUS) LIMITED",
         "BD_BUY_SELL": "SELL", "BD_QTY_TRD": 2700000, "BD_TP_WATP": 505,
         "BD_REMARKS": None},
        {"BD_DT_DATE": "09-DEC-2026", "BD_DT_ORDER": "2026-12-08T18:30:00.000Z",
         "BD_SYMBOL": "BLACKBUCK", "BD_SCRIP_NAME": "BLACKBUCK LIMITED",
         "BD_CLIENT_NAME": "SBI MUTUAL FUND",
         "BD_BUY_SELL": "BUY", "BD_QTY_TRD": 2700000, "BD_TP_WATP": 505,
         "BD_REMARKS": None},
    ]
}

# Real csv=true download shape: BOM, quoted space-padded header,
# Indian-grouped numbers as quoted strings, "-" / empty remarks.
BULK_CSV = (
    '\ufeff"Date ","Symbol ","Security Name ","Client Name ","Buy / Sell ",'
    '"Quantity Traded ","Trade Price / Wght. Avg. Price ","Remarks "\n'
    '"08-DEC-2026","ACCORD","Accord Synergy Limited","MANOJ AGARWAL","BUY","33,000","83.05","-"\n'
    '"08-DEC-2026","ADANIPOWER","Adani Power Limited","GQG PARTNERS",'
    '"SELL","11,65,39,501","181.12","-"\n'
)
BLOCK_CSV_HEADER_ONLY = (
    '\ufeff"Date ","Symbol ","Security Name ","Client Name ","Buy / Sell ",'
    '"Quantity Traded ","Trade Price / Wght. Avg. Price ","Remarks "'
)


def test_parse_json_bulk_rows():
    rows = ingest.parse_json_rows(BULK_JSON, "bulk")
    assert len(rows) == 3
    first = rows[0]
    assert first["date"] == "2026-10-01"
    assert first["symbol"] == "ADVANCE"
    assert first["kind"] == "bulk"
    assert first["client"] == "GROWVIA TRADE PRIVATE LIMITED"
    assert first["side"] == "BUY"
    assert first["qty"] == 350000.0
    assert first["price"] == 116.75
    # 350000 * 116.75 / 1e5 = 408.625 lacs; "-" remark is the sentinel.
    assert first["value_lacs"] == pytest.approx(408.625)
    assert first["remarks"] == ""


def test_parse_json_block_null_remarks():
    rows = ingest.parse_json_rows(BLOCK_JSON, "block")
    assert rows[0]["value_lacs"] == pytest.approx(440000 * 896 / 100_000)
    assert all(r["remarks"] == "" for r in rows)
    assert rows[1]["kind"] == "block"


def test_parse_csv_bom_quotes_and_indian_numbers():
    rows = ingest.parse_csv_text(BULK_CSV, "bulk")
    assert len(rows) == 2
    assert rows[0]["date"] == "2026-12-08"
    assert rows[0]["qty"] == 33000.0
    assert rows[0]["value_lacs"] == pytest.approx(33000 * 83.05 / 100_000)
    # 11,65,39,501 in Indian grouping == 116539501
    assert rows[1]["qty"] == 116539501.0
    assert rows[1]["side"] == "SELL"


def test_parse_csv_header_only_is_empty_range():
    assert ingest.parse_csv_text(BLOCK_CSV_HEADER_ONLY, "block") == []


def test_parse_payload_dispatches_json_and_csv():
    rows, fmt = ingest.parse_payload('{"data": []}', "bulk")
    assert (rows, fmt) == ([], "json")
    rows, fmt = ingest.parse_payload(BULK_CSV.encode("utf-8"), "bulk")
    assert fmt == "csv" and len(rows) == 2


def test_aggregation_crossed_trade_nets_to_zero():
    # ADVANCE crossed pair from the real fixture: equal qty/price on
    # both sides -> gross preserved, net cancels.
    rows = ingest.parse_json_rows(BULK_JSON, "bulk")[:2]
    # BLACKBUCK crossed block pair from the real fixture.
    rows += ingest.parse_json_rows(BLOCK_JSON, "block")[1:]
    agg = ingest.aggregate(rows)
    assert [(g["date"], g["symbol"]) for g in agg] == [
        ("2026-10-01", "ADVANCE"), ("2026-12-09", "BLACKBUCK"),
    ]
    adv, blk = agg
    assert adv["bulk_buy_lacs"] == pytest.approx(408.625)
    assert adv["bulk_sell_lacs"] == pytest.approx(408.625)
    assert adv["bulk_net_lacs"] == pytest.approx(0.0)
    assert adv["n_bulk"] == 2 and adv["n_block"] == 0
    assert adv["block_buy_lacs"] == 0.0 and adv["block_net_lacs"] == 0.0
    # 2,700,000 * 505 / 1e5 = 13635.0 lacs each side.
    assert blk["block_buy_lacs"] == pytest.approx(13635.0)
    assert blk["block_sell_lacs"] == pytest.approx(13635.0)
    assert blk["block_net_lacs"] == pytest.approx(0.0)
    assert blk["n_block"] == 2 and blk["n_bulk"] == 0


def test_aggregation_directional_flow_and_counts():
    rows = ingest.parse_json_rows(BULK_JSON, "bulk")  # +1 AGARWALTUF BUY
    agg = {g["symbol"]: g for g in ingest.aggregate(rows)}
    agar = agg["AGARWALTUF"]
    # 144000 * 167.02 / 1e5 = 240.5088 lacs, all directional buy.
    assert agar["bulk_buy_lacs"] == pytest.approx(240.5088)
    assert agar["bulk_sell_lacs"] == 0.0
    assert agar["bulk_net_lacs"] == pytest.approx(240.5088)
    assert agar["n_bulk"] == 1


def test_month_chunks_boundaries():
    assert ingest.month_chunks(date(2025, 1, 15), date(2025, 3, 10)) == [
        (date(2025, 1, 15), date(2025, 1, 31)),
        (date(2025, 2, 1), date(2025, 2, 28)),
        (date(2025, 3, 1), date(2025, 3, 10)),
    ]
    # Leap February and year boundary / single day / whole months.
    assert ingest.month_chunks(date(2028, 2, 1), date(2028, 2, 29)) == [
        (date(2028, 2, 1), date(2028, 2, 29)),
    ]
    assert ingest.month_chunks(date(2025, 12, 31), date(2026, 1, 1)) == [
        (date(2025, 12, 31), date(2025, 12, 31)),
        (date(2026, 1, 1), date(2026, 1, 1)),
    ]
    assert ingest.month_chunks(date(2026, 12, 14), date(2026, 12, 14)) == [
        (date(2026, 12, 14), date(2026, 12, 14)),
    ]
    with pytest.raises(ValueError):
        ingest.month_chunks(date(2026, 1, 2), date(2026, 1, 1))


def test_effective_pause_floor():
    assert ingest.effective_pause(0.1) == 0.5
    assert ingest.effective_pause(0.5) == 0.5
    assert ingest.effective_pause(2.0) == 2.0


class _FakeResp:
    def __init__(self, status, content=b""):
        self.status_code = status
        self.content = content


class _FakeClient:
    """Scripted httpx stand-in: API answers from a queue, warmup 200."""

    def __init__(self, api_responses):
        self._api = list(api_responses)
        self.api_calls = 0

    def get(self, url, headers=None, timeout=None, **_kw):
        if "bulk-block-short-deals" in url:
            self.api_calls += 1
            return self._api.pop(0)
        return _FakeResp(200, b"<html>ok</html>")


def test_fetch_chunk_rewarms_once_on_403_then_succeeds():
    client = _FakeClient([
        _FakeResp(403, b"forbidden"),
        _FakeResp(200, BULK_CSV.encode("utf-8")),
    ])
    rows, info = ingest.fetch_chunk(
        client, "bulk", date(2026, 12, 8), date(2026, 12, 8),
        sleep=lambda _s: None,
    )
    assert len(rows) == 2
    assert info["statuses"] == [403, 200]
    assert info["format"] == "csv"
    assert client.api_calls == 2


def test_fetch_chunk_aborts_on_persistent_403_without_hammering():
    client = _FakeClient([_FakeResp(403), _FakeResp(403), _FakeResp(200, b"x")])
    with pytest.raises(ingest.BlockedError) as excinfo:
        ingest.fetch_chunk(
            client, "bulk", date(2026, 12, 8), date(2026, 12, 8),
            sleep=lambda _s: None,
        )
    assert "403" in str(excinfo.value)
    assert client.api_calls == 2  # initial + one re-warmed retry, then stop


def test_fetch_chunk_aborts_on_429():
    client = _FakeClient([_FakeResp(429), _FakeResp(200, b"x")])
    with pytest.raises(ingest.BlockedError):
        ingest.fetch_chunk(
            client, "block", date(2026, 12, 8), date(2026, 12, 31),
            sleep=lambda _s: None,
        )
    assert client.api_calls == 1


def test_write_and_reread_roundtrip(tmp_path):
    rows = ingest.parse_json_rows(BULK_JSON, "bulk")
    stats = ingest.write_outputs(tmp_path, rows)
    assert stats == {"deals_rows": 3, "agg_rows": 2}
    reread = ingest.read_existing_deals(tmp_path / "nse_deals.csv")
    assert len(reread) == 3
    assert reread[0]["symbol"] == "ADVANCE"
    assert reread[0]["value_lacs"] == pytest.approx(408.625, abs=1e-6)
    agg_text = (tmp_path / "nse_deals_agg_daily.csv").read_text()
    assert agg_text.splitlines()[0] == ",".join(ingest.AGG_COLUMNS)


if __name__ == "__main__":
    pytest.main([__file__, "-q"])
