"""The dashboard payload cache is bounded by entry count, not only by TTL.

``min_market_cap_cr``/``limit`` are client-supplied, so the cache key space is
unbounded; before the LRU cap every distinct combination kept its full payload
in the process forever (TTL entries were only dropped when their own key was
read again).
"""
from __future__ import annotations

import pandas as pd
import pytest

pytestmark = pytest.mark.unit


def _frame() -> pd.DataFrame:
    return pd.DataFrame([
        {
            "name": f"NSE:SYM{i}", "description": f"Sym {i}", "close": 100.0 + i,
            "change": 1.0, "market_cap_basic": 1e9 + i, "volume": 1000.0,
            "relative_volume_10d_calc": 1.0,
        }
        for i in range(20)
    ])


def test_dashboard_cache_stays_bounded_and_keeps_recent_keys(client, monkeypatch):
    from api.screener_api import dashboard

    dashboard.clear_cache()
    monkeypatch.setattr(dashboard, "scan_frame_cached", lambda *a, **k: _frame())
    monkeypatch.setattr(dashboard, "_fetch_sparks", lambda symbols: {}, raising=False)
    try:
        total = dashboard._DASHBOARD_CACHE_MAX + 20
        for i in range(total):
            resp = client.get(
                "/api/screener/dashboard",
                params={
                    "universe": "nifty500",
                    "limit": 8,
                    "min_market_cap_cr": 500.0 + i,
                },
            )
            assert resp.status_code == 200, resp.text[:200]

        assert len(dashboard._cache) <= dashboard._DASHBOARD_CACHE_MAX
        # The most recent key is still cached; only the oldest were evicted.
        newest = dashboard._cache_key("nifty500", 8, 500.0 + total - 1)
        oldest = dashboard._cache_key("nifty500", 8, 500.0)
        assert dashboard._cache.get(newest) is not None
        assert dashboard._cache.get(oldest) is None
    finally:
        dashboard.clear_cache()
