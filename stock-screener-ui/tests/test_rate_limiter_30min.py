"""30-min-cap tests for the Upstox rate limiter (rate_limiter.py).

Regression context: ``ACQUIRE_LUA`` used to clean the 1800s window but
never count it, so a sustained 500/min was allowed and breached Upstox's
real 2000/30min cap in ~4 minutes.

No real Redis Lua eval is used (fakeredis has no Lua engine without
``lupa``, which is not a dependency): like ``test_rate_budget.py``, the
fake client's ``register_script`` returns a callable implementing the
same check-and-add semantics as ``ACQUIRE_LUA`` — including the new
global/consumer ``now - 1800`` counts — and structural assertions pin the
Lua text itself (ZCOUNTs, ARGV plumbing, oldest-expiry wait) to that
mirrored behaviour.  Budget math is tested directly against seeded ZSETs.
"""
import math
import sys
import time as _time_module
from pathlib import Path

# upstox_trader lives in the workspace root (parent of stock-screener-ui).
_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import pytest

from upstox_trader.rate_limiter import (
    ACQUIRE_LUA,
    DEFAULT_CONSUMER_30MIN_CAPS,
    DEFAULT_CONSUMER_CAPS,
    GLOBAL_KEY,
    GLOBAL_PER_30MIN,
    GLOBAL_PER_MINUTE,
    UPSTOX_PER_30MIN_LIMIT,
    UpstoxRateLimiter,
    resolve_consumer_30min_cap,
    resolve_consumer_cap,
    resolve_global_30min_cap,
)

pytestmark = pytest.mark.unit

_CONSUMERS = ("api", "options", "bot", "orderflow")

_CAP_ENV_VARS = (
    "UPSTOX_RL_GLOBAL_30MIN_CAP",
    "UPSTOX_RL_CAP_API", "UPSTOX_RL_CAP_OPTIONS", "UPSTOX_RL_CAP_BOT",
    "UPSTOX_RL_CAP_ORDERFLOW", "UPSTOX_RL_CAP_NEWS",
    "UPSTOX_RL_CAP30_API", "UPSTOX_RL_CAP30_OPTIONS", "UPSTOX_RL_CAP30_BOT",
    "UPSTOX_RL_CAP30_ORDERFLOW", "UPSTOX_RL_CAP30_NEWS",
)


class FakeScript:
    """Executes the ACQUIRE_LUA check-and-add semantics against FakeRedis.

    Mirrors the Lua: 50/s + 500/min global, per-consumer minute cap, and
    the new global/consumer counts over ``now - 1800 .. now`` with waits
    until the oldest entry in the denied window expires.  Calls are
    recorded for plumbing assertions (asserted in the test body, never
    inside the script, because ``acquire()`` fails open on exceptions).
    """

    def __init__(self, redis):
        self.redis = redis
        self.calls = []  # (keys, args) per invocation

    def __call__(self, keys=None, args=None, client=None):
        self.calls.append((list(keys), list(args)))
        global_key, consumer_key = keys[0], keys[1]
        now = float(args[0])
        member = args[1]
        consumer_cap = int(args[2])
        # New plumbing; default huge if an old caller passes only 3 args so
        # the recorded-call assertions (not this script) catch regressions.
        global_30min_cap = int(args[3]) if len(args) > 3 else 10 ** 9
        consumer_30min_cap = int(args[4]) if len(args) > 4 else 10 ** 9
        store = self.redis.zsets
        for key in (global_key, consumer_key):
            store.setdefault(key, {})
            store[key] = {m: s for m, s in store[key].items() if s > now - 1800}

        def _count(key, lo):
            return sum(1 for s in store[key].values() if lo <= s <= now)

        def _wait_until_oldest_expires(key):
            scores = [s for s in store[key].values() if now - 1800 < s <= now]
            if scores:
                wait = math.ceil(min(scores) + 1800 - now)
                if wait > 0:
                    return wait
            return 5

        if _count(global_key, now - 60) + 1 > GLOBAL_PER_MINUTE:
            return (0, 5)
        if _count(global_key, now - 1) + 1 > 50:
            return (0, 1)
        if _count(consumer_key, now - 60) + 1 > consumer_cap:
            return (0, 5)
        if _count(global_key, now - 1800) + 1 > global_30min_cap:
            return (0, _wait_until_oldest_expires(global_key))
        if _count(consumer_key, now - 1800) + 1 > consumer_30min_cap:
            return (0, _wait_until_oldest_expires(consumer_key))
        store[global_key][member] = now
        store[consumer_key][member] = now
        return (1, 0)


