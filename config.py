import os
import fnmatch
from datetime import timedelta, timezone
from pathlib import Path
from dotenv import load_dotenv

# Canonical settings for both the bot/upstox_trader processes and the API.
# stock-screener-ui/config.py re-exports these; new shared settings belong here.

IST = timezone(timedelta(hours=5, minutes=30))

BASE_DIR = Path(__file__).parent.absolute()
UI_DIR = BASE_DIR / "stock-screener-ui"

# load_dotenv(override=False) keeps a real environment variable ahead of any
# file; among files the first loaded wins, so .env.local outranks .env.dev and
# .env. Both directories are read so bot and API processes see the same env.
for _env_dir, _env_name in (
    (BASE_DIR, ".env.local"),
    (UI_DIR, ".env.local"),
    (BASE_DIR, ".env.dev"),
    (UI_DIR, ".env.dev"),
    (BASE_DIR, ".env"),
    (UI_DIR, ".env"),
):
    _env_file = _env_dir / _env_name
    if _env_file.exists():
        load_dotenv(_env_file, override=False)

PORT = int(os.getenv("PORT", 8765))
# BACKEND_* aliases (templates/local .env): canonical wins, empty counts as
# unset -- mirrors the UPSTOX_*/FYERS_* `or` chains below, and the compat
# overwrite in stock-screener-ui/config.py (now redundant but idempotent).
ALLOWED_ORIGINS = (
    os.getenv("ALLOWED_ORIGINS")
    or os.getenv("BACKEND_ALLOWED_ORIGINS")
    or "https://alphashri.pages.dev,http://localhost:5173"
).split(",")
ALLOWED_ORIGINS = [o.strip() for o in ALLOWED_ORIGINS if o.strip()]
# *.app.github.dev covers GitHub Codespaces forwarded-port origins, whose
# hostnames are per-codespace (e.g. https://<name>-5173.app.github.dev).
ALLOWED_ORIGIN_PATTERNS = os.getenv(
    "ALLOWED_ORIGIN_PATTERNS",
    "https://*.alphashri.pages.dev,https://*.app.github.dev,http://localhost:*,http://127.0.0.1:*,http://192.168.*.*:*",
).split(",")
ALLOWED_ORIGIN_PATTERNS = [p.strip() for p in ALLOWED_ORIGIN_PATTERNS if p.strip()]

# Reverse proxies allowed to speak for the client via X-Forwarded-For (login
# throttling). Comma-separated IPs/CIDRs; empty trusts nobody and the socket
# peer address is used. Never a wildcard: a spoofed header would otherwise let
# an attacker fill someone else's failure bucket.
TRUSTED_PROXY_IPS = [
    _proxy.strip()
    for _proxy in os.getenv("TRUSTED_PROXY_IPS", "").split(",")
    if _proxy.strip()
]


def is_origin_allowed(origin: str) -> bool:
    if origin in ALLOWED_ORIGINS:
        return True
    for pattern in ALLOWED_ORIGIN_PATTERNS:
        if fnmatch.fnmatch(origin, pattern):
            return True
    return False

DATABASE_URL = os.getenv("DATABASE_URL")
if not DATABASE_URL:
    # The populated DB lives with the app; both processes must reach that file.
    LOCAL_DB_PATH = UI_DIR / "db" / "alphashri.db"
    DATABASE_URL = f"sqlite:///{LOCAL_DB_PATH}"
else:
    # sqlite:///./db/... is relative to the app dir, not the process CWD.
    if DATABASE_URL.startswith("sqlite:///./"):
        rel_path = DATABASE_URL[len("sqlite:///."):]
        abs_path = UI_DIR / rel_path.lstrip("/")
        DATABASE_URL = f"sqlite:///{abs_path}"

# Fix Render/Heroku postgres:// prefix
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

