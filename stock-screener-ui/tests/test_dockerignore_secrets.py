"""Guard: Docker build contexts must never carry local secrets.

The Dockerfiles end with ``COPY . .``, so ``.dockerignore`` is the only thing
standing between a filled-in ``.env`` or a live broker token dump and an image
layer. Probe names mirror the secret-bearing files in
``tests/test_no_committed_secrets.py``.

Run: ``.venv/bin/python -m pytest tests/test_dockerignore_secrets.py -q``
"""

from __future__ import annotations

import fnmatch
from pathlib import Path, PurePosixPath

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

ROOT_IGNORE = REPO_ROOT / ".dockerignore"
UI_IGNORE = REPO_ROOT / "stock-screener-ui" / ".dockerignore"

DOCKERIGNORE_FILES = [ROOT_IGNORE, UI_IGNORE]

# Relative to each build context root. Nested entries prove the pattern still
# works below the top level, not just for a file sitting next to the Dockerfile.
SECRET_PROBES = [
    ".env",
    ".env.local",
    ".env.production",
    ".env.staging",
    "ana.txt",
    ".upstox_token.json",
    "server.pem",
    "server.key",
    "cert.p12",
    "cert.pfx",
    "cert.jks",
    "id_rsa",
    "id_ed25519",
    "secrets.toml",
    ".netrc",
    ".pgpass",
    ".npmrc",
    ".pypirc",
    "credentials.json",
    "service-account-prod.json",
    "session.jwt",
    "api.token",
    "broker.secret",
    "alphashri.db",
    "alphashri.db-wal",
    # Nested paths: a rule must match at depth too.
    "config/.env",
    "certs/server.pem",
    "keys/id_rsa",
    ".streamlit/secrets.toml",
    "db/alphashri.db",
]

# Files a Dockerfile COPY step needs; a secret rule must not swallow them.
REQUIRED_BUILD_INPUTS = {
    ROOT_IGNORE: [
        "requirements.txt",
        "upstox_trader/screeners/tv_screen_usage.py",
    ],
    UI_IGNORE: [
        "api/requirements.txt",
        "api_server_fastapi.py",
        "config.py",
    ],
}


def _patterns(dockerignore: Path) -> list[str]:
    patterns: list[str] = []
    for raw in dockerignore.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            patterns.append(line)
    return patterns


def _matches_component(pattern: str, rel: str) -> bool:
    if "/" not in pattern:
        return fnmatch.fnmatchcase(PurePosixPath(rel).name, pattern)
    return PurePosixPath(rel).match(pattern)


def _matches(pattern: str, rel: str) -> bool:
    """Docker matches a pattern against the path or any of its parents."""
    candidates = [rel]
    parent = PurePosixPath(rel).parent
    while str(parent) != ".":
        candidates.append(str(parent))
        parent = parent.parent
    return any(_matches_component(pattern, candidate) for candidate in candidates)


def _is_excluded(patterns: list[str], rel: str) -> bool:
    """Last match wins, same as Docker: a later ``!pattern`` re-includes."""
    excluded = False
    for pattern in patterns:
        negated = pattern.startswith("!")
        body = pattern[1:] if negated else pattern
        if _matches(body.rstrip("/"), rel):
            excluded = not negated
    return excluded


@pytest.mark.unit
@pytest.mark.parametrize(
    "dockerignore",
    DOCKERIGNORE_FILES,
    ids=lambda path: str(path.relative_to(REPO_ROOT)),
)
def test_dockerignore_excludes_secret_files(dockerignore: Path) -> None:
    assert dockerignore.is_file(), f"missing {dockerignore}"
    patterns = _patterns(dockerignore)
    leaked = [probe for probe in SECRET_PROBES if not _is_excluded(patterns, probe)]
    assert leaked == [], (
        f"{dockerignore.relative_to(REPO_ROOT)} lets secret-bearing paths into "
        f"the build context: {leaked}"
    )


@pytest.mark.unit
@pytest.mark.parametrize(
    "dockerignore",
    DOCKERIGNORE_FILES,
    ids=lambda path: str(path.relative_to(REPO_ROOT)),
)
def test_dockerignore_keeps_build_inputs(dockerignore: Path) -> None:
    patterns = _patterns(dockerignore)
    blocked = [
        rel for rel in REQUIRED_BUILD_INPUTS[dockerignore] if _is_excluded(patterns, rel)
    ]
    assert blocked == [], (
        f"{dockerignore.relative_to(REPO_ROOT)} excludes files the Dockerfile "
        f"COPY steps need: {blocked}"
    )
