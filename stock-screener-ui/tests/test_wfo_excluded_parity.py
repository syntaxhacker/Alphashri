"""FE<->BE parity for the week42 walk-forward exclusion set.

The walk-forward selector hides the 12 week42 ids on the frontend
(``WFO_EXCLUDED_IDS`` in ``WalkForwardPanel.tsx``) because those strategies
ignore ``days`` and run over the full cached daily history; the backend
special-cases the same 12 in ``backtest.walkforward_api.WEEK42_STRATEGY_IDS``.
There is no generated contract shared between the layers, so this test parses
the TS literal straight from source (the pattern in
``tests/api/test_user_configs.py``) and compares it against the imported
backend constant: a drift on either side fails here instead of silently
showing/hiding the wrong strategies in the selector.

Backend side uses a real import (not a source re-parse) for truth: mirroring
``tests/test_walkforward_api.py``, ``backtest.walkforward_api`` is cheap to
import -- its top level pulls only stdlib + numpy (everything heavier is
lazy), so no app/server/DB stack comes in.
"""

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import backtest.walkforward_api as wfo  # noqa: E402

pytestmark = pytest.mark.unit

EXPECTED_COUNT = 12

_WFO_EXCLUDED_TS = ROOT / "src" / "components" / "backtest" / "WalkForwardPanel.tsx"

# Primary form today: ``export const WFO_EXCLUDED_IDS: ReadonlySet<string> =
# new Set([ ... ]);`` -- tolerate an optional type annotation and an optional
# generic on ``Set``, any whitespace/newlines, and single or double quotes.
_WFO_NEW_SET_RE = re.compile(
    r"WFO_EXCLUDED_IDS\b(?:\s*:[^=;]+?)?\s*=\s*new\s+Set\s*(?:<[^>]*>)?\s*\(\s*\["
    r"(?P<body>.*?)\]\s*\)",
    re.DOTALL,
)
# Fallback if the declaration is ever refactored to a plain array literal
# (``= [...]`` / ``= [...] as const``) instead of ``new Set([...])``.
_WFO_ARRAY_RE = re.compile(
    r"WFO_EXCLUDED_IDS\b(?:\s*:[^=;]+?)?\s*=\s*\["
    r"(?P<body>.*?)\]",
    re.DOTALL,
)
_QUOTED_STRING_RE = re.compile(r"""["']([^"'\n]+)["']""")
_BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_LINE_COMMENT_RE = re.compile(r"//[^\n]*")


def _frontend_wfo_excluded_ids() -> list[str]:
    """Read ``WFO_EXCLUDED_IDS`` straight from the TS source.

    Comments inside the literal are stripped first so a commented-out id is
    never counted as a live exclusion.
    """
    source = _WFO_EXCLUDED_TS.read_text()
    for pattern in (_WFO_NEW_SET_RE, _WFO_ARRAY_RE):
        matches = pattern.findall(source)
        if matches:
            assert len(matches) == 1, (
                f"expected exactly one WFO_EXCLUDED_IDS definition in "
                f"{_WFO_EXCLUDED_TS}, found {len(matches)}"
            )
            body = _LINE_COMMENT_RE.sub("", _BLOCK_COMMENT_RE.sub("", matches[0]))
            values = _QUOTED_STRING_RE.findall(body)
            assert values, f"no ids parsed from WFO_EXCLUDED_IDS in {_WFO_EXCLUDED_TS}"
            return values
    raise AssertionError(f"WFO_EXCLUDED_IDS not found in {_WFO_EXCLUDED_TS}")


def _assert_id_shape(ids: list[str], label: str) -> None:
    assert len(ids) == EXPECTED_COUNT, f"{label}: expected {EXPECTED_COUNT} ids, got {len(ids)}: {ids}"
    assert len(ids) == len(set(ids)), f"{label}: duplicate ids in {ids}"
    for strategy_id in ids:
        assert isinstance(strategy_id, str), f"{label}: non-string id {strategy_id!r}"
        assert strategy_id, f"{label}: empty id in {ids}"
        assert strategy_id == strategy_id.strip(), f"{label}: id {strategy_id!r} has surrounding whitespace"
        # Canonical strategy ids are lowercase (the panel lowercases incoming
        # ids before lookup), so an uppercase literal would never match.
        assert strategy_id == strategy_id.lower(), f"{label}: id {strategy_id!r} is not lowercase"


def test_frontend_wfo_excluded_ids_shape():
    _assert_id_shape(_frontend_wfo_excluded_ids(), "frontend WFO_EXCLUDED_IDS")


def test_backend_week42_ids_match_frontend_wfo_excluded_ids():
    frontend = _frontend_wfo_excluded_ids()
    backend = list(wfo.WEEK42_STRATEGY_IDS)
    _assert_id_shape(frontend, "frontend WFO_EXCLUDED_IDS")
    _assert_id_shape(backend, "backend walkforward_api.WEEK42_STRATEGY_IDS")
    assert set(frontend) == set(backend), (
        "WFO_EXCLUDED_IDS (WalkForwardPanel.tsx) and "
        "walkforward_api.WEEK42_STRATEGY_IDS drifted: "
        f"only frontend={sorted(set(frontend) - set(backend))}, "
        f"only backend={sorted(set(backend) - set(frontend))}"
    )


def test_each_id_is_in_the_registered_week42_adapter_set():
    frontend = set(_frontend_wfo_excluded_ids())
    backend = set(wfo.WEEK42_STRATEGY_IDS)

    # The validator-profile copy in the adapters package (cheap import: it
    # pulls in no strategy modules) must describe the same set.
    from backtest.adapters import WEEK42_STRATEGY_IDS as ADAPTER_PROFILE_IDS

    assert set(ADAPTER_PROFILE_IDS) == frontend == backend, (
        "backtest.adapters.WEEK42_STRATEGY_IDS drifted from the FE/BE sets: "
        f"only adapters={sorted(set(ADAPTER_PROFILE_IDS) - frontend)}, "
        f"only frontend/backend={sorted(frontend - set(ADAPTER_PROFILE_IDS))}"
    )

    # Importing the week42 adapter module registers its 12 ids (registration
    # happens at import, backtest/adapters/week42.py) -- every excluded id
    # must be backed by a registered adapter.
    from backtest.adapters import registered_ids
    from backtest.adapters.week42 import WEEK42_STRATEGY_IDS as WEEK42_ADAPTER_IDS

    assert set(WEEK42_ADAPTER_IDS) == frontend == backend, (
        "backtest.adapters.week42.WEEK42_STRATEGY_IDS drifted from the FE/BE sets: "
        f"only week42 adapter={sorted(set(WEEK42_ADAPTER_IDS) - frontend)}, "
        f"only frontend/backend={sorted(frontend - set(WEEK42_ADAPTER_IDS))}"
    )
    unregistered = sorted(frontend - set(registered_ids()))
    assert not unregistered, f"week42 ids with no registered adapter: {unregistered}"
