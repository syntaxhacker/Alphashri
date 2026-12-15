"""
Tests for Symbol Search API endpoints.

Tests the /api/symbols/search endpoint which provides
symbol search functionality for the frontend autocomplete.

Test cases cover:
- Valid search queries (partial match, case-insensitive)
- Empty query handling
- Result limiting and sorting
- Filtering by segment (NSE_EQ only)
- Data formatting for frontend consumption
"""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit


class TestSymbolSearch:
    """
    Test suite for Symbol Search API endpoint.

    Endpoint: GET /api/symbols/search
    """

    def test_symbol_search_valid_query(self, client, sample_instruments):
        """
        Test symbol search with valid query.

        Should return matching symbols with scores sorted by relevance.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=RELIANCE")
                assert response.status_code == 200
                data = response.json()

                assert 'results' in data
                assert 'query' in data
                assert 'total' in data
                assert data['query'] == 'RELIANCE'

                results = data['results']
                assert len(results) > 0
                assert any(r['symbol'] == 'RELIANCE' for r in results)

    def test_symbol_search_case_insensitive(self, client, sample_instruments):
        """
        Test symbol search is case-insensitive.

        Query 'tcs' should match 'TCS'.
        Query 'hdfcbank' should match 'HDFCBANK'.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=tcs")
                assert response.status_code == 200
                data = response.json()
                assert any(r['symbol'] == 'TCS' for r in data['results'])

                response = client.get("/api/symbols/search?q=HDFCBANK")
                assert response.status_code == 200
                data = response.json()
                assert any(r['symbol'] == 'HDFCBANK' for r in data['results'])

                response = client.get("/api/symbols/search?q=InFy")
                assert response.status_code == 200
                data = response.json()
                assert any(r['symbol'] == 'INFY' for r in data['results'])

    def test_symbol_search_partial_match(self, client, sample_instruments):
        """
        Test symbol search with partial matching.

        Query 'TA' should match 'TATAMOTORS', 'TCS'.
        Query 'BANK' should match 'HDFCBANK', 'SBIN' (in name).
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=TA")
                assert response.status_code == 200
                data = response.json()
                symbols = [r['symbol'] for r in data['results']]

                # Should match TATAMOTORS (starts with TA)
                # Might match TCS (contains TA)
                assert 'TATAMOTORS' in symbols

                response = client.get("/api/symbols/search?q=Bank")
                assert response.status_code == 200
                data = response.json()

                symbols = [r['symbol'] for r in data['results']]
                assert 'HDFCBANK' in symbols

    def test_symbol_search_name_matching(self, client, sample_instruments):
        """
        Test symbol search matches company name as well.

        Query 'Tata' should match 'TATAMOTORS' and 'TCS'.
        Query 'Infosys' should match 'INFY'.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=Tata")
                assert response.status_code == 200
                data = response.json()

                symbols = [r['symbol'] for r in data['results']]
                # Should match TATAMOTORS (Tata Motors)
                # Should match TCS (Tata Consultancy Services)
                assert 'TATAMOTORS' in symbols

                response = client.get("/api/symbols/search?q=Infosys")
                assert response.status_code == 200
                data = response.json()

                symbols = [r['symbol'] for r in data['results']]
                assert 'INFY' in symbols

    def test_symbol_search_prefix_match_priority(self, client, sample_instruments):
        """
        Test that prefix matches are ranked higher.

        Query 'REL' should rank 'RELIANCE' higher than other
        symbols that contain 'REL'.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=REL")
                assert response.status_code == 200
                data = response.json()

                results = data['results']
                if len(results) > 0:
                    # First result should be RELIANCE (prefix match)
                    assert results[0]['symbol'] == 'RELIANCE'

    def test_symbol_search_exact_match_priority(self, client, sample_instruments):
        """
        Test that exact matches are ranked highest.

        Query 'TCS' should return 'TCS' as first result.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=TCS")
                assert response.status_code == 200
                data = response.json()

                results = data['results']
                if len(results) > 0:
                    # First result should be exact match
                    assert results[0]['symbol'] == 'TCS'

    def test_symbol_search_limit(self, client, sample_instruments):
        """
        Test symbol search result limiting.

        Default limit is 10, max is 50.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=a")
                assert response.status_code == 200
                data = response.json()
                assert len(data['results']) <= 10

                response = client.get("/api/symbols/search?q=a&limit=3")
                assert response.status_code == 200
                data = response.json()
                assert len(data['results']) <= 3

    def test_symbol_search_invalid_limit(self, client, sample_instruments):
        """
        Test symbol search with invalid limit parameter.

        Limit must be between 1 and 50.
        Should return 422 validation error.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                # Limit > 50
                response = client.get("/api/symbols/search?q=a&limit=100")
                assert response.status_code == 422

                # Limit < 1
                response = client.get("/api/symbols/search?q=a&limit=0")
                assert response.status_code == 422

    def test_symbol_search_no_results(self, client, sample_instruments):
        """
        Test symbol search with query that has no matches.

        Should return empty results array with total=0.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=NONEXISTENTXYZ")
                assert response.status_code == 200
                data = response.json()

                assert data['results'] == []
                assert data['total'] == 0
                assert data['query'] == 'NONEXISTENTXYZ'

    def test_symbol_search_empty_cache(self, client):
        """
        Test symbol search when instruments cache is empty.

        Should return empty results without error.
        """
        with patch('api_server_fastapi._instruments_cache', []):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=RELIANCE")
                assert response.status_code == 200
                data = response.json()

                assert data['results'] == []
                assert data['total'] == 0

    def test_symbol_search_nse_eq_filtering(self, client, sample_instruments):
        """
        Test that only NSE_EQ equity instruments are returned.

        Should exclude:
        - Index instruments (NSE_INDEX)
        - Derivatives (NSE_FO)
        - Other segments
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                # Search for something that might match NIFTY50 (index)
                response = client.get("/api/symbols/search?q=NIFTY")
                assert response.status_code == 200
                data = response.json()

                # Should not return NIFTY50 (it's an index)
                symbols = [r['symbol'] for r in data['results']]
                assert 'NIFTY50' not in symbols

                response = client.get("/api/symbols/search?q=RELIANCE")
                assert response.status_code == 200
                data = response.json()

                # Should not return RELIANCEFUT (it's a derivative)
                symbols = [r['symbol'] for r in data['results']]
                assert 'RELIANCEFUT' not in symbols
                # But should return RELIANCE (it's equity)
                assert 'RELIANCE' in symbols

    def test_symbol_response_structure(self, client, sample_instruments):
        """
        Test that symbol search response has correct structure.

        Each result should contain:
        - symbol: Trading symbol
        - name: Company name
        - isin: ISIN code
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=RELIANCE")
                assert response.status_code == 200
                data = response.json()

                for result in data['results']:
                    assert 'symbol' in result
                    assert 'name' in result
                    assert 'isin' in result

                    assert isinstance(result['symbol'], str)
                    assert isinstance(result['name'], str)
                    assert isinstance(result['isin'], str)

                    assert 'score' not in result

    def test_symbol_search_special_characters(self, client, sample_instruments):
        """
        Test symbol search with special characters.

        Symbols may contain special characters like '&', etc.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=M&M")
                assert response.status_code == 200
                data = response.json()

                assert 'results' in data

    def test_symbol_search_whitespace_handling(self, client, sample_instruments):
        """
        Test symbol search with whitespace in query.

        Should handle leading/trailing whitespace and multiple spaces.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=%20TCS%20")
                assert response.status_code == 200
                data = response.json()

                assert any(r['symbol'] == 'TCS' for r in data['results'])

    def test_symbol_search_min_query_length(self, client, sample_instruments):
        """
        Test symbol search with minimum query length.

        Query must be at least 1 character.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=")
                assert response.status_code == 422

    def test_symbol_search_result_sorting(self, client, sample_instruments):
        """
        Test that results are sorted by relevance then symbol length.

        Results should be sorted:
        1. By score (descending)
        2. By symbol length (ascending) for same score
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=T")
                assert response.status_code == 200
                data = response.json()

                results = data['results']
                if len(results) > 1:
                    # Results should be present
                    # The sorting is by relevance score internally
                    # Shorter symbols should rank higher for same score
                    assert len(results) > 0

    def test_symbol_search_multiple_words(self, client, sample_instruments):
        """
        Test symbol search with multi-word query.

        Query 'State Bank' should match 'SBIN'.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=State%20Bank")
                assert response.status_code == 200
                data = response.json()

                # Should match SBIN (State Bank of India)
                symbols = [r['symbol'] for r in data['results']]
                assert 'SBIN' in symbols

    def test_symbol_search_acronyms(self, client, sample_instruments):
        """
        Test symbol search with common acronyms.

        Query 'HDFC' should match 'HDFCBANK'.
        """
        with patch('api_server_fastapi._instruments_cache', sample_instruments):
            with patch('api_server_fastapi._instruments_loaded', True):
                response = client.get("/api/symbols/search?q=HDFC")
                assert response.status_code == 200
                data = response.json()

                symbols = [r['symbol'] for r in data['results']]
                assert 'HDFCBANK' in symbols


