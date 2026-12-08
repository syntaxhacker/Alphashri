"""Guard: tracked files must not contain credentials or be secret-bearing files.

The scan reports ``path:line: pattern`` only - it never echoes the matched
value, so a failure can be pasted into a PR or an issue safely.

Run: ``.venv/bin/python -m pytest tests/test_no_committed_secrets.py -q``
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

# Anything bigger is treated as a data blob; credentials live in code/config.
MAX_SCAN_BYTES = 5 * 1024 * 1024
_BINARY_PROBE = 8192

_SKIP_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".hypothesis",
    ".mypy_cache",
    ".ruff_cache",
    "dist",
    "coverage",
}

_BINARY_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz",
    ".parquet", ".pkl", ".pickle", ".joblib", ".db", ".sqlite", ".woff",
    ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".webm", ".so", ".pyc", ".npy",
    ".npz", ".h5", ".onnx", ".bin",
}

# High-signal credential shapes. Keep these specific: a guard that cries wolf
# gets deleted, and a deleted guard protects nothing.
_CONTENT_RULES = [
    ("jwt", re.compile(rb"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}")),
    ("private-key", re.compile(rb"-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----")),
    ("aws-access-key-id", re.compile(rb"\bAKIA[0-9A-Z]{16}\b")),
    ("github-token", re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b")),
    ("slack-token", re.compile(rb"\bxox[abprs]-[A-Za-z0-9-]{10,}\b")),
    ("google-api-key", re.compile(rb"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("openai-key", re.compile(rb"\bsk-[A-Za-z0-9]{32,}\b")),
    ("telegram-bot-token", re.compile(rb"\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b")),
    ("stripe-live-key", re.compile(rb"\bsk_live_[A-Za-z0-9]{20,}\b")),
]

# NAME=value pairs whose value is long enough to be a real credential.
_ASSIGNMENT_RULES = [
    ("upstox-token", re.compile(rb"UPSTOX_[A-Z0-9_]*(?:TOKEN|SECRET|KEY)\s*[:=]\s*['\"]?([A-Za-z0-9_.:/+-]{24,})")),
    ("jwt-secret", re.compile(rb"(?:BACKEND_)?JWT_SECRET\s*[:=]\s*['\"]?([A-Za-z0-9_./+=-]{16,})")),
]

_PLACEHOLDER = re.compile(
    r"^(?:<|\$\{|\.\.\.|x+$|your[-_]|replace[-_]|change[-_]|placeholder|example|dummy|fake|sample|test[-_]?|dev[-_]?)",
    re.IGNORECASE,
)

_SECRET_FILE_NAMES = [
    re.compile(r"(?:^|/)\.env$"),
    re.compile(r"(?:^|/)\.env\.(?!example$)[^/]+$"),
    re.compile(r"(?:^|/)(?:ana\.txt|\.upstox_token\.json|\.netrc|\.pgpass|\.npmrc|\.pypirc|secrets\.toml)$"),
    re.compile(r"\.(?:pem|key|p12|pfx|jks|keystore|ppk|token|jwt|secret)$", re.IGNORECASE),
    re.compile(r"(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)"),
    re.compile(r"(?:^|/)(?:credentials|service-account[^/]*)\.json$"),
]

# Tracked on purpose; keep this list empty unless the file provably holds no
# credential, and say why.
_TRACKED_ENV_ALLOW = {
    "stock-screener-ui/.env.production": "only public VITE_API/VITE_WS URLs, no credentials",
}


def _tracked_paths(root: Path) -> list[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z"],
            capture_output=True,
            check=True,
            timeout=120,
        )
    except (OSError, subprocess.SubprocessError):
        return sorted(
            str(p.relative_to(root))
            for p in root.rglob("*")
            if p.is_file() and not _skip_path(p.relative_to(root))
        )
    return [p for p in proc.stdout.decode("utf-8", "surrogateescape").split("\0") if p]


def _skip_path(rel: Path) -> bool:
    return any(part in _SKIP_DIRS for part in rel.parts)


def scan_text(data: bytes) -> list[tuple[int, str]]:
    """Return ``(line, label)`` hits; never the matched text."""
    hits: list[tuple[int, str]] = []
    for lineno, line in enumerate(data.splitlines(), 1):
        for label, rx in _CONTENT_RULES:
            if rx.search(line):
                hits.append((lineno, label))
        for label, rx in _ASSIGNMENT_RULES:
            match = rx.search(line)
            if match and not _PLACEHOLDER.match(match.group(1).decode("utf-8", "replace")):
                hits.append((lineno, label))
    return hits


def scan_file(path: Path) -> list[tuple[int, str]]:
    if path.suffix.lower() in _BINARY_SUFFIXES:
        return []
    if path.stat().st_size > MAX_SCAN_BYTES:
        return []
    with path.open("rb") as fh:
        head = fh.read(_BINARY_PROBE)
        if b"\0" in head:
            return []
        data = head + fh.read()
    return scan_text(data)


def collect_violations(root: Path = REPO_ROOT) -> list[str]:
    problems: list[str] = []
    for rel in _tracked_paths(root):
        if any(rx.search(rel) for rx in _SECRET_FILE_NAMES) and rel not in _TRACKED_ENV_ALLOW:
            problems.append(f"{rel}: secret-bearing file is tracked")
        path = root / rel
        if not path.is_file():
            continue
        for lineno, label in scan_file(path):
            problems.append(f"{rel}:{lineno}: {label}")
    return problems


@pytest.mark.unit
def test_no_committed_secrets() -> None:
    problems = collect_violations()
    assert problems == [], (
        "Credential-shaped content or a secret-bearing file is tracked.\n"
        "Remove it from the index, rotate the credential, and keep it in env vars.\n"
        + "\n".join(problems)
    )


@pytest.mark.unit
def test_detector_flags_planted_credentials(tmp_path: Path) -> None:
    jwt = "eyJ" + "a" * 20 + "." + "b" * 20 + "." + "c" * 30
    fixture = tmp_path / "leak.env"
    fixture.write_text(
        f"UPSTOX_ANALYTICS_TOKEN={jwt}\n"
        "-----BEGIN " + "PRIVATE KEY-----\n",
        encoding="utf-8",
    )

    hits = scan_file(fixture)
    labels = {label for _, label in hits}

    assert {"jwt", "upstox-token", "private-key"} <= labels
    reported = [f"{fixture}:{lineno}: {label}" for lineno, label in hits]
    assert all(jwt not in line for line in reported), "guard must mask the secret value"


@pytest.mark.unit
def test_placeholders_are_not_flagged(tmp_path: Path) -> None:
    fixture = tmp_path / ".env.example"
    fixture.write_text(
        "UPSTOX_ANALYTICS_TOKEN=\n"
        "BACKEND_JWT_SECRET=replace-me-with-openssl-rand-hex-32\n"
        "TELEGRAM_BOT_TOKEN=\n",
        encoding="utf-8",
    )

    assert scan_file(fixture) == []
