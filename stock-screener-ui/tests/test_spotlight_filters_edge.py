"""Edge cases for the Spotlight fields of ``market.filters``
(``themes`` / ``indexId`` / ``symbolQuery``) in ``api/user_configs.py``.

Companion to ``TestSpotlightFilters`` in ``tests/api/test_user_configs.py``,
which pins the basic round-trip. This file hunts the boundaries around it.

Write-side divergences from the frontend parser are *pinned*, not fixed,
where the ``sectors`` precedent already made the same call:

* PUT is strict (``sectors`` rejects empty/overlong items and >200 raw
  items even though ``parseStringList`` in the frontend would keep them);
  reads are tolerant only for wrong-*type* junk, item-wise. Length,
  count and container-shape junk on read still degrade the whole payload
  to defaults with ``invalid_saved_config``, exactly as for ``sectors``
  (see ``_normalize_for_read``: "Length bounds stay with the validators,
  exactly as for sectors"). ``TestSectorsParityPrecedents`` pins the
  sectors side of each such claim so the justification is executable.
* Trimming is measured before length: themes/indexId/symbolQuery are
  trimmed in ``mode="before"`` validators, so a padded value whose
  trimmed form fits is accepted. Sectors have no trim validator; the
  trim is the Spotlight fields' own pinned behaviour (frontend writers
  never emit padded values, and a padded value that fits after trimming
  round-trips to its trimmed form rather than 422ing the whole save).
* Control characters are not policed. Only leading/trailing whitespace
  is trimmed; interior ``\\n``/``\\t``/``\\x00`` bytes are stored verbatim,
  matching the frontend parsers (``parseStringList`` and the
  ``indexId``/``symbolQuery`` arms of ``parseMarketConfig``), which keep
  string values verbatim and strip nothing beyond blank detection.
"""

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from api_server_fastapi import app  # noqa: E402
from db.models import UserSavedConfig  # noqa: E402

# Re-exported as module-local fixtures for the same reason as in
# tests/api/test_user_configs.py: this file lives at tests/ root, where the
# root `client`/`db` fixtures (bare app, no user-configs route) would
# otherwise win over tests/api/conftest.py.
from tests.api.conftest import auth_client, client, db, test_engine  # noqa: E402,F401

pytestmark = pytest.mark.unit

assert app is not None  # imported for the fixtures' dependency overrides

SCOPE = "market.filters"
URL = f"/api/user-configs/{SCOPE}"

DEFAULTS = {
    "universe": "all_equity",
    "capTiers": [],
    "priceMin": None,
    "priceMax": None,
    "dayChangeMin": None,
    "dayChangeMax": None,
    "mcapMinCr": None,
    "mcapMaxCr": None,
    "rsiMin": None,
    "rsiMax": None,
    "relVolMin": None,
    "relVolMax": None,
    "gapMin": None,
    "gapMax": None,
    "rangeVsAtrMin": None,
    "to52wHighMin": None,
    "to52wHighMax": None,
    "from52wLowMin": None,
    "from52wLowMax": None,
    "volumeMin": None,
    "valueTradedMin": None,
    "pePctMax": None,
    "roePctMin": None,
    "dePctMax": None,
    "peMax": None,
    "psMax": None,
    "pbMax": None,
    "roeMin": None,
    "divYieldMin": None,
    "fcfYieldMin": None,
    "debtToEquityMax": None,
    "revYoyMin": None,
    "epsYoyMin": None,
    "aboveSma20": False,
    "aboveSma50": False,
    "aboveSma200": False,
    "fnoOnly": False,
    "etfOnly": False,
    "sectors": [],
    "themes": [],
    "indexId": None,
    "symbolQuery": "",
    "sort": "mcap_desc",
    "view": "table",
    "colorBy": "change_pct",
    "sizeBy": "change_pct",
    "railCollapsed": None,
}


def _with(**overrides) -> dict:
    return {**DEFAULTS, **overrides}


@pytest.fixture
def user_client(auth_client):
    return auth_client


def _assert_invalid_config(response, db):
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "invalid_config"
    assert db.query(UserSavedConfig).count() == 0


def _store(db, config):
    db.add(UserSavedConfig(user_id=1, scope=SCOPE, name="", config=config, version=1))
    db.commit()