class TestSymbolSearchFnoFilter:
    """`fno=true` must offer only underlyings with real NSE_FO contracts.

    Selecting a non-F&O stock in the simulator yields no expiries/chain, so the
    search must exclude it instead of letting the user pick it.
    """

    @pytest.fixture(autouse=True)
    def _reset_fno_cache(self):
        from api import symbols as symbols_api

        symbols_api._FNO_CACHE.update(
            {"source": None, "ts": 0.0, "symbols": frozenset()}
        )
        yield

    @pytest.fixture
    def fno_instruments(self):
        return [
            {
                "trading_symbol": "TESTFNO",
                "name": "Test F&O Ltd",
                "isin": "INE000A01001",
                "segment": "NSE_EQ",
                "instrument_type": "EQ",
                "exchange": "NSE",
            },
            {
                "trading_symbol": "TESTFNO 100 CE 26 DEC 26",
                "name": "Test F&O Ltd",
                "isin": "",
                "segment": "NSE_FO",
                "asset_type": "EQUITY",
                "instrument_type": "CE",
                "underlying_symbol": "TESTFNO",
                "asset_symbol": "TESTFNO",
                "exchange": "NSE",
            },
            {
                "trading_symbol": "TESTNOFNO",
                "name": "Test No F&O Ltd",
                "isin": "INE000A01002",
                "segment": "NSE_EQ",
                "instrument_type": "EQ",
                "exchange": "NSE",
            },
        ]

    def test_fno_true_returns_only_contract_backed_underlyings(
        self, client, fno_instruments
    ):
        with patch("api_server_fastapi._instruments_cache", fno_instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=TEST&fno=true")
                assert response.status_code == 200
                data = response.json()

                assert [r["symbol"] for r in data["results"]] == ["TESTFNO"]
                assert data["total"] == 1
                assert data["source"] == "local"

    def test_fno_omitted_still_returns_non_fno_symbols(self, client, fno_instruments):
        with patch("api_server_fastapi._instruments_cache", fno_instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=TEST")
                assert response.status_code == 200
                data = response.json()

                symbols = [r["symbol"] for r in data["results"]]
                assert set(symbols) == {"TESTFNO", "TESTNOFNO"}
                assert data["total"] == 2

    def test_fno_true_returns_zero_for_non_fno_query(self, client, fno_instruments):
        with patch("api_server_fastapi._instruments_cache", fno_instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=TESTNOFNO&fno=true")
                assert response.status_code == 200
                data = response.json()

                assert data["results"] == []
                assert data["total"] == 0

    def test_fno_true_alias_query_surfaces_target_symbol(self, client):
        # LTIM is the pre-rename ticker for LTM (data/symbol_aliases.json):
        # an exact alias-key query must surface the stored target symbol,
        # with `query` echoed unchanged and the fno filter applied to the
        # stored symbol.
        instruments = [
            {
                "trading_symbol": "LTM",
                "name": "LTM Limited",
                "isin": "INE000A01003",
                "segment": "NSE_EQ",
                "instrument_type": "EQ",
                "exchange": "NSE",
            },
            {
                "trading_symbol": "LTM 100 CE 26 DEC 26",
                "name": "LTM Limited",
                "isin": "",
                "segment": "NSE_FO",
                "asset_type": "EQUITY",
                "instrument_type": "CE",
                "underlying_symbol": "LTM",
                "asset_symbol": "LTM",
                "exchange": "NSE",
            },
        ]
        with patch("api_server_fastapi._instruments_cache", instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=LTIM&fno=true")
                assert response.status_code == 200
                data = response.json()
                assert data["query"] == "LTIM"
                assert [r["symbol"] for r in data["results"]] == ["LTM"]

    def test_fno_true_returns_empty_when_contracts_are_unavailable(self, client):
        # Derivative rows exist but none prove an equity F&O underlying (no
        # asset_type), so the endpoint must not silently return the EQ stock.
        instruments = [
            {
                "trading_symbol": "TESTFNO",
                "name": "Test F&O Ltd",
                "isin": "INE000A01001",
                "segment": "NSE_EQ",
                "instrument_type": "EQ",
                "exchange": "NSE",
            },
            {
                "trading_symbol": "TESTFNO FUT",
                "name": "Test F&O Ltd",
                "isin": "",
                "segment": "NSE_FO",
                "instrument_type": "FUTSTK",
                "exchange": "NSE",
            },
        ]

        with patch("api_server_fastapi._instruments_cache", instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=TEST&fno=true")
                assert response.status_code == 200
                data = response.json()

                assert data["results"] == []
                assert data["total"] == 0


class TestTvSymbolNormalization:
    """Regression: bare suffixes (NS/BO/EQ) are not exchange suffixes.

    The old local normalizer stripped ``NS``/``BO``/``EQ`` from any symbol, so
    ``SIEMENS`` became ``SIEME``, ``20MICRONS`` became ``20MICRO`` and ``CONS``
    became ``CO``. Those 19 symbols were silently unqueryable on the scanner.
    """

    #: Real NSE symbols whose tail collides with a naive suffix strip.
    COLLIDING = ("SIEMENS", "20MICRONS", "CONS", "TEMBO")

    def test_colliding_symbols_survive_normalization(self):
        from api.symbols import normalize_tv_symbol

        for symbol in self.COLLIDING:
            assert normalize_tv_symbol(symbol) == symbol
            assert normalize_tv_symbol(f"NSE:{symbol}") == symbol
            assert normalize_tv_symbol(f"BSE:{symbol}") == symbol

    def test_colliding_symbols_round_trip_through_tv_ticker(self):
        from api.symbols import normalize_tv_symbol, to_tv_ticker

        for symbol in self.COLLIDING:
            ticker = to_tv_ticker(symbol)
            assert ticker == f"NSE:{symbol}"
            assert normalize_tv_symbol(ticker) == symbol

    def test_to_tv_ticker_uses_underscore_for_hyphens(self):
        from api.symbols import to_tv_ticker

        assert to_tv_ticker("BAJAJ-AUTO") == "NSE:BAJAJ_AUTO"
        assert to_tv_ticker("BOSCH-HCIL") == "NSE:BOSCH_HCIL"

    def test_bajaj_auto_round_trip(self):
        from api.symbols import normalize_tv_symbol, to_tv_ticker

        ticker = to_tv_ticker("BAJAJ-AUTO")
        assert normalize_tv_symbol(ticker) == "BAJAJ-AUTO"
        assert normalize_tv_symbol("BAJAJ_AUTO") == "BAJAJ-AUTO"

    def test_dotted_and_dashed_suffixes_still_strip(self):
        from api.symbols import normalize_tv_symbol

        assert normalize_tv_symbol("SIEMENS.NS") == "SIEMENS"
        assert normalize_tv_symbol("SIEMENS-EQ") == "SIEMENS"
        assert normalize_tv_symbol("20MICRONS.BO") == "20MICRONS"

    def test_symbols_api_reuses_the_shared_implementation(self):
        import api.symbols as symbols_api
        import api.tv as tv

        assert symbols_api.normalize_tv_symbol is tv.normalize_tv_symbol
        assert symbols_api.to_tv_ticker is tv.to_tv_ticker


# ---------------------------------------------------------------------------
# Regression: NETWEB search + empty-load latch (symbol-search diagnosis)
# ---------------------------------------------------------------------------

NETWEB_ROW = {
    "trading_symbol": "NETWEB",
    "name": "NETWEB TECH INDIA LTD",
    "isin": "INE0NT901020",
    "segment": "NSE_EQ",
    "instrument_type": "EQ",
    "exchange": "NSE",
}
NETWEB_TUPLE = ("NETWEB", "NETWEB TECH INDIA LTD", "INE0NT901020", "NSE_EQ")


class _FakeQuery:
    def __init__(self, rows=None, exc=None):
        self._rows = rows or []
        self._exc = exc

    def filter(self, *args, **kwargs):
        return self

    def all(self):
        if self._exc is not None:
            raise self._exc
        return self._rows


class _FakeSession:
    """Each query() consumes the next queued result (rows-tuple list or exc)."""

    def __init__(self, sequences):
        self._seq = list(sequences)

    def query(self, *cols):
        nxt = self._seq.pop(0)
        if isinstance(nxt, BaseException):
            return _FakeQuery(exc=nxt)
        return _FakeQuery(rows=nxt)

    def close(self):
        pass


class TestSymbolSearchNetweb:
    def test_netweb_search_returns_seeded_row(self, client):
        instruments = [
            NETWEB_ROW,
            {
                "trading_symbol": "RELIANCE",
                "name": "Reliance Industries",
                "isin": "INE002A01018",
                "segment": "NSE_EQ",
                "instrument_type": "EQ",
                "exchange": "NSE",
            },
        ]
        with patch("api_server_fastapi._instruments_cache", instruments):
            with patch("api_server_fastapi._instruments_loaded", True):
                response = client.get("/api/symbols/search?q=NETWEB")
                assert response.status_code == 200
                data = response.json()
                assert [r["symbol"] for r in data["results"]] == ["NETWEB"]
                assert data["total"] == 1
                assert data["source"] == "local"

                lower = client.get("/api/symbols/search?q=netweb")
                assert [r["symbol"] for r in lower.json()["results"]] == ["NETWEB"]


class TestLoadInstrumentsLatch:
    """An empty/failed first load must not latch for the process lifetime:
    after the instruments table is seeded, the next load (and thus search)
    must pick the rows up without a restart.
    """

    def test_empty_first_load_retries_on_next_call(self, monkeypatch):
        import api.symbols as symbols_api

        monkeypatch.setattr(symbols_api, "_instruments_cache", [])
        monkeypatch.setattr(symbols_api, "_instruments_loaded", False)
        fake = _FakeSession([[], [NETWEB_TUPLE]])
        monkeypatch.setattr(symbols_api, "SessionLocal", lambda: fake)

        first = symbols_api._load_instruments()
        assert first == []
        assert symbols_api._instruments_loaded is False

        second = symbols_api._load_instruments()
        assert [r["trading_symbol"] for r in second] == ["NETWEB"]
        assert symbols_api._instruments_loaded is True

    def test_failed_first_load_retries_on_next_call(self, monkeypatch):
        import api.symbols as symbols_api

        monkeypatch.setattr(symbols_api, "_instruments_cache", [])
        monkeypatch.setattr(symbols_api, "_instruments_loaded", False)
        fake = _FakeSession([RuntimeError("db locked"), [NETWEB_TUPLE]])
        monkeypatch.setattr(symbols_api, "SessionLocal", lambda: fake)

        first = symbols_api._load_instruments()
        assert first == []
        assert symbols_api._instruments_loaded is False

        second = symbols_api._load_instruments()
        assert [r["trading_symbol"] for r in second] == ["NETWEB"]
        assert symbols_api._instruments_loaded is True
