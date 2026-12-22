import importlib.util as _importlib_util
import os as _os
import sys as _sys
from pathlib import Path

# Path context stays UI-local: token files, breadth/options data and experiment
# caches are addressed relative to the app directory, not the repo root.
BASE_DIR = Path(__file__).parent.absolute()

# Shared settings have exactly one definition, in the repo-root config.py.
# `import config` from this directory resolves to this file, so load the root
# module explicitly under a distinct name rather than through the import system.
_ROOT_CONFIG_PATH = BASE_DIR.parent / "config.py"
_spec = _importlib_util.spec_from_file_location("_alphashri_root_config", _ROOT_CONFIG_PATH)
_root_config = _importlib_util.module_from_spec(_spec)
_sys.modules[_spec.name] = _root_config
_spec.loader.exec_module(_root_config)

# Compat aliases: .env.example / local .env / post-create.sh use BACKEND_*
# names while the root module reads JWT_SECRET_KEY / ALLOWED_ORIGINS.
# Canonical wins; empty strings count as unset (blank compose pass-throughs).
# JWT_SECRET_KEY has no local fallback: the root module already fails closed
# outside dev/test, so re-adding the public dev secret here would undo that.
# Written back to the root module so its is_origin_allowed() sees the
# resolved origins; the re-export loop below then mirrors both values.
_root_config.JWT_SECRET_KEY = (
    _os.getenv("JWT_SECRET_KEY")
    or _os.getenv("BACKEND_JWT_SECRET")
    or _root_config.JWT_SECRET_KEY
)
_root_config.ALLOWED_ORIGINS = [
    _origin.strip()
    for _origin in (
        _os.getenv("ALLOWED_ORIGINS")
        or _os.getenv("BACKEND_ALLOWED_ORIGINS")
        or "https://alphashri.pages.dev,http://localhost:5173"  # root config.py default
    ).split(",")
    if _origin.strip()
]

_REEXPORTED_NAMES = (
    "IST",
    "PORT",
    "ALLOWED_ORIGINS",
    "ALLOWED_ORIGIN_PATTERNS",
    "TRUSTED_PROXY_IPS",
    "is_origin_allowed",
    "DATABASE_URL",
    # LOCAL_DB_PATH stays local: it is only defined when DATABASE_URL is unset
    # and belongs to the UI's own path context, not the shared settings.
    "JWT_SECRET_KEY",
    "JWT_ALGORITHM",
    "ACCESS_TOKEN_EXPIRE_MINUTES",
    "REFRESH_TOKEN_EXPIRE_DAYS",
    "UPSTOX_API_KEY",
    "UPSTOX_API_SECRET",
    "UPSTOX_ANALYTICS_TOKEN",
    "UPSTOX_ACCESS_TOKEN",
    "UPSTOX_CONFIG",
    "OPENROUTER_API_KEY",
    "API_BASE_URL",
    "FRONTEND_URL",
    "REDIS_URL",
    "FYERS_CLIENT_ID",
    "FYERS_SECRET_ID",
    "FYERS_ACCESS_TOKEN",
    "FYERS_PIN",
    "FYERS_CONFIG",
    "ENVIRONMENT",
    "RAILWAY_URL",
    "TELEGRAM_CONFIG",
)
for _name in _REEXPORTED_NAMES:
    if hasattr(_root_config, _name):
        globals()[_name] = getattr(_root_config, _name)
