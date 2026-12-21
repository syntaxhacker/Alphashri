"""Single source for the pytest tier policy shared by CI and local tooling.

Both ``scripts/ci/check_pytest_tiers.py`` (the PR guard) and
``scripts/test/run_changed.py`` (the local diff runner) must agree on which
tests PR CI runs and which directories are heavy-category. Keeping the strings
here stops the two copies from drifting apart.

This module has no third-party dependencies and is imported by scripts, not by
the application.
"""

# The PR gate's include filter: only marked unit tests that are not slow.
PR_MARKER = "unit and not slow"

# The exclusion expression used by the non-PR selection: drops exactly the
# heavy categories while keeping unmarked unit/API tests.
HEAVY_MARKER = (
    "not (slow or slow_testcontainers or integration or contract "
    "or e2e or testcontainers or postgres)"
)

# Directories pytest never runs in CI (heavy category or pytest.ini
# norecursedirs), so a changed file there is not a silently-skipped PR test.
EXCLUDED_TEST_DIRS = (
    "tests/integration/",
    "tests/contract/",
    "tests/e2e/",
    "tests/testcontainers/",
    "tests/needs_review/",
    "tests/backtest/",
    "tests/strategies/",
)
