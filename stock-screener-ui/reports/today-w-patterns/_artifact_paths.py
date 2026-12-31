"""Writable artifact root for W/M reports (Codespaces path with portable fallback)."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

CODESPACE_ROOT = Path("/workspaces/test-rag/.agent-artifacts/w-m-research")


def wm_artifact_root() -> Path:
    """Use the shared Codespaces artifact dir when writable, else a temp dir."""
    try:
        if os.access("/workspaces", os.W_OK):
            CODESPACE_ROOT.mkdir(parents=True, exist_ok=True)
            return CODESPACE_ROOT
    except OSError:
        pass
    fallback = Path(tempfile.gettempdir()) / "w-m-research"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback
