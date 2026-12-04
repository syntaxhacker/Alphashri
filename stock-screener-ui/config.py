import importlib.util as _importlib_util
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

_REEXPORTED_NAMES = (
    "IST",
    "PORT",
    "ALLOWED_ORIGINS",
    "ALLOWED_ORIGIN_PATTERNS",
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