def _assert_read_falls_back_to_defaults(user_client, db):
    response = user_client.get(URL)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["saved"] is False, body
    assert body["warning"] == "invalid_saved_config"
    assert body["config"] == DEFAULTS
    # The row is kept: a newer build (or the user's other device) may read it.
    assert db.query(UserSavedConfig).count() == 1


class TestThemesWriteEdges:
    def test_themes_at_the_200_cap_round_trip(self, user_client, db):
        themes = ["t%d" % i for i in range(200)]
        put = user_client.put(URL, json={"config": {"themes": themes}})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == themes
        assert user_client.get(URL).json()["config"]["themes"] == themes
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["themes"] == themes

    def test_themes_200_items_of_exactly_64_chars_round_trip(self, user_client):
        # Both caps at their edge in one payload: 200 items x 64 chars.
        # Minimal config keeps the raw blob under the 16 KiB byte gate.
        themes = [("t%03d" % i) + "x" * 60 for i in range(200)]
        assert all(len(t) == 64 for t in themes)
        put = user_client.put(URL, json={"config": {"themes": themes}})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == themes
        assert user_client.get(URL).json()["config"]["themes"] == themes

    def test_themes_201_items_are_rejected(self, user_client, db):
        themes = ["t%d" % i for i in range(201)]
        _assert_invalid_config(user_client.put(URL, json={"config": _with(themes=themes)}), db)

    def test_themes_201_raw_items_rejected_even_when_dedupe_would_fit(
        self, user_client, db
    ):
        # Pinned by sectors precedent: `max_length=200` is checked on the raw
        # list before the dedupe validator runs, for sectors and themes alike
        # (see TestSectorsParityPrecedents). The frontend writer dedupes
        # before serialising, so a legitimate save never arrives like this.
        themes = ["t%d" % i for i in range(200)] + ["t0"]
        _assert_invalid_config(user_client.put(URL, json={"config": _with(themes=themes)}), db)

    def test_theme_name_of_exactly_64_chars_is_accepted(self, user_client, db):
        put = user_client.put(URL, json={"config": _with(themes=["t" * 64])})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == ["t" * 64]
        assert user_client.get(URL).json()["config"]["themes"] == ["t" * 64]
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["themes"] == ["t" * 64]

    def test_theme_name_of_65_chars_is_rejected(self, user_client, db):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(themes=["t" * 65])}), db
        )

    def test_theme_length_is_measured_after_trimming(self, user_client, db):
        # 66 raw chars, 64 after trim: the trim validator runs before the
        # length validator, so this is the exactly-64 case, not a 422.
        put = user_client.put(URL, json={"config": _with(themes=[" " + "t" * 64 + " "] )})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == ["t" * 64]
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["themes"] == ["t" * 64]

    def test_theme_of_65_chars_after_trimming_is_rejected(self, user_client, db):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(themes=[" " + "t" * 65 + " "])}), db
        )

    @pytest.mark.parametrize("blank", ["", "   ", "\t\n "])
    def test_blank_theme_item_among_valid_items_is_rejected(self, user_client, db, blank):
        # Writes are strict as a whole (the sectors rule): one blank item
        # rejects the payload, it is not silently dropped on PUT. Dropping
        # blank junk is the read path's per-field tolerance, not the
        # write path's.
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(themes=["AI Infrastructure", blank])}),
            db,
        )

    def test_duplicate_themes_dedupe_in_first_seen_order_after_trim(self, user_client, db):
        payload = _with(themes=["Banks", " AI Infrastructure ", "Banks", "AI Infrastructure", "EV", " EV "])
        put = user_client.put(URL, json={"config": payload})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == ["Banks", "AI Infrastructure", "EV"]
        assert user_client.get(URL).json()["config"]["themes"] == [
            "Banks",
            "AI Infrastructure",
            "EV",
        ]
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["themes"] == [
            "Banks",
            "AI Infrastructure",
            "EV",
        ]

    @pytest.mark.parametrize(
        "themes",
        [
            "AI Infrastructure",  # string, not a list (frontend writer emits [])
            {"AI Infrastructure": 1},  # dict
            123,  # int
            None,  # null
            True,  # bool
        ],
    )
    def test_non_list_themes_are_rejected_on_write(self, user_client, db, themes):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(themes=themes)}), db
        )

    @pytest.mark.parametrize("item", [123, 1.5, True, None, ["AI"], {"name": "AI"}])
    def test_non_string_theme_item_is_rejected_on_write(self, user_client, db, item):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(themes=[item])}), db
        )