# JWT signing secret. The public development secret is only acceptable in an
# explicitly non-production environment (local dev, Codespaces, tests, CI);
# anywhere else a missing secret is a startup error, not a silent fallback to a
# value that is published in this repository.
_DEV_ONLY_SECRET = "alphashri-dev-secret-key-do-not-use-in-production"
_DEV_ENVIRONMENTS = {"local", "dev", "development", "test", "testing", "ci"}


def is_dev_or_test_environment() -> bool:
    # No implicit "local" default: an unset ENVIRONMENT must never opt a
    # deployment into the public dev secret. Local runs set ENVIRONMENT=local
    # (env templates / start script) and CI sets CI_MODE=1.
    if os.getenv("CI_MODE", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    environment = (os.getenv("ENVIRONMENT") or "").strip().lower()
    return environment in _DEV_ENVIRONMENTS


JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY") or os.getenv("BACKEND_JWT_SECRET")
if not JWT_SECRET_KEY:
    if is_dev_or_test_environment():
        JWT_SECRET_KEY = _DEV_ONLY_SECRET
    else:
        raise RuntimeError(
            "JWT_SECRET_KEY is not set. Refusing to start outside a dev/test "
            "environment with the public development secret; set "
            "JWT_SECRET_KEY (or BACKEND_JWT_SECRET)."
        )
JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24
REFRESH_TOKEN_EXPIRE_DAYS = 7

UPSTOX_API_KEY = os.getenv("UPSTOX_API_KEY") or os.getenv("UPSTOX_CLIENT_ID")
UPSTOX_API_SECRET = os.getenv("UPSTOX_API_SECRET") or os.getenv("UPSTOX_CLIENT_SECRET")
# The sole Upstox credential. api/upstox_token.py reads the environment directly
# at call time; this module-level value is only for unmigrated scripts.
UPSTOX_ANALYTICS_TOKEN = os.getenv("UPSTOX_ANALYTICS_TOKEN", "")
# Deprecated (Wave 5): alias of the analytics token, never a second env read, so
# unmigrated scripts cannot silently pick up a different credential.
UPSTOX_ACCESS_TOKEN = UPSTOX_ANALYTICS_TOKEN
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY")

API_BASE_URL = os.getenv("API_BASE_URL", f"http://localhost:{PORT}")
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

UPSTOX_CONFIG = {
    "api_key": UPSTOX_API_KEY or "",
    "api_secret": UPSTOX_API_SECRET or "",
    # Deprecated (Wave 5): mirror of UPSTOX_ANALYTICS_TOKEN, not a separate source.
    "access_token": UPSTOX_ANALYTICS_TOKEN,
    "api_key_primary": os.getenv("UPSTOX_API_KEY_PRIMARY", UPSTOX_API_KEY or ""),
    "api_secret_primary": os.getenv("UPSTOX_API_SECRET_PRIMARY", UPSTOX_API_SECRET or ""),
    "username": os.getenv("UPSTOX_USERNAME", ""),
    "password": os.getenv("UPSTOX_PASSWORD", ""),
}

# --- Fyers (API v3) ---
FYERS_CLIENT_ID = os.getenv("FYERS_CLIENT_ID") or os.getenv("FYERS_APP_ID")
FYERS_SECRET_ID = os.getenv("FYERS_SECRET_ID") or os.getenv("FYERS_SECRET_KEY")
FYERS_ACCESS_TOKEN = os.getenv("FYERS_ACCESS_TOKEN")
FYERS_PIN = os.getenv("FYERS_PIN")
FYERS_CONFIG = {
    "client_id": FYERS_CLIENT_ID or "",
    "secret_id": FYERS_SECRET_ID or "",
}

ENVIRONMENT = os.getenv("ENVIRONMENT", "local")
RAILWAY_URL = os.getenv("RAILWAY_URL", "")

TELEGRAM_CONFIG = {
    "bot_token": os.getenv("TELEGRAM_BOT_TOKEN", ""),
    "chat_id": os.getenv("TELEGRAM_CHAT_ID", ""),
    "enabled": os.getenv("TELEGRAM_ENABLED", "true").lower() in ("true", "1", "yes"),
}
