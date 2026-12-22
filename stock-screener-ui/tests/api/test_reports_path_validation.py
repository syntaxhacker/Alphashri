"""The day-file readers validate ``date`` before it becomes a path.

``/nifty/spot-blasts``, ``/nifty/blasts``, ``/nifty/ticks`` and
``/nifty/chain10s`` take an unauthenticated ``date`` query and hand it to a
reader that opens ``<data dir>/<date>.jsonl``. Without the shared validator a
crafted date walks out of the data root and reads any readable JSONL file.
"""

from __future__ import annotations

import json
import os

import pytest
from fastapi import HTTPException

from api.reports_api import chain10s, ticks

pytestmark = pytest.mark.unit


@pytest.fixture()
def data_dirs(tmp_path, monkeypatch):
    """Point both tape directories at a temp root (no real experiment data)."""
    tape = tmp_path / "nifty_ticks"
    chain = tmp_path / "nifty_chain10s"
    tape.mkdir()
    chain.mkdir()
    monkeypatch.setattr(ticks, "_dir", lambda: tape)
    monkeypatch.setattr(chain10s, "_dir", lambda: chain)
    saved_tail = dict(ticks._TAIL)
    ticks._TAIL.clear()
    yield tape, chain
    ticks._TAIL.clear()
    ticks._TAIL.update(saved_tail)


def _outside_jsonl(tmp_path):
    """A valid JSONL file that lives OUTSIDE both tape directories."""
    secret = tmp_path / "outside" / "secret.jsonl"
    secret.parent.mkdir()
    secret.write_text(
        json.dumps({"t": "2026-10-26T12:28:00+05:30", "spot": 1.0}) + "\n",
        encoding="utf-8",
    )
    return secret


def _traversal_arg(secret, base):
    # The readers append ".jsonl", so hand them the stem of the outside file.
    return os.path.relpath(secret.with_suffix(""), base)


CALLS = [
    ("spot-blasts", lambda date: ticks.get_spot_blasts(date=date)),
    ("blasts", lambda date: ticks.get_nifty_blasts(date=date)),
    ("ticks", lambda date: ticks.get_nifty_ticks(date=date)),
    ("chain10s", lambda date: chain10s.get_chain10s(date=date)),
]


@pytest.mark.parametrize(("label", "call"), CALLS, ids=[label for label, _ in CALLS])
def test_crafted_date_is_a_400_and_never_escapes_the_data_root(
    label, call, data_dirs, tmp_path
):
    tape, _chain = data_dirs
    secret = _outside_jsonl(tmp_path)

    with pytest.raises(HTTPException) as exc:
        call(_traversal_arg(secret, tape))

    assert exc.value.status_code == 400
    assert "bad date" in str(exc.value.detail)


def test_a_valid_date_still_reads_its_day_file(data_dirs):
    tape, _chain = data_dirs
    (tape / "2026-10-26.jsonl").write_text(
        json.dumps({"t": "2026-10-26T12:28:00+05:30", "spot": 22590.0}) + "\n",
        encoding="utf-8",
    )

    out = ticks.get_spot_blasts(date="2026-10-26")

    assert out["date"] == "2026-10-26"