class FakeRedis:
    """Minimal in-memory stand-in for the redis client methods used."""

    def __init__(self):
        self.zsets = {}
        self.script = FakeScript(self)

    def ping(self):
        return True

    def register_script(self, lua):
        return self.script

    def zadd(self, key, score, member):
        self.zsets.setdefault(key, {})[member] = float(score)
        return 1

    def zcount(self, key, start, end):
        return sum(1 for s in self.zsets.get(key, {}).values()
                   if float(start) <= s <= float(end))

    def zremrangebyscore(self, key, start, end):
        members = self.zsets.get(key, {})
        doomed = [m for m, s in members.items()
                  if float(start) <= s <= float(end)]
        for m in doomed:
            del members[m]
        return len(doomed)

    def zrem(self, key, member):
        return 1 if self.zsets.get(key, {}).pop(member, None) is not None else 0

    def expire(self, key, seconds):
        return True

    def get(self, key):
        return None


@pytest.fixture(autouse=True)
def clean_cap_env(monkeypatch):
    """No ambient UPSTOX_RL_* caps may leak into the default assertions."""
    for var in _CAP_ENV_VARS:
        monkeypatch.delenv(var, raising=False)


@pytest.fixture
def fake_redis():
    return FakeRedis()


@pytest.fixture
def frozen_clock(monkeypatch):
    """Freeze wall-clock; sleeps advance it instantly (no real waiting)."""
    state = {"now": 1_700_000_000.0}
    monkeypatch.setattr(_time_module, "time", lambda: state["now"])
    monkeypatch.setattr(_time_module, "sleep",
                        lambda s: state.__setitem__("now", state["now"] + s))
    return state


@pytest.fixture
def neutral_argv(monkeypatch):
    """Keep process-role autodetect out of the picture unless tested."""
    monkeypatch.setattr(sys, "argv", ["/usr/bin/pytest"])
    monkeypatch.delenv("UPSTOX_RL_CONSUMER", raising=False)


def _seed(fake_redis, n, ts, consumer="api", tag="s"):
    """Seed n hits at ts on the global key (and consumer key if given)."""
    for i in range(n):
        fake_redis.zadd(GLOBAL_KEY, ts, f"seed-{tag}-g{i}")
        if consumer is not None:
            fake_redis.zadd(f"{GLOBAL_KEY}:{consumer}", ts, f"seed-{tag}-c{i}")


# ----------------------------------------------------------------------
# Cap resolution
# ----------------------------------------------------------------------

def test_default_30min_caps_sum_to_global_cap():
    assert DEFAULT_CONSUMER_30MIN_CAPS == {
        "api": 900, "options": 100, "bot": 400, "orderflow": 200,
    }
    total = sum(resolve_consumer_30min_cap(c) for c in _CONSUMERS)
    assert total == 1600
    assert total == GLOBAL_PER_30MIN
    assert resolve_global_30min_cap() == 1600
    # 80% of the upstream 2000/30min limit.
    assert GLOBAL_PER_30MIN * 5 == UPSTOX_PER_30MIN_LIMIT * 4


def test_minute_caps_unchanged():
    assert DEFAULT_CONSUMER_CAPS == {
        "api": 120, "options": 30, "bot": 300, "orderflow": 50,
    }
    assert sum(resolve_consumer_cap(c) for c in _CONSUMERS) == GLOBAL_PER_MINUTE


def test_consumer_30min_cap_defaults_and_unknown_fallback():
    for consumer, cap in DEFAULT_CONSUMER_30MIN_CAPS.items():
        assert resolve_consumer_30min_cap(consumer) == cap
    assert resolve_consumer_30min_cap("API") == 900  # normalized
    assert resolve_consumer_30min_cap("unknown-consumer") == GLOBAL_PER_30MIN
    assert resolve_consumer_30min_cap(None) == GLOBAL_PER_30MIN


def test_consumer_30min_cap_env_override(monkeypatch):
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "123")
    assert resolve_consumer_30min_cap("bot") == 123
    monkeypatch.setenv("UPSTOX_RL_CAP30_NEWS", "25")
    assert resolve_consumer_30min_cap("news") == 25
    # Minute-cap env must not leak into the 30-min resolution.
    monkeypatch.setenv("UPSTOX_RL_CAP_BOT", "999")
    assert resolve_consumer_30min_cap("bot") == 123
    assert resolve_consumer_cap("bot") == 999