class TestIndexIdWriteEdges:
    def test_index_id_of_exactly_64_chars_round_trips(self, user_client, db):
        put = user_client.put(URL, json={"config": _with(indexId="i" * 64)})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["indexId"] == "i" * 64
        assert user_client.get(URL).json()["config"]["indexId"] == "i" * 64
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["indexId"] == "i" * 64

    def test_index_id_of_65_chars_is_rejected(self, user_client, db):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(indexId="i" * 65)}), db
        )

    def test_index_id_length_is_measured_after_trimming(self, user_client):
        put = user_client.put(URL, json={"config": _with(indexId="  " + "i" * 64 + "  ")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["indexId"] == "i" * 64

    @pytest.mark.parametrize("blank", ["", "   ", "\t\n", " \t "])
    def test_whitespace_only_index_id_is_no_selection(self, user_client, db, blank):
        put = user_client.put(URL, json={"config": _with(indexId=blank)})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["indexId"] is None
        assert user_client.get(URL).json()["config"]["indexId"] is None
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["indexId"] is None

    def test_index_id_interior_whitespace_is_kept_verbatim(self, user_client):
        # Trimming is leading/trailing only (the frontend's indexIdOf also
        # returns the suffix verbatim); an id with an interior space is
        # stored as-is, not normalised into a different id.
        put = user_client.put(URL, json={"config": _with(indexId="nifty 50")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["indexId"] == "nifty 50"
        assert user_client.get(URL).json()["config"]["indexId"] == "nifty 50"

    @pytest.mark.parametrize("index_id", [123, 1.5, True, ["nifty50"], {"id": "nifty50"}])
    def test_non_string_index_id_is_rejected_on_write(self, user_client, db, index_id):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(indexId=index_id)}), db
        )

    def test_explicit_null_index_id_round_trips(self, user_client):
        put = user_client.put(URL, json={"config": _with(indexId=None)})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["indexId"] is None
        assert user_client.get(URL).json()["config"]["indexId"] is None


class TestSymbolQueryWriteEdges:
    def test_symbol_query_of_exactly_200_chars_round_trips(self, user_client, db):
        put = user_client.put(URL, json={"config": _with(symbolQuery="s" * 200)})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "s" * 200
        assert user_client.get(URL).json()["config"]["symbolQuery"] == "s" * 200
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["symbolQuery"] == "s" * 200

    def test_symbol_query_of_201_chars_is_rejected(self, user_client, db):
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(symbolQuery="s" * 201)}), db
        )

    def test_symbol_query_length_is_measured_after_trimming(self, user_client):
        put = user_client.put(URL, json={"config": _with(symbolQuery="  " + "s" * 200 + "  ")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "s" * 200

    @pytest.mark.parametrize("blank", ["", "   ", "\t\n "])
    def test_whitespace_only_symbol_query_stores_as_empty(self, user_client, db, blank):
        put = user_client.put(URL, json={"config": _with(symbolQuery=blank)})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == ""
        assert user_client.get(URL).json()["config"]["symbolQuery"] == ""
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["symbolQuery"] == ""

    @pytest.mark.parametrize("query", [123, 1.5, True, ["RELIANCE"], {"q": "RELIANCE"}, None])
    def test_non_string_symbol_query_is_rejected_on_write(self, user_client, db, query):
        # `None` included: the writer emits "" for no query (serializeMarketConfig),
        # so null on write is a type error, unlike indexId where null is the
        # legitimate "no selection" value. Null tolerance lives on READ.
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(symbolQuery=query)}), db
        )

    def test_symbol_query_interior_newline_and_tab_are_kept_verbatim(self, user_client):
        # Only the ends are trimmed. The frontend parser also keeps the
        # string verbatim, so an interior newline round-trips unchanged;
        # surfacedRows decides what it matches, storage does not rewrite it.
        put = user_client.put(URL, json={"config": _with(symbolQuery="  REL\nIA\tNCE  ")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "REL\nIA\tNCE"
        assert user_client.get(URL).json()["config"]["symbolQuery"] == "REL\nIA\tNCE"

    def test_symbol_query_control_characters_are_kept_verbatim(self, user_client, db):
        put = user_client.put(URL, json={"config": _with(symbolQuery="\x00REL\x01IANCE\x00")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "\x00REL\x01IANCE\x00"
        assert user_client.get(URL).json()["config"]["symbolQuery"] == "\x00REL\x01IANCE\x00"
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["symbolQuery"] == "\x00REL\x01IANCE\x00"

    def test_symbol_query_trailing_separator_controls_are_trimmed_as_whitespace(
        self, user_client
    ):
        # Python's str.strip() treats \x1c-\x1f as whitespace (JS trim does
        # not), so a trailing \x1f is trimmed with the padding while an
        # interior \x01 survives. Pinned as-is: no frontend writer emits
        # separator controls, and the stored form is still a deterministic
        # function of the input rather than silent data loss mid-string.
        put = user_client.put(URL, json={"config": _with(symbolQuery="REL\x01IANCE\x1f")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "REL\x01IANCE"
        assert user_client.get(URL).json()["config"]["symbolQuery"] == "REL\x01IANCE"

    def test_symbol_query_of_only_control_characters_is_kept_verbatim(self, user_client):
        # \x00 is not whitespace, so trimming leaves it: the stored query is
        # the control bytes themselves, exactly as the frontend parser would
        # hand them to surfacedRows.
        put = user_client.put(URL, json={"config": _with(symbolQuery="\x00\x01")})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["symbolQuery"] == "\x00\x01"
        assert user_client.get(URL).json()["config"]["symbolQuery"] == "\x00\x01"

    def test_theme_control_characters_are_kept_verbatim(self, user_client, db):
        # Interior newline / NUL are content, not padding: trim only removes
        # leading/trailing whitespace, and the length check sees the result.
        put = user_client.put(URL, json={"config": _with(themes=["AI\nInfra", "\x00EV\x00"])})
        assert put.status_code == 200, put.text
        assert put.json()["config"]["themes"] == ["AI\nInfra", "\x00EV\x00"]
        assert user_client.get(URL).json()["config"]["themes"] == ["AI\nInfra", "\x00EV\x00"]
        db.expire_all()
        assert db.query(UserSavedConfig).one().config["themes"] == ["AI\nInfra", "\x00EV\x00"]


class TestUnknownSiblingAndOldPayload:
    def test_unknown_key_beside_valid_spotlight_fields_is_still_unknown_key(
        self, user_client, db
    ):
        payload = _with(
            themes=["AI Infrastructure"],
            indexId="nifty50",
            symbolQuery="RELIANCE",
            notAField=1,
        )
        response = user_client.put(URL, json={"config": payload})
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == "unknown_key"
        assert response.json()["keys"] == ["notAField"]
        assert db.query(UserSavedConfig).count() == 0

    def test_unknown_key_wins_over_invalid_spotlight_value(self, user_client, db):
        # The unknown-key gate runs before schema validation (the
        # railCollapsed precedent): a typo'd key reports as unknown_key
        # even when a known field is also out of bounds.
        payload = _with(themes=["t" * 65], notAField=1)
        response = user_client.put(URL, json={"config": payload})
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == "unknown_key"
        assert response.json()["keys"] == ["notAField"]
        assert db.query(UserSavedConfig).count() == 0

    def test_unknown_key_inside_nested_filters_beside_spotlight_fields(self, user_client, db):
        response = user_client.put(
            URL,
            json={
                "config": {
                    "universe": "nifty500",
                    "filters": {
                        "themes": ["Banks"],
                        "indexId": "sensex",
                        "symbolQuery": "sbin",
                        "notAField": 1,
                    },
                }
            },
        )
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == "unknown_key"
        assert response.json()["keys"] == ["notAField"]
        assert db.query(UserSavedConfig).count() == 0

    def test_put_empty_config_reads_back_spotlight_defaults(self, user_client):
        put = user_client.put(URL, json={"config": {}})
        assert put.status_code == 200, put.text
        assert put.json()["config"] == DEFAULTS
        got = user_client.get(URL).json()
        assert got["saved"] is True
        assert got["config"] == DEFAULTS

    def test_put_partial_config_fills_spotlight_defaults(self, user_client):
        put = user_client.put(URL, json={"config": {"themes": ["Banks"]}})
        assert put.status_code == 200, put.text
        config = put.json()["config"]
        assert config["themes"] == ["Banks"]
        assert config["indexId"] is None
        assert config["symbolQuery"] == ""
        assert config == {**DEFAULTS, "themes": ["Banks"]}

    def test_stored_old_payload_without_spotlight_keys_keeps_other_filters(
        self, user_client, db
    ):
        _store(db, _with(sort="rsi_desc"))
        stored = db.query(UserSavedConfig).one().config
        for key in ("themes", "indexId", "symbolQuery"):
            stored.pop(key, None)
        db.commit()

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert "warning" not in body
        assert body["config"] == {**DEFAULTS, "sort": "rsi_desc"}


class TestNestedSpotlightShape:
    def test_nested_spotlight_payload_is_stored_flat(self, user_client, db):
        response = user_client.put(
            URL,
            json={
                "config": {
                    "universe": "nifty500",
                    "filters": {
                        "themes": ["Banks"],
                        "indexId": "sensex",
                        "symbolQuery": "sbin",
                    },
                }
            },
        )
        assert response.status_code == 200, response.text
        config = response.json()["config"]
        assert "filters" not in config
        assert config["themes"] == ["Banks"]
        assert config["indexId"] == "sensex"
        assert config["symbolQuery"] == "sbin"
        assert config == {
            **DEFAULTS,
            "universe": "nifty500",
            "themes": ["Banks"],
            "indexId": "sensex",
            "symbolQuery": "sbin",
        }
        assert user_client.get(URL).json()["config"] == config
        db.expire_all()
        stored = db.query(UserSavedConfig).one().config
        assert "filters" not in stored
        assert stored["themes"] == ["Banks"]

    def test_flat_spotlight_fields_win_over_nested_ones(self, user_client, db):
        # Pinned: flatten_market_config merges nested first, flat second --
        # "a flat field winning" -- for every field, spotlight included,
        # with top-level `universe` authoritative on top of that. The
        # frontend parser resolves a both-levels payload the other way
        # round (nested wins), but it never sees one: the backend is the
        # only writer of stored rows and always stores the flattened
        # form, so the GET wire the frontend parses is already flat.
        response = user_client.put(
            URL,
            json={
                "config": {
                    "universe": "nifty500",
                    "themes": ["TopTheme"],
                    "indexId": "topindex",
                    "symbolQuery": "topq",
                    "filters": {
                        "themes": ["NestedTheme"],
                        "indexId": "nestedindex",
                        "symbolQuery": "nestedq",
                    },
                }
            },
        )
        assert response.status_code == 200, response.text
        config = response.json()["config"]
        assert config["themes"] == ["TopTheme"]
        assert config["indexId"] == "topindex"
        assert config["symbolQuery"] == "topq"
        assert user_client.get(URL).json()["config"] == config
        db.expire_all()
        stored = db.query(UserSavedConfig).one().config
        assert stored["themes"] == ["TopTheme"]
        assert stored["indexId"] == "topindex"
        assert stored["symbolQuery"] == "topq"

    def test_flat_null_index_id_wins_over_nested_index_id(self, user_client):
        # A present-but-null top-level key wins too: "no index" at the flat
        # level overrides a nested selection rather than resurrecting it.
        response = user_client.put(
            URL,
            json={
                "config": {
                    "universe": "nifty500",
                    "indexId": None,
                    "filters": {"indexId": "nifty50"},
                }
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["config"]["indexId"] is None
        assert user_client.get(URL).json()["config"]["indexId"] is None


class TestStoredJunkReadSanitise:
    """DB rows written by older/other builds: wrong-type junk degrades
    per-field (type junk item-wise, scalars to their defaults) while the
    rest of the payload survives — the rsiMin marker proves it."""

    @pytest.mark.parametrize("junk_index_id", [123, 1.5, True, ["nifty50"], {"id": "nifty50"}])
    def test_stored_wrong_type_index_id_reads_as_none(self, user_client, db, junk_index_id):
        _store(db, _with(rsiMin=55.0, indexId=junk_index_id))

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert "warning" not in body
        assert body["config"]["indexId"] is None
        assert body["config"]["rsiMin"] == 55.0

    @pytest.mark.parametrize(
        "junk_query", [456, 1.5, True, ["RELIANCE"], {"q": "RELIANCE"}, None]
    )
    def test_stored_wrong_type_symbol_query_reads_as_empty(self, user_client, db, junk_query):
        _store(db, _with(rsiMin=55.0, symbolQuery=junk_query))

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert "warning" not in body
        assert body["config"]["symbolQuery"] == ""
        assert body["config"]["rsiMin"] == 55.0

    def test_stored_junk_theme_items_are_dropped_itemwise(self, user_client, db):
        _store(
            db,
            _with(
                rsiMin=55.0,
                themes=["AI Infrastructure", 123, 1.5, True, None, ["EV"], {"n": "EV"}, "Banks"],
            ),
        )

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert "warning" not in body
        assert body["config"]["themes"] == ["AI Infrastructure", "Banks"]
        assert body["config"]["rsiMin"] == 55.0

    def test_stored_blank_index_id_and_padded_values_read_trimmed(self, user_client, db):
        _store(
            db,
            _with(
                rsiMin=55.0,
                themes=[" EV "],
                indexId="   ",
                symbolQuery="  RELIANCE  ",
            ),
        )

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert body["config"]["themes"] == ["EV"]
        assert body["config"]["indexId"] is None
        assert body["config"]["symbolQuery"] == "RELIANCE"
        assert body["config"]["rsiMin"] == 55.0

    def test_stored_themes_at_200_cap_read_back(self, user_client, db):
        themes = ["t%d" % i for i in range(200)]
        _store(db, _with(themes=themes))

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert body["config"]["themes"] == themes


class TestStoredLengthJunkFallsBackWhole:
    """Pinned divergence from the frontend parser, justified by the
    sectors precedent and the `_normalize_for_read` design comment:
    length/count/container junk stays with the validators, so one such
    field degrades the whole payload to defaults (row kept) instead of
    being dropped item-wise. TestSectorsParityPrecedents proves sectors
    behave identically today."""

    @pytest.mark.parametrize(
        "overrides",
        [
            {"themes": ["AI Infrastructure", ""]},
            {"themes": ["AI Infrastructure", "   "]},
            {"themes": ["t" * 65]},
            {"themes": ["t%d" % i for i in range(201)]},
            {"themes": ["t%d" % i for i in range(200)] + ["t0"]},
            {"themes": "AI Infrastructure"},
            {"themes": {"AI Infrastructure": 1}},
            {"themes": None},
            {"indexId": "i" * 65},
            {"indexId": " " + "i" * 65 + " "},
            {"symbolQuery": "s" * 201},
        ],
    )
    def test_stored_length_or_container_junk_falls_back_to_defaults(
        self, user_client, db, overrides
    ):
        _store(db, _with(rsiMin=55.0, **overrides))
        _assert_read_falls_back_to_defaults(user_client, db)


class TestSectorsParityPrecedents:
    """Executable justification for the pins above: `sectors` — the field
    the Spotlight bounds mirror — already behaves this way on write and
    on read, so themes/indexId/symbolQuery are consistent with the
    existing market.filters contract rather than inventing a new one."""

    def test_put_sectors_201_raw_items_with_a_duplicate_is_rejected(
        self, user_client, db
    ):
        sectors = ["s%d" % i for i in range(200)] + ["s0"]
        _assert_invalid_config(
            user_client.put(URL, json={"config": _with(sectors=sectors)}), db
        )

    @pytest.mark.parametrize(
        "overrides",
        [
            {"sectors": ["IT", ""]},
            {"sectors": ["x" * 65]},
            {"sectors": ["s%d" % i for i in range(201)]},
            {"sectors": "IT"},
            {"sectors": {"IT": 1}},
        ],
    )
    def test_stored_sector_length_or_container_junk_falls_back_to_defaults(
        self, user_client, db, overrides
    ):
        _store(db, _with(rsiMin=55.0, **overrides))
        _assert_read_falls_back_to_defaults(user_client, db)

    def test_stored_non_string_sector_items_are_dropped_itemwise(self, user_client, db):
        # The read tolerance themes mirror: wrong-type items drop, the
        # valid items and every other filter survive.
        _store(db, _with(rsiMin=55.0, sectors=["IT", 123, None, "Banking"]))

        body = user_client.get(URL).json()
        assert body["saved"] is True, body
        assert body["config"]["sectors"] == ["IT", "Banking"]
        assert body["config"]["rsiMin"] == 55.0
