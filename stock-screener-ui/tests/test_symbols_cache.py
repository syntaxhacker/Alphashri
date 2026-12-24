"""TTL, single-flight and LRU behaviour of the TV symbol search cache."""

import threading

import pytest

import api.symbols as symbols

pytestmark = pytest.mark.unit

_CLOCK = {"t": 1000.0}

RESULTS = [
    {"symbol": "RELIANCE", "name": "Reliance Industries", "isin": ""},
    {"symbol": "REL", "name": "Reliance Capital", "isin": ""},
]


class _Scanner:
    """Stand-in for api.symbols._scan_tv with a holdable gate."""

    def __init__(self, results=None):
        self.calls = []
        self.results = [] if results is None else results
        self.boom = False
        self.gate = None
        self.entered = threading.Event()

    def __call__(self, q, limit=10, market="india"):
        self.calls.append((q, limit, market))
        self.entered.set()
        if self.gate is not None:
            self.gate.wait(5)
        if self.boom:
            raise RuntimeError("TV down")
        return [dict(r) for r in self.results]


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    symbols.clear_tv_search_cache()
    _CLOCK["t"] = 1000.0
    monkeypatch.setattr(symbols, "_tv_search_monotonic", lambda: _CLOCK["t"])
    yield
    symbols.clear_tv_search_cache()


def _scanner(monkeypatch, results=None):
    scanner = _Scanner(results)
    monkeypatch.setattr(symbols, "_scan_tv", scanner)
    return scanner


def test_repeated_query_scans_once_and_hands_out_copies(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)
    first = symbols._search_tv("reliance", 10)
    first[0]["symbol"] = "MUTATED"
    first.append({"symbol": "EXTRA"})

    second = symbols._search_tv("reliance", 10)

    assert scanner.calls == [("reliance", 10, "india")]
    assert second == RESULTS
    assert first is not second


def test_key_normalizes_query_case_and_whitespace(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)

    symbols._search_tv("  RELIANCE  ", 10)
    symbols._search_tv("reliance", 10)

    assert len(scanner.calls) == 1


def test_distinct_market_and_limit_scan_again(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)

    symbols._search_tv("reliance", 10)
    symbols._search_tv("reliance", 20)
    symbols._search_tv("reliance", 10, market="usa")

    assert scanner.calls == [
        ("reliance", 10, "india"),
        ("reliance", 20, "india"),
        ("reliance", 10, "usa"),
    ]


def test_result_shape_and_order_survive_the_cache(monkeypatch):
    ordered = [
        {"symbol": "ZZ", "name": "Zee", "isin": ""},
        {"symbol": "AA", "name": "Alpha", "isin": ""},
    ]
    scanner = _scanner(monkeypatch, ordered)

    first = symbols._search_tv("z", 2)
    cached = symbols._search_tv("z", 2)

    assert first == ordered
    assert cached == ordered
    assert all(set(row) == {"symbol", "name", "isin"} for row in cached)


def test_empty_query_never_scans_or_caches(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)

    assert symbols._search_tv("") == []
    assert symbols._search_tv("   ") == []

    assert scanner.calls == []
    assert len(symbols._tv_search_cache) == 0


def test_ttl_expiry_rescans(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)

    symbols._search_tv("reliance", 10)
    _CLOCK["t"] += 30
    symbols._search_tv("reliance", 10)
    assert len(scanner.calls) == 1

    _CLOCK["t"] += 31
    symbols._search_tv("reliance", 10)
    assert len(scanner.calls) == 2


def test_concurrent_identical_calls_share_one_scan(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)
    scanner.gate = threading.Event()
    ready = threading.Barrier(9)
    returned, errors = [], []

    def worker():
        try:
            ready.wait(5)
            returned.append(symbols._search_tv("reliance", 10))
        except Exception as exc:  # surfaced by the assertions below
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for thread in threads:
        thread.start()
    ready.wait(5)
    assert scanner.entered.wait(5)
    assert returned == []  # waiters are held by the singleflight, not rescanning

    scanner.gate.set()
    for thread in threads:
        thread.join(5)

    assert not errors
    assert len(returned) == 8
    assert all(rows == RESULTS for rows in returned)
    assert len(scanner.calls) == 1
    assert not symbols._tv_search_inflight