def test_consumer_30min_cap_invalid_env_falls_back(monkeypatch):
    for bad in ("", "0", "-5", "bogus"):
        monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", bad)
        assert resolve_consumer_30min_cap("bot") == 400  # known default
        monkeypatch.setenv("UPSTOX_RL_CAP30_NEWS", bad)
        assert resolve_consumer_30min_cap("news") == GLOBAL_PER_30MIN


def test_global_30min_cap_env_override(monkeypatch):
    monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", "777")
    assert resolve_global_30min_cap() == 777
    # Unknown consumers follow the (overridden) global cap; known consumer
    # defaults are clamped down to it (api default 900 > 777 -> 777), so
    # no slice can exceed the total it draws from.
    assert resolve_consumer_30min_cap("unknown-consumer") == 777
    assert resolve_consumer_30min_cap("api") == 777
    for bad in ("", "0", "-1", "bogus"):
        monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", bad)
        assert resolve_global_30min_cap() == GLOBAL_PER_30MIN


def test_global_30min_cap_clamped_to_upstream_limit(monkeypatch, caplog):
    # An env value above the upstream 2000/30min limit must never recreate
    # the sustained-rate breach the 30-min window exists to prevent.
    monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", "20000")
    with caplog.at_level("WARNING", logger="upstox_trader.rate_limiter"):
        assert resolve_global_30min_cap() == UPSTOX_PER_30MIN_LIMIT == 2000
    assert "clamping" in caplog.text
    assert "UPSTOX_RL_GLOBAL_30MIN_CAP" in caplog.text


def test_global_30min_cap_invalid_env_warns_and_falls_back(monkeypatch, caplog):
    for bad in ("0", "-1", "bogus"):
        monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", bad)
        caplog.clear()
        with caplog.at_level("WARNING", logger="upstox_trader.rate_limiter"):
            assert resolve_global_30min_cap() == GLOBAL_PER_30MIN
        assert "Invalid UPSTOX_RL_GLOBAL_30MIN_CAP" in caplog.text


def test_consumer_30min_cap_clamped_to_global_cap(monkeypatch, caplog):
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "5000")
    with caplog.at_level("WARNING", logger="upstox_trader.rate_limiter"):
        assert resolve_consumer_30min_cap("bot") == GLOBAL_PER_30MIN  # 1600
    assert "clamping to global cap" in caplog.text

    monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", "777")
    monkeypatch.setenv("UPSTOX_RL_CAP30_API", "5000")
    assert resolve_consumer_30min_cap("api") == 777
    # Invalid consumer env falls back (with warning) then clamps as usual.
    monkeypatch.setenv("UPSTOX_RL_CAP30_API", "bogus")
    caplog.clear()
    with caplog.at_level("WARNING", logger="upstox_trader.rate_limiter"):
        assert resolve_consumer_30min_cap("api") == 777  # default 900 clamped
    assert "Invalid UPSTOX_RL_CAP30_API" in caplog.text


# ----------------------------------------------------------------------
# Lua structure (the real-Redis behaviour the fake script mirrors)
# ----------------------------------------------------------------------

def test_lua_counts_1800s_window_on_both_keys():
    assert "ZCOUNT', global_key, now - 1800, now" in ACQUIRE_LUA
    assert "ZCOUNT', consumer_key, now - 1800, now" in ACQUIRE_LUA
    assert "tonumber(ARGV[4])" in ACQUIRE_LUA
    assert "tonumber(ARGV[5])" in ACQUIRE_LUA
    assert "global_30min_cap" in ACQUIRE_LUA
    assert "consumer_30min_cap" in ACQUIRE_LUA
    assert "thirty_min + 1 > global_30min_cap" in ACQUIRE_LUA
    assert "consumer_thirty_min + 1 > consumer_30min_cap" in ACQUIRE_LUA


def test_lua_30min_checks_precede_zadd_and_keep_burst_checks():
    zadd_at = ACQUIRE_LUA.index("ZADD")
    assert ACQUIRE_LUA.index("thirty_min + 1 > global_30min_cap") < zadd_at
    assert ACQUIRE_LUA.index("consumer_thirty_min + 1 > consumer_30min_cap") < zadd_at
    # Existing burst checks unchanged.
    assert "minute + 1 > 500" in ACQUIRE_LUA
    assert "second + 1 > 50" in ACQUIRE_LUA
    assert "consumer_minute + 1 > consumer_cap" in ACQUIRE_LUA
    assert ACQUIRE_LUA.count("ZADD") == 2
    assert ACQUIRE_LUA.count("EXPIRE") == 2


