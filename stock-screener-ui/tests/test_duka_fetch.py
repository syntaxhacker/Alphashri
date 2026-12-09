"""Offline tests for scripts/research/duka_fetch.py — subprocess is mocked, no network.

The fetcher's job is to be honest: a 403, a rate limit, a validation failure or an
empty payload must all produce a distinct exit code and a clear diagnostic, and
must never leave an empty cache file behind.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from scripts.research import duka_fetch

pytestmark = pytest.mark.unit

ARGS = [
    "--instrument",
    "usatechidxusd",
    "--from",
    "2025-07-02",
    "--to",
    "2025-07-03",
    "--timeframe",
    "m1",
    "--out-dir",
    "{out}",
    "--manifest",
    "{manifest}",
]


def _args(out: Path, manifest: Path, *extra: str) -> list[str]:
    rendered = [a.replace("{out}", str(out)).replace("{manifest}", str(manifest)) for a in ARGS]
    return [*rendered, *extra]


def _result(stdout: str, returncode: int = 0, stderr: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["node", "-e", "..."], returncode=returncode, stdout=stdout, stderr=stderr)


def _payload(**kwargs: object) -> str:
    return json.dumps({"ok": True, "version": "1.51.1", "data": [], **kwargs})


def _output(capsys: pytest.CaptureFixture[str]) -> str:
    captured = capsys.readouterr()
    return captured.out + captured.err


def _tick(ts_ms: int) -> dict[str, float]:
    return {
        "timestamp": ts_ms,
        "askPrice": 24001.5,
        "bidPrice": 24000.0,
        "askVolume": 2.0,
        "bidVolume": 3.0,
    }


# ---------------------------------------------------------------------------
# (a) config uses date STRINGS and every documented option
# ---------------------------------------------------------------------------


def test_build_js_uses_date_strings_and_all_documented_options() -> None:
    js = duka_fetch.build_js(
        {
            "instrument": "usatechidxusd",
            "from": "2025-07-02",
            "to": "2025-07-03",
            "timeframe": "m1",
        }
    )

    assert "getHistoricalRates" in js
    assert "require('dukascopy-node')" in js
    assert "require('dukascopy-node/package.json').version" in js
    # Dates travel as strings, never as JS Date objects or epoch numbers.
    for date in ("2025-07-02", "2025-07-03"):
        assert f'"{date}"' in js
        assert "new Date" not in js
    for key in (
        "instrument",
        "dates",
        "timeframe",
        "format",
        "retryCount",
        "rateLimitRetryCount",
        "retryOnEmpty",
        "failAfterRetryCount",
        "batchSize",
        "requestIntervalMs",
        "pauseBetweenBatchesMs",
    ):
        assert f'"{key}"' in js, key
    assert '"format": "json"' in js
    assert '"timeframe": "m1"' in js
    assert '"usatechidxusd"' in js


def test_cli_instrument_is_normalised_to_library_id() -> None:
    assert duka_fetch.resolve_instrument("usatechidxusd") == "usatechidxusd"
    assert duka_fetch.resolve_instrument("USATECH.IDX-USD") == "usatechidxusd"
    assert duka_fetch.resolve_instrument("  UsaTech.Idx-USD ") == "usatechidxusd"
    assert duka_fetch.resolve_instrument("EUR/USD") == "eurusd"


# ---------------------------------------------------------------------------
# (b) dry-run prints the JS and never runs node or writes a file
# ---------------------------------------------------------------------------


def test_dry_run_prints_js_and_writes_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"

    with patch.object(duka_fetch.subprocess, "run") as run:
        rc = duka_fetch.main(_args(out, manifest, "--dry-run"))

    assert rc == 0
    run.assert_not_called()
    printed = _output(capsys)
    assert "getHistoricalRates" in printed
    assert '"rateLimitRetryCount"' in printed
    assert not manifest.exists()
    assert not out.exists() or not list(out.glob("*.json"))


# ---------------------------------------------------------------------------
# (c) empty payload: exit 5, no file written
# ---------------------------------------------------------------------------


def test_empty_array_exits_5_and_writes_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"

    with patch.object(duka_fetch.subprocess, "run", return_value=_result(_payload())):
        rc = duka_fetch.main(_args(out, manifest))

    assert rc == 5
    assert "empty response (weekend/holiday/WAF); no bars written" in _output(capsys)
    assert not manifest.exists()
    assert not out.exists() or not list(out.glob("*.json"))


# ---------------------------------------------------------------------------
# (d) plain 403: exit 2, URL + WAF diagnostic
# ---------------------------------------------------------------------------


def test_forbidden_exits_2_with_url_and_waf_diagnostic(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"
    url = (
        "https://jetta.dukascopy.com/plugins/fxMarketDashboard/history/"
        "getHistory.json?instrument=USATECH.IDX-USD&offer_side=B&interval=60"
    )
    payload = json.dumps(
        {
            "ok": False,
            "version": "1.51.1",
            "error": {
                "name": "DukascopyAccessDeniedError",
                "message": f"Access denied (403) for {url}",
                "url": url,
            },
        }
    )

    with patch.object(duka_fetch.subprocess, "run", return_value=_result(payload)):
        rc = duka_fetch.main(_args(out, manifest))

    text = _output(capsys)
    assert rc == 2
    assert url in text
    assert "Dukascopy WAF refused this host; fetch from an allowed network" in text
    assert not manifest.exists()
    assert not out.exists() or not list(out.glob("*.json"))


# ---------------------------------------------------------------------------
# (e) RateLimitError: exit 3, retryAfterMs surfaced
# ---------------------------------------------------------------------------


def test_rate_limit_exits_3_with_retry_after_ms(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"
    payload = json.dumps(
        {
            "ok": False,
            "version": "1.51.1",
            "error": {
                "name": "RateLimitError",
                "message": "Too many requests",
                "retryAfterMs": 4321,
            },
        }
    )

    with patch.object(duka_fetch.subprocess, "run", return_value=_result(payload)):
        rc = duka_fetch.main(_args(out, manifest))

    text = _output(capsys)
    assert rc == 3
    assert "4321" in text
    assert "retryAfterMs" in text
    assert not manifest.exists()
    assert not out.exists() or not list(out.glob("*.json"))


# ---------------------------------------------------------------------------
# (f) valid ticks: one non-empty cache file + manifest with sha256
# ---------------------------------------------------------------------------


def test_valid_ticks_write_cache_file_and_manifest(tmp_path: Path) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"
    ts = int(datetime(2025, 7, 2, 5, 0, tzinfo=timezone.utc).timestamp() * 1000)
    data = [_tick(ts), _tick(ts + 60_000)]

    with patch.object(duka_fetch.subprocess, "run", return_value=_result(_payload(data=data))):
        rc = duka_fetch.main(_args(out, manifest))

    assert rc == 0
    files = sorted(out.glob("*.json"))
    assert len(files) == 1
    assert files[0].name == "usatechidxusd_2025-07-02.json"
    cached = json.loads(files[0].read_text())
    assert len(cached) == 2
    assert cached[0]["askPrice"] == 24001.5

    doc = json.loads(manifest.read_text())
    by_date = {day["date"]: day for day in doc["days"]}
    assert by_date["2025-07-02"]["status"] == "ok"
    assert by_date["2025-07-02"]["count"] == 2
    assert by_date["2025-07-02"]["sha256"] == hashlib.sha256(files[0].read_bytes()).hexdigest()
    # The requested second day had no rows and must not produce an empty file.
    assert by_date["2025-07-03"]["status"] == "empty"
    assert by_date["2025-07-03"]["count"] == 0
    assert len(files) == 1


# ---------------------------------------------------------------------------
# (g) library version recorded in the manifest
# ---------------------------------------------------------------------------


def test_library_version_recorded_from_node_payload(tmp_path: Path) -> None:
    out = tmp_path / "cache"
    manifest = tmp_path / "manifest.json"
    ts = int(datetime(2025, 7, 2, 5, 0, tzinfo=timezone.utc).timestamp() * 1000)
    payload = json.dumps(
        {"ok": True, "version": "1.51.1", "data": [_tick(ts)], "options": {"retryCount": 3}}
    )

    with patch.object(duka_fetch.subprocess, "run", return_value=_result(payload)):
        rc = duka_fetch.main(_args(out, manifest))

    assert rc == 0
    doc = json.loads(manifest.read_text())
    assert doc["library_version"] == "1.51.1"
    assert doc["instrument"] == "usatechidxusd"
    assert doc["timeframe"] == "m1"
    assert doc["requested_range"] == {"from": "2025-07-02", "to": "2025-07-03"}
    assert doc["options"]["retryCount"] == 3
    assert doc["fetched_at"].endswith("Z")