def test_failed_scan_is_retried_not_cached(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)

    scanner.boom = True
    assert symbols._search_tv("reliance", 10) == []
    assert scanner.calls == [("reliance", 10, "india")]

    scanner.boom = False
    assert symbols._search_tv("reliance", 10) == RESULTS
    assert len(scanner.calls) == 2
    assert not symbols._tv_search_inflight


def test_waiters_share_failure_then_callers_retry(monkeypatch):
    scanner = _scanner(monkeypatch, RESULTS)
    scanner.boom = True
    scanner.gate = threading.Event()
    ready = threading.Barrier(5)
    claimed = threading.Barrier(5)
    returned, errors = [], []

    original_claim = symbols._claim_tv_search

    def tracking_claim(key):
        outcome = original_claim(key)
        # Hold every caller at the claim point so none can start a fresh scan
        # after the failed flight is dropped (failures are deliberately uncached).
        claimed.wait(5)
        return outcome

    monkeypatch.setattr(symbols, "_claim_tv_search", tracking_claim)

    def worker():
        try:
            ready.wait(5)
            returned.append(symbols._search_tv("reliance", 10))
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    ready.wait(5)
    claimed.wait(5)
    assert scanner.entered.wait(5)

    scanner.gate.set()
    for thread in threads:
        thread.join(5)

    assert not errors
    assert returned == [[], [], [], []]
    assert len(scanner.calls) == 1
    assert not symbols._tv_search_inflight

    monkeypatch.setattr(symbols, "_claim_tv_search", original_claim)
    scanner.boom = False
    assert symbols._search_tv("reliance", 10) == RESULTS
    assert len(scanner.calls) == 2