def test_lua_denial_wait_is_until_oldest_entry_expires():
    assert "ZRANGE" in ACQUIRE_LUA and "WITHSCORES" in ACQUIRE_LUA
    assert "wait_until_oldest_expires" in ACQUIRE_LUA
    assert "+ 1800 - now" in ACQUIRE_LUA


# ----------------------------------------------------------------------
# acquire() plumbing + denial logic (via the mirroring fake script)
# ----------------------------------------------------------------------

def test_acquire_passes_minute_and_30min_caps(fake_redis, frozen_clock, neutral_argv):
    api = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    assert api.acquire(timeout=5) is True
    keys, args = fake_redis.script.calls[-1]
    assert keys == [GLOBAL_KEY, f"{GLOBAL_KEY}:api"]
    assert len(args) == 5
    assert args[2] == resolve_consumer_cap("api")          # 120/min
    assert args[3] == resolve_global_30min_cap()           # 1600/30min
    assert args[4] == resolve_consumer_30min_cap("api")    # 900/30min
    assert fake_redis.zcount(GLOBAL_KEY, 0, 2e9) == 1
    assert fake_redis.zcount(f"{GLOBAL_KEY}:api", 0, 2e9) == 1


def test_acquire_unknown_consumer_passes_global_caps(fake_redis, frozen_clock, neutral_argv):
    rl = UpstoxRateLimiter(redis_client=fake_redis, consumer="brand-new")
    assert rl.acquire(timeout=5) is True
    _keys, args = fake_redis.script.calls[-1]
    assert args[2:] == [GLOBAL_PER_MINUTE, GLOBAL_PER_30MIN, GLOBAL_PER_30MIN]


def test_consumer_30min_cap_denies_after_minute_window_clears(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_CAP_BOT", "500")       # minute cap huge
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "3")       # 30-min cap tiny
    bot = UpstoxRateLimiter(redis_client=fake_redis, consumer="bot")
    for _ in range(3):
        assert bot.acquire(timeout=5) is True
    _keys, args = fake_redis.script.calls[-1]
    assert args[2:] == [500, GLOBAL_PER_30MIN, 3]

    frozen_clock["now"] += 61  # minute window empty, 30-min window still full
    assert bot.acquire(timeout=0.5) is False
    assert bot.remaining_30min_budget() == 0
    # remaining_minute_budget must also respect the exhausted 30-min cap.
    assert bot.remaining_minute_budget() == 0


def test_global_30min_cap_denies_across_consumers(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_CAP_BOT", "500")
    monkeypatch.setenv("UPSTOX_RL_CAP_API", "500")
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "100")
    monkeypatch.setenv("UPSTOX_RL_CAP30_API", "100")
    monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", "3")
    bot = UpstoxRateLimiter(redis_client=fake_redis, consumer="bot")
    api = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    assert bot.acquire(timeout=5) is True
    assert bot.acquire(timeout=5) is True
    assert api.acquire(timeout=5) is True  # global 30-min window now full (3/3)

    frozen_clock["now"] += 61  # minute windows clear; 30-min window does not
    assert bot.acquire(timeout=0.5) is False
    assert api.acquire(timeout=0.5) is False
    assert bot.remaining_30min_budget() == 0
    assert api.remaining_30min_budget() == 0
    assert api.remaining_minute_budget() == 0


def test_bot_30min_exhaustion_does_not_starve_api(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_CAP_BOT", "500")
    monkeypatch.setenv("UPSTOX_RL_CAP_API", "500")
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "2")
    monkeypatch.setenv("UPSTOX_RL_CAP30_API", "2")
    bot = UpstoxRateLimiter(redis_client=fake_redis, consumer="bot")
    api = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    for _ in range(2):
        assert bot.acquire(timeout=5) is True
    frozen_clock["now"] += 61
    assert bot.acquire(timeout=0.5) is False   # bot's 30-min slice exhausted
    assert api.acquire(timeout=5) is True      # api's reserved slice intact
    assert api.remaining_30min_budget("bot") == 0
    assert api.remaining_30min_budget("api") == 1


