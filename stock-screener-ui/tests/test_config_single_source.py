"""UI config re-exports the shared settings defined in the root config.py."""
import importlib
import importlib.util
import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

UI_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = UI_DIR.parent
UI_CONFIG_PATH = (UI_DIR / "config.py").resolve()
if str(UI_DIR) in sys.path:
    sys.path.remove(str(UI_DIR))
sys.path.insert(0, str(UI_DIR))


def _ensure_ui_config_in_sys_modules():
    """Resolve sys.modules['config'] to UI_DIR/config.py by path, not by sys.path order.

    Other tests in the same xdist worker prepend the repo root to sys.path and
    import config, caching the root config.py under the name 'config'. _reload
    then re-executes the wrong file into a stale module object.
    """
    global config
    cached = sys.modules.get("config")
    cached_path = getattr(cached, "__file__", None)
    if cached_path and Path(cached_path).resolve() == UI_CONFIG_PATH:
        config = cached
        return cached
    spec = importlib.util.spec_from_file_location("config", UI_CONFIG_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules["config"] = module
    config = module
    spec.loader.exec_module(module)
    return module


_ensure_ui_config_in_sys_modules()
import config  # noqa: E402 — path must be set up first


def _reload_config_without_dotenv():
    # importlib.reload() re-finds the module via sys.path, so ensure UI_DIR
    # leads the repo root and sys.modules["config"] is the UI module before
    # reloading (another test may have clobbered either during the session).
    if str(UI_DIR) in sys.path:
        sys.path.remove(str(UI_DIR))
    sys.path.insert(0, str(UI_DIR))
    _ensure_ui_config_in_sys_modules()
    # Root config.py re-reads .env files (override=False) on exec, so clearing
    # os.environ alone is repopulated from any local .env on reload. Patch
    # dotenv.load_dotenv itself (not config's binding): the shim execs a fresh
    # root module that re-imports it, so patching the old module would miss.
    with patch("dotenv.load_dotenv", return_value=False):
        importlib.reload(config)


@pytest.mark.unit
def test_import_config_from_ui_dir_resolves_ui_local_module():
    assert Path(config.__file__).resolve() == (UI_DIR / "config.py").resolve()


@pytest.mark.unit
def test_root_config_is_loaded_under_a_distinct_module_name():
    assert hasattr(config, "_root_config")
    assert Path(config._root_config.__file__).resolve() == (ROOT_DIR / "config.py").resolve()
    assert config._root_config.__name__ != "config"


@pytest.mark.unit
def test_all_shared_settings_are_reexported_from_root():
    # LOCAL_DB_PATH is UI-local (conditional on DATABASE_URL being unset), not
    # a shared re-export; it is absent from _REEXPORTED_NAMES by design.
    for name in config._REEXPORTED_NAMES:
        assert hasattr(config, name), name
        if hasattr(config._root_config, name):
            assert getattr(config, name) == getattr(config._root_config, name), name
    # Mutable/stateful values are shared by reference, not copied.
    assert config.TELEGRAM_CONFIG is config._root_config.TELEGRAM_CONFIG
    assert config.UPSTOX_CONFIG is config._root_config.UPSTOX_CONFIG
    assert config.IST is config._root_config.IST
    assert config.BASE_DIR.resolve() == UI_DIR.resolve()


@pytest.mark.unit
def test_canonical_settings_are_shared_by_both_processes():
    with patch.dict(os.environ, {"ENVIRONMENT": "local"}, clear=True):
        _reload_config_without_dotenv()
        assert config.ALLOWED_ORIGINS == config._root_config.ALLOWED_ORIGINS
        assert config.ALLOWED_ORIGIN_PATTERNS == config._root_config.ALLOWED_ORIGIN_PATTERNS
        assert "https://alphashri.pages.dev" in config.ALLOWED_ORIGINS
        assert "http://localhost:5173" in config.ALLOWED_ORIGINS
        for origin in (
            "https://alphashri.pages.dev",
            "https://preview.alphashri.pages.dev",
            "http://localhost:5173",
            "http://127.0.0.1:8765",
            "http://192.168.1.42:5173",
            # GitHub Codespaces forwarded-port origins (per-codespace hostnames)
            "https://silver-palm-tree-v6v59wp7jv5qh9j7-5173.app.github.dev",
            "https://silver-palm-tree-v6v59wp7jv5qh9j7-8765.app.github.dev",
            "https://example-5173.preview.app.github.dev",
        ):
            assert config.is_origin_allowed(origin), origin
        assert not config.is_origin_allowed("https://evil.example")
        assert "*" not in config.ALLOWED_ORIGINS + config.ALLOWED_ORIGIN_PATTERNS

        assert config.DATABASE_URL == f"sqlite:///{UI_DIR / 'db' / 'alphashri.db'}"
        assert set(config.UPSTOX_CONFIG) == {
            "api_key", "api_secret", "access_token", "api_key_primary",
            "api_secret_primary", "username", "password",
        }

    with patch.dict(os.environ, {"DATABASE_URL": "sqlite:///./db/alphashri.db", "ENVIRONMENT": "local"}, clear=True):
        _reload_config_without_dotenv()
        assert config.DATABASE_URL == f"sqlite:///{UI_DIR / 'db' / 'alphashri.db'}"
    importlib.reload(config)


@pytest.mark.unit
def test_database_default_is_the_real_db_for_both_processes():
    real_db = UI_DIR / "db" / "alphashri.db"
    with patch.dict(os.environ, {"ENVIRONMENT": "local"}, clear=True):
        _reload_config_without_dotenv()
        assert config.DATABASE_URL == config._root_config.DATABASE_URL
        assert config.DATABASE_URL == f"sqlite:///{real_db}"
        assert config.DATABASE_URL.endswith("stock-screener-ui/db/alphashri.db")
        # The DB is gitignored, so CI's checkout has no data file to size-check.
        if real_db.exists():
            assert real_db.stat().st_size > 100_000

    with patch.dict(os.environ, {"DATABASE_URL": "sqlite:///./db/alphashri.db", "ENVIRONMENT": "local"}, clear=True):
        _reload_config_without_dotenv()
        assert config.DATABASE_URL == f"sqlite:///{real_db}"
    importlib.reload(config)


@pytest.mark.unit
def test_unset_environment_without_jwt_secret_fails_closed():
    """No ENVIRONMENT is not an implicit dev environment."""
    with patch.dict(os.environ, {}, clear=True):
        with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
            _reload_config_without_dotenv()
    importlib.reload(config)


@pytest.mark.unit
@pytest.mark.parametrize(
    "dev_env",
    [{"ENVIRONMENT": "local"}, {"ENVIRONMENT": "test"}, {"CI_MODE": "1"}],
    ids=["local", "test", "ci_mode"],
)
def test_explicit_dev_flags_get_the_dev_jwt_secret(dev_env):
    with patch.dict(os.environ, dev_env, clear=True):
        _reload_config_without_dotenv()
        assert config.JWT_SECRET_KEY == (
            "alphashri-dev-secret-key-do-not-use-in-production"
        )
    importlib.reload(config)


@pytest.mark.unit
def test_missing_jwt_secret_fails_outside_dev_and_test():
    """The public dev secret must never be an implicit production default."""
    with patch.dict(os.environ, {"ENVIRONMENT": "production"}, clear=True):
        with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
            _reload_config_without_dotenv()
    importlib.reload(config)


@pytest.mark.unit
def test_ci_mode_still_gets_the_dev_jwt_secret():
    with patch.dict(os.environ, {"CI_MODE": "1"}, clear=True):
        _reload_config_without_dotenv()
        assert config.JWT_SECRET_KEY == (
            "alphashri-dev-secret-key-do-not-use-in-production"
        )
    importlib.reload(config)


@pytest.mark.unit
def test_explicit_jwt_secret_is_used_in_production():
    with patch.dict(
        os.environ,
        {"ENVIRONMENT": "production", "JWT_SECRET_KEY": "an-explicit-prod-secret"},
        clear=True,
    ):
        _reload_config_without_dotenv()
        assert config.JWT_SECRET_KEY == "an-explicit-prod-secret"
    importlib.reload(config)