def test_tv_source_endpoint_reuses_the_cached_scan(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.symbols import router as symbols_router

    app = FastAPI()
    app.include_router(symbols_router)
    client = TestClient(app)
    scanner = _scanner(monkeypatch, RESULTS)

    first = client.get("/api/symbols/search?q=RELIANCE&source=tv")
    second = client.get("/api/symbols/search?q=reliance&source=tv")

    assert first.status_code == second.status_code == 200
    assert first.json() == {
        "results": RESULTS,
        "query": "RELIANCE",
        "total": 2,
        "source": "tv",
    }
    assert second.json() == {**first.json(), "query": "reliance"}
    assert len(scanner.calls) == 1


def test_bounded_lru_evicts_least_recently_used(monkeypatch):
    monkeypatch.setattr(symbols, "_TV_SEARCH_MAX_ENTRIES", 2)
    scanner = _scanner(monkeypatch, RESULTS)

    symbols._search_tv("aaa")
    symbols._search_tv("bbb")
    symbols._search_tv("aaa")  # aaa becomes most recently used
    symbols._search_tv("ccc")  # evicts bbb

    assert {key.query for key in symbols._tv_search_cache} == {"aaa", "ccc"}
    assert len(symbols._tv_search_cache) == 2

    symbols._search_tv("bbb")  # evicted key must rescan
    assert [call[0] for call in scanner.calls] == ["aaa", "bbb", "ccc", "bbb"]


# ---------------------------------------------------------------------------
# Local search over the instrument master (per-keystroke path)
# ---------------------------------------------------------------------------

_LOCAL_ROWS = [
    {"trading_symbol": "RELIANCE", "name": "Reliance Industries", "isin": "INE1", "segment": "NSE_EQ"},
    {"trading_symbol": "REL", "name": "Reliance Capital", "isin": "INE2", "segment": "NSE_EQ"},
    {"trading_symbol": "RELX", "name": "RELX Group", "isin": "INE3", "segment": "NSE_EQ"},
    {"trading_symbol": "RELY", "name": "Rely Corp", "isin": "INE4", "segment": "NSE_EQ"},
    {"trading_symbol": "TCS", "name": "Tata Consultancy Services", "isin": "INE5", "segment": "NSE_EQ"},
    {"trading_symbol": "IDEA", "name": "Vodafone Idea", "isin": "INE6", "segment": "NSE_EQ"},
    {"trading_symbol": "BANKBARODA", "name": "Bank of Baroda", "isin": "INE7", "segment": "NSE_EQ"},
    {"trading_symbol": "SBIN", "name": "State Bank of India", "isin": "INE8", "segment": "NSE_EQ"},
    {"trading_symbol": "AAA", "name": "Aaa Industries", "isin": "INE9", "segment": "NSE_EQ"},
    {"trading_symbol": "FOO", "name": "Foo Derivative", "isin": "INE10", "segment": "NSE_FO"},
]


def _legacy_local_search(instruments, query_lower, limit, fno_symbols=None):
    """The pre-index scan+sort, kept verbatim as the equivalence oracle."""
    results = []
    for inst in instruments:
        if inst.get('segment') != 'NSE_EQ':
            continue
        symbol = inst.get('trading_symbol', '') or ''
        name = inst.get('name', '') or ''
        if fno_symbols is not None and symbol.upper() not in fno_symbols:
            continue
        symbol_match = query_lower in symbol.lower()
        name_match = query_lower in name.lower()
        if symbol_match or name_match:
            symbol_lower = symbol.lower()
            name_lower = name.lower()
            is_symbol_prefix = symbol_lower.startswith(query_lower)
            if is_symbol_prefix:
                score = 100
            elif symbol_lower == query_lower:
                score = 95
            elif symbol_match:
                score = 80
            elif name_lower.startswith(query_lower):
                score = 75
            else:
                score = 40 if name_match else 30
            if len(query_lower) <= 2 and not is_symbol_prefix:
                continue
            results.append({
                'symbol': symbol,
                'name': name,
                'isin': inst.get('isin', ''),
                'score': score,
            })
    results.sort(key=lambda x: (-x['score'], len(x['symbol'])))
    results = results[:limit]
    for r in results:
        del r['score']
    return results


@pytest.fixture(autouse=True)
def _reset_local_index(monkeypatch):
    monkeypatch.setattr(symbols, "_local_index", {"source": None, "rows": []})


@pytest.mark.parametrize("query", ["rel", "reliance", "a", "id", "bank", "tata", "zzz", "aaa"])
@pytest.mark.parametrize("limit", [1, 3, 10, 50])
def test_local_search_is_identical_to_legacy_scan(query, limit):
    assert symbols._search_local(
        _LOCAL_ROWS, query.lower(), limit
    ) == _legacy_local_search(_LOCAL_ROWS, query.lower(), limit)


def test_local_search_fno_filter_matches_legacy():
    fno = frozenset({"TCS", "SBIN"})
    for query in ("t", "s", "bank", "a"):
        assert symbols._search_local(
            _LOCAL_ROWS, query.lower(), 10, fno
        ) == _legacy_local_search(_LOCAL_ROWS, query.lower(), 10, fno)


def test_local_search_fno_with_no_contracts_filters_everything():
    # An empty set means F&O was requested but nothing is known: no fallback
    # to non-F&O stocks (same as the pre-index `if fno and ...` filter).
    assert symbols._search_local(_LOCAL_ROWS, "a", 10, frozenset()) == []
    assert _legacy_local_search(_LOCAL_ROWS, "a", 10, frozenset()) == []


def test_local_search_ties_keep_master_order():
    # RELX before RELY: same score and symbol length, earlier row wins.
    got = [r["symbol"] for r in symbols._search_local(_LOCAL_ROWS, "rel", 10)]
    assert got == ["REL", "RELX", "RELY", "RELIANCE"]


def test_local_search_excludes_non_nse_eq():
    assert symbols._search_local(_LOCAL_ROWS, "foo", 10) == []


def test_local_index_is_reused_per_master_and_rebuilt_on_change():
    first = symbols._local_index_rows(_LOCAL_ROWS)
    assert symbols._local_index_rows(_LOCAL_ROWS) is first

    grown = _LOCAL_ROWS + [
        {"trading_symbol": "NEW", "name": "New Co", "isin": "X", "segment": "NSE_EQ"}
    ]
    assert symbols._local_index_rows(grown) is not first
    assert len(symbols._local_index_rows(grown)) == len(first) + 1


def test_local_source_endpoint_returns_indexed_results(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.symbols import router as symbols_router

    monkeypatch.setattr(symbols, "_current_instruments", lambda: _LOCAL_ROWS)
    app = FastAPI()
    app.include_router(symbols_router)
    client = TestClient(app)

    resp = client.get("/api/symbols/search?q=rel&source=local")

    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "local"
    assert body["results"] == _legacy_local_search(_LOCAL_ROWS, "rel", 10)
    assert body["total"] == len(body["results"])