def test_30min_window_entries_expire_after_1800s(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_CAP_BOT", "500")
    monkeypatch.setenv("UPSTOX_RL_CAP30_BOT", "2")
    bot = UpstoxRateLimiter(redis_client=fake_redis, consumer="bot")
    for _ in range(2):
        assert bot.acquire(timeout=5) is True
    assert bot.acquire(timeout=0.5) is False
    assert bot.remaining_30min_budget() == 0

    frozen_clock["now"] += 1801  # both hits age out of the 1800s window
    assert bot.remaining_30min_budget() == 2
    assert bot.acquire(timeout=5) is True


# ----------------------------------------------------------------------
# Budget math against seeded ZSETs
# ----------------------------------------------------------------------

def test_remaining_budgets_with_old_hits_only(fake_redis, frozen_clock, neutral_argv):
    limiter = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    frozen_clock["now"] = actual_now = frozen_clock["now"]
    _seed(fake_redis, 10, actual_now - 120)  # in 30-min window, not minute
    # 30-min: min(1600-10, 900-10); minute: min(500, 120) — minute cap binds.
    assert limiter.remaining_30min_budget() == 890
    assert limiter.remaining_minute_budget() == 120


def test_remaining_minute_budget_respects_consumer_30min_cap(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_CAP30_API", "15")
    limiter = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    _seed(fake_redis, 10, frozen_clock["now"] - 120)
    assert limiter.remaining_30min_budget() == 5
    assert limiter.remaining_minute_budget() == 5  # not the full 120/min slice


def test_remaining_budgets_respect_global_30min_cap(
        fake_redis, frozen_clock, monkeypatch, neutral_argv):
    monkeypatch.setenv("UPSTOX_RL_GLOBAL_30MIN_CAP", "12")
    limiter = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    _seed(fake_redis, 10, frozen_clock["now"] - 120, consumer=None)  # global only
    assert limiter.remaining_30min_budget() == 2
    assert limiter.remaining_minute_budget() == 2


def test_remaining_budgets_recent_hits_count_in_both_windows(
        fake_redis, frozen_clock, neutral_argv):
    limiter = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    _seed(fake_redis, 3, frozen_clock["now"] - 10)
    assert limiter.remaining_minute_budget() == 117   # min(497, 120-3)
    assert limiter.remaining_30min_budget() == 897    # min(1597, 900-3)


def test_remaining_budgets_ignore_entries_older_than_1800s(
        fake_redis, frozen_clock, neutral_argv):
    limiter = UpstoxRateLimiter(redis_client=fake_redis, consumer="api")
    _seed(fake_redis, 10, frozen_clock["now"] - 1900)
    # Cleanup (zremrangebyscore in _remaining_budgets) drops them.
    assert limiter.remaining_30min_budget() == 900
    assert limiter.remaining_minute_budget() == 120


def test_remaining_budgets_for_explicit_consumer(fake_redis, frozen_clock, neutral_argv):
    bot = UpstoxRateLimiter(redis_client=fake_redis, consumer="bot")
    _seed(fake_redis, 4, frozen_clock["now"] - 30, consumer="bot")
    assert bot.remaining_30min_budget("api") == 900        # api slice untouched
    assert bot.remaining_30min_budget("bot") == 396        # 400-4
    assert bot.remaining_30min_budget() == 396             # defaults to bot
    assert bot.remaining_minute_budget("bot") == 296       # min(496, 300-4)


# ----------------------------------------------------------------------
# Fail-open preservation (Redis unavailable / script broken)
# ----------------------------------------------------------------------

class BrokenPingRedis(FakeRedis):
    def ping(self):
        raise ConnectionError("redis down")


class ExplodingScriptRedis(FakeRedis):
    def register_script(self, lua):
        def _boom(keys=None, args=None, client=None):
            raise RuntimeError("script cache exploded")
        return _boom


def test_acquire_fails_open_when_redis_unavailable(neutral_argv):
    limiter = UpstoxRateLimiter(redis_client=BrokenPingRedis(), consumer="api")
    assert limiter.acquire(timeout=5) is True
    assert limiter.remaining_minute_budget() == 0
    assert limiter.remaining_30min_budget() == 0
    assert limiter.circuit_seconds_to_wait() == 0


def test_acquire_fails_open_when_script_raises(frozen_clock, neutral_argv):
    limiter = UpstoxRateLimiter(redis_client=ExplodingScriptRedis(), consumer="api")
    assert limiter.acquire(timeout=5) is True
