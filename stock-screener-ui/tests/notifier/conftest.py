"""Notifier test isolation for module-level cross-tick caches.

Other suites enter the real FastAPI lifespan (``with TestClient(app)``), which
starts the background notifier loop. In CI there is no TradingView cookie
jar, so that loop's default snapshot fails with ``TvCookiesUnavailable`` and
arms the 300 s module-global ``_TV_COOKIES_BACKOFF["all_equity"]``. During
India market hours every notifier test then running in the same xdist worker
would skip as ``tv_cookies_unavailable``. Reset the cookie backoff state per
test so unrelated lifespan tests can never poison these unit tests.
"""

import pytest

import api.notifier.service as notifier_service


@pytest.fixture(autouse=True)
def _reset_tv_cookie_backoff(monkeypatch):
    monkeypatch.setattr(notifier_service, "_TV_COOKIES_BACKOFF", {})
    monkeypatch.setattr(notifier_service, "_TV_COOKIES_WARNED_UNIVERSES", set())
