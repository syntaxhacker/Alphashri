"""Contract tests for the shared Index Report JSONL readers / symbol guard."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

import pytest
from fastapi import HTTPException

from api.reports_api import report_io
from api.reports_api.report_io import read_jsonl, read_jsonl_tail, symbol_or_400

# All tests here are fast, in-memory/tmp-file contract tests: PR tier.
pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clean_jsonl_cache():
    report_io.clear_jsonl_cache()
    yield
    report_io.clear_jsonl_cache()


def _write_lines(path: Path, lines: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _dump(rows: list[dict]) -> list[str]:
    return [json.dumps(row, separators=(",", ":")) for row in rows]



def test_read_jsonl_missing_file_returns_empty(tmp_path):
    assert read_jsonl(tmp_path / "missing.jsonl") == []


def test_read_jsonl_unreadable_path_returns_empty(tmp_path):
    # A directory cannot be opened as a text file; that is an I/O error, not a 500.
    assert read_jsonl(tmp_path) == []


def test_read_jsonl_skips_blank_malformed_and_non_dict_lines(tmp_path):
    path = tmp_path / "mixed.jsonl"
    first = {"t": "09:00", "spot": 100}
    last = {"t": "09:03", "spot": 103}
    _write_lines(path, [
        "",
        "   ",
        "{not json}",
        json.dumps([1, 2, 3]),
        json.dumps("a string"),
        json.dumps(42),
        json.dumps(first),
        "truncated {",
        json.dumps(last),
    ])
    assert read_jsonl(path) == [first, last]


def test_read_jsonl_predicate_and_order(tmp_path):
    path = tmp_path / "rows.jsonl"
    rows = [
        {"t": "09:00", "spot": 100},
        {"t": "09:01"},
        {"t": "09:02", "spot": 0},
        {"t": "09:03", "spot": 103},
    ]
    _write_lines(path, _dump(rows))

    # Order is preserved and every dict row is returned without a predicate.
    assert [row["t"] for row in read_jsonl(path)] == [
        "09:00", "09:01", "09:02", "09:03",
    ]
    # bool(row.get(...)) drops both the missing key and the falsy zero.
    assert read_jsonl(path, predicate=lambda row: bool(row.get("spot"))) == [
        rows[0], rows[3],
    ]



def test_read_jsonl_tail_missing_file_returns_empty(tmp_path):
    assert read_jsonl_tail(tmp_path / "missing.jsonl") == []


def test_read_jsonl_tail_small_file_returns_all_rows(tmp_path):
    path = tmp_path / "small.jsonl"
    rows = [{"t": f"09:0{i}"} for i in range(3)]
    _write_lines(path, _dump(rows))

    assert read_jsonl_tail(path, max_bytes=100_000) == rows


def test_read_jsonl_tail_drops_partial_first_line(tmp_path):
    path = tmp_path / "tail.jsonl"
    rows = [{"t": f"row-{i}", "blob": "x" * 100} for i in range(10)]
    _write_lines(path, _dump(rows))

    # 250 bytes starts the read in the middle of a record: the partial line is
    # discarded, every complete line after it still parses, in original order.
    out = read_jsonl_tail(path, max_bytes=250)
    assert out, "tail read returned nothing"
    assert out[-1] == rows[-1]
    assert all(row in rows for row in out)
    assert len(out) < len(rows)


def test_read_jsonl_tail_predicate(tmp_path):
    path = tmp_path / "tail_pred.jsonl"
    rows = [
        {"t": f"09:0{i}", "keep": i % 2 == 0, "blob": "y" * 80}
        for i in range(8)
    ]
    _write_lines(path, _dump(rows))

    assert read_jsonl_tail(
        path, max_bytes=100_000, predicate=lambda row: bool(row.get("keep"))
    ) == [row for row in rows if row["keep"]]



@pytest.mark.parametrize("raw,expected", [
    ("nifty", "NIFTY"),
    ("  reliance  ", "RELIANCE"),
    ("M&M", "M&M"),
    ("BAJAJ-AUTO", "BAJAJ-AUTO"),
])
def test_symbol_or_400_valid_is_uppercase_and_stripped(raw, expected):
    assert symbol_or_400(raw) == expected


@pytest.mark.parametrize("bad", [
    "../X",
    "../../etc/passwd",
    "A/B",
    "",
    "BAD SYMBOL",
    "X" * 25,
])
def test_symbol_or_400_invalid_has_exact_noun_message(bad):
    for noun in ("symbol", "underlying"):
        with pytest.raises(HTTPException) as exc:
            symbol_or_400(bad, noun=noun)
        assert exc.value.status_code == 400
        assert exc.value.detail == (
            f"bad {noun}: {bad!r}, want a symbol like NIFTY/RELIANCE"
        )


def test_symbol_or_400_defaults_to_symbol_noun():
    with pytest.raises(HTTPException) as exc:
        symbol_or_400("../X")
    assert exc.value.detail == "bad symbol: '../X', want a symbol like NIFTY/RELIANCE"


# ---------------------------------------------------------------------------
# Parsed-file reuse: repeated polls of an unchanged day file must not re-parse
# ---------------------------------------------------------------------------


def _counting_parse(monkeypatch) -> dict[str, int]:
    calls = {"n": 0}
    real = report_io._parse_jsonl

    def counted(path, predicate=None, **kwargs):
        calls["n"] += 1
        return real(path, predicate, **kwargs)

    monkeypatch.setattr(report_io, "_parse_jsonl", counted)
    return calls


def test_read_jsonl_reuses_parse_until_file_changes(tmp_path, monkeypatch):
    path = tmp_path / "day.jsonl"
    _write_lines(path, _dump([{"t": "09:15", "spot": 100}]))
    calls = _counting_parse(monkeypatch)

    assert read_jsonl(path) == [{"t": "09:15", "spot": 100}]
    assert read_jsonl(path) == [{"t": "09:15", "spot": 100}]
    assert calls["n"] == 1, "unchanged file must be parsed once"

    # An append changes size/mtime: the next read re-parses and sees the row.
    with open(path, "a") as fh:
        fh.write(json.dumps({"t": "09:16", "spot": 101}) + "\n")
    assert [row["t"] for row in read_jsonl(path)] == ["09:15", "09:16"]
    assert calls["n"] == 2


def test_read_jsonl_predicate_uses_cached_rows(tmp_path, monkeypatch):
    path = tmp_path / "rows.jsonl"
    rows = [{"t": "09:00", "keep": True}, {"t": "09:01", "keep": False}]
    _write_lines(path, _dump(rows))
    calls = _counting_parse(monkeypatch)

    assert read_jsonl(path, predicate=lambda row: row["keep"]) == [rows[0]]
    assert read_jsonl(path, predicate=lambda row: not row["keep"]) == [rows[1]]
    assert read_jsonl(path) == rows
    assert calls["n"] == 1, "different predicates share one parse"


def test_read_jsonl_returns_rows_that_cannot_corrupt_cache(tmp_path):
    path = tmp_path / "rows.jsonl"
    _write_lines(path, _dump([{"t": "09:00", "spot": 100}]))

    first = read_jsonl(path)
    first[0]["spot"] = -1
    first.append({"t": "injected"})
    assert read_jsonl(path) == [{"t": "09:00", "spot": 100}]


def test_read_jsonl_missing_file_is_not_cached_as_empty(tmp_path):
    path = tmp_path / "late.jsonl"
    assert read_jsonl(path) == []
    _write_lines(path, _dump([{"t": "09:15"}]))
    assert read_jsonl(path) == [{"t": "09:15"}]


def test_read_jsonl_oversized_file_skips_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(report_io, "_CACHE_MAX_FILE_BYTES", 10)
    path = tmp_path / "big.jsonl"
    _write_lines(path, _dump([{"t": "09:15", "blob": "x" * 64}]))
    calls = _counting_parse(monkeypatch)

    assert read_jsonl(path) == [{"t": "09:15", "blob": "x" * 64}]
    assert read_jsonl(path) == [{"t": "09:15", "blob": "x" * 64}]
    assert calls["n"] == 2, "files above the size cap must not be cached"
    assert not report_io._READ_CACHE


def test_read_jsonl_read_failure_is_not_cached(tmp_path, monkeypatch):
    """An unreadable (but stat-able) file must not be cached as empty.

    ``_parse_jsonl`` returns [] on OSError, so without the strict parse the
    empty tuple would be stored under the file stamp and served on every
    later call until the stamp changed - even after the file became readable
    again. A genuinely empty file is unaffected: it yields [] and is cheap to
    re-read.
    """
    path = tmp_path / "unreadable.jsonl"
    path.mkdir()  # stat() succeeds; open() raises IsADirectoryError (OSError)
    calls = _counting_parse(monkeypatch)

    assert read_jsonl(path) == []
    assert not report_io._READ_CACHE
    assert calls["n"] == 1

    # The next call retries instead of serving a cached empty result.
    assert read_jsonl(path) == []
    assert calls["n"] == 2

    empty = tmp_path / "empty.jsonl"
    empty.write_text("")
    assert read_jsonl(empty) == []
    assert read_jsonl(empty) == []


def test_read_jsonl_cache_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(report_io, "_CACHE_MAX_ENTRIES", 2)
    paths = []
    for i in range(4):
        path = tmp_path / f"day{i}.jsonl"
        _write_lines(path, _dump([{"t": f"09:0{i}"}]))
        paths.append(path)
        read_jsonl(path)
    assert len(report_io._READ_CACHE) == 2
    # The two newest files are still cached; the oldest were evicted.
    keys = set(report_io._READ_CACHE)
    assert str(paths[-1].resolve()) in keys or str(paths[-1]) in keys


# ---------------------------------------------------------------------------
# Sharing contract: what callers (and predicates) may do with returned rows
# ---------------------------------------------------------------------------

def test_read_jsonl_predicate_cannot_corrupt_cached_rows(tmp_path):
    """A predicate gets a throwaway top-level dict, so its edits cannot leak.

    Sharing contract of the parse cache: one parsed copy is kept per unchanged
    file. Every call returns fresh top-level dicts, but values nested inside a
    row (lists / dicts) are shared with the cache and must be treated as
    read-only. This test pins the top-level guarantee for the predicate path:
    the predicate may freely mutate the row it is handed, and the next read
    still sees the original parsed data.
    """
    path = tmp_path / "rows.jsonl"
    _write_lines(path, _dump([{"t": "09:00", "spot": 100, "tags": ["a"]}]))

    def mutating_predicate(row):
        row["spot"] = -1
        row["injected"] = True
        return True

    assert read_jsonl(path, predicate=mutating_predicate) == [
        {"t": "09:00", "spot": -1, "tags": ["a"], "injected": True}
    ]
    assert read_jsonl(path) == [{"t": "09:00", "spot": 100, "tags": ["a"]}]


def test_read_jsonl_nested_values_are_shared_by_contract(tmp_path):
    """Pins the other half of the contract: nested values are NOT copied.

    Only the top-level dict is copied per call; deep-copying nested values on
    every cache hit would erase the parse-cache win, and every current consumer
    only reads them. This test states today's boundary explicitly so a future
    switch to deep copies is a deliberate decision, not an accident.
    """
    path = tmp_path / "nested.jsonl"
    _write_lines(path, _dump([{"t": "09:00", "rows": [[1, 2]]}]))

    first = read_jsonl(path)
    first[0]["rows"].append([3, 4])  # nested list is shared with the cache
    assert read_jsonl(path) == [{"t": "09:00", "rows": [[1, 2], [3, 4]]}]


# ---------------------------------------------------------------------------
# Concurrency: readers racing a cold cache while one thread rewrites the file
# ---------------------------------------------------------------------------

def test_read_jsonl_concurrent_readers_survive_an_atomic_rewrite(tmp_path):
    """N threads read while one thread atomically replaces the file.

    Asserts: no exceptions in any thread, every returned row is complete (a
    whole parsed row, never a torn line), every individual read returns rows
    from exactly one file version (never a mixture of old and new), and the
    stamp validation never serves the old parse after the rewrite: the final
    read must be the new contents. The first read of every thread races the
    cold cache, so the double-parse/last-write-wins path is exercised too.
    """
    path = tmp_path / "concurrent.jsonl"
    old_rows = [{"id": i, "side": "old", "pad": "o" * 24} for i in range(200)]
    new_rows = [{"id": i, "side": "new", "pad": "n" * 24} for i in range(260)]
    _write_lines(path, _dump(old_rows))

    n_readers = 8
    barrier = threading.Barrier(n_readers)
    first_read_done = threading.Semaphore(0)
    rewritten = threading.Event()
    errors: list[str] = []
    observed: set[str] = set()
    observed_lock = threading.Lock()

    def check(rows: list[dict]) -> None:
        if not rows:
            errors.append("empty read")
            return
        sides = {row.get("side") for row in rows}
        if len(sides) != 1:
            errors.append(f"mixed parse: {sides}")
        if not sides <= {"old", "new"}:
            errors.append(f"unknown side: {sides}")
        for row in rows:
            if set(row) != {"id", "side", "pad"}:
                errors.append(f"torn row: {row!r}")
                break
        with observed_lock:
            observed.update(sides)

    def reader() -> None:
        try:
            barrier.wait()
            check(read_jsonl(path))  # first read: cold-cache race, old file
            first_read_done.release()
            while not rewritten.is_set():
                check(read_jsonl(path))
            check(read_jsonl(path))  # at least one read after the rewrite
        except BaseException as exc:  # noqa: BLE001 - reported, not swallowed
            errors.append(f"{type(exc).__name__}: {exc}")
            first_read_done.release()  # never block the writer on a dead reader

    def writer() -> None:
        try:
            # Replace only after every reader has parsed the old file once, so
            # the test deterministically observes both versions.
            for _ in range(n_readers):
                if not first_read_done.acquire(timeout=10):
                    errors.append("reader did not finish its first read")
                    return
            tmp = path.with_suffix(".tmp")
            _write_lines(tmp, _dump(new_rows))
            os.replace(tmp, path)  # atomic: a reader sees old or new, never torn
        except BaseException as exc:  # noqa: BLE001
            errors.append(f"writer {type(exc).__name__}: {exc}")
        finally:
            rewritten.set()

    threads = [threading.Thread(target=reader) for _ in range(n_readers)]
    writer_thread = threading.Thread(target=writer)
    for thread in threads:
        thread.start()
    writer_thread.start()
    writer_thread.join(timeout=30)
    for thread in threads:
        thread.join(timeout=30)
    assert not any(thread.is_alive() for thread in threads + [writer_thread])

    assert errors == []
    assert observed == {"old", "new"}, "both file versions must be observed"
    assert read_jsonl(path) == new_rows
