"""
Distributed rate limiter for Upstox API using Redis sliding window.
Enforces Upstox rate limits across all bot processes atomically.

Upstox rate limits (Standard APIs — historical candles, quotes, etc.):
  - Per second:    50 requests
  - Per minute:    500 requests
  - Per 30 min:    2000 requests (upstream); enforced here at 1600 (80%,
    leaving headroom so other clients / clock skew cannot breach the cap)

The 1800s window must be *counted*, not just cleaned: enforcing only
50/s + 500/min permits a sustained 500/min, which breaches the upstream
2000/30min cap in ~4 minutes.  ``ACQUIRE_LUA`` therefore also checks the
global and per-consumer counts over ``now - 1800 .. now``.

Also includes a Redis-backed 429 circuit breaker. When Upstox/Cloudflare
returns HTTP 429 (Error 1015 — "you are being rate limited"), all bot
processes share a cooldown so they stop hammering the blocked endpoint.
This lets the WAF block clear instead of being continuously re-triggered.

Uses a Redis Lua script for atomic check-and-add so that 14 concurrent
bot processes cannot all pass the check before any entry is recorded.

The ZSET member is ``{timestamp}:{pid-rand}:{unique_id}`` to avoid
collisions when two requests share the same ``time.time()`` value (float
precision) across processes or threads. The score is the timestamp for
efficient range cleanup.

Per-consumer budgets (reserved interactive slice)
------------------------------------------------
All processes used to draw from the single 500/min global window, so
background scanners could starve interactive reads (Patterns /results +
/watch).  Acquires are now also counted against a per-consumer window on
``upstox:rl:hits:{consumer}`` with per-consumer minute *and* 30-min caps.
An acquire succeeds only when BOTH the global window and the caller's
consumer window have room on every enforced window.

Budget arithmetic (defaults)::

    Per minute:  api (120) + options (30) + bot (300) + orderflow (50) = 500
                 = global 500/min
    Per 30 min:  api (900) + options (100) + bot (400) + orderflow (200) = 1600
                 = global enforced 1600/30min (80% of upstream 2000/30min)

Because the per-consumer caps sum to exactly the global cap on both
windows, the ``api`` slice can never be consumed by other consumers: even
with ``bot`` at its 300 and ``orderflow`` at its 50, the global minute
window holds at most 350 and ``api`` still has its full 120 left; on the
30-min window ``bot`` + ``options`` + ``orderflow`` max out at 700, still
leaving ``api`` its full 900.  Unknown consumers fall back to the global
cap on each window, so every deployment must run each process under an
explicit consumer for the slice math to hold.

Consumer resolution (``resolve_consumer``): explicit argument wins, else
the process-role autodetect (``runner_cli.py`` -> ``bot``,
``orderflow_recorder.py`` -> ``orderflow``), else ``UPSTOX_RL_CONSUMER``,
else ``"default"``.  Role autodetect intentionally beats the env var
because bots are spawned as subprocesses of the API process and would
otherwise inherit the API's ``UPSTOX_RL_CONSUMER=api``.  Minute caps come
from ``UPSTOX_RL_CAP_<CONSUMER>`` (e.g. ``UPSTOX_RL_CAP_API=150``) and
30-min caps from ``UPSTOX_RL_CAP30_<CONSUMER>``; the global 30-min cap
comes from ``UPSTOX_RL_GLOBAL_30MIN_CAP``.  An unset/unknown consumer
defaults to the global cap on each window.  30-min caps can never exceed
the upstream limit: the global cap is clamped to 2000 (so a stray env
value like 20000 cannot recreate the breach this window exists to
prevent) and each consumer cap is clamped to the resolved global cap.
Clamping and invalid-env fallbacks log a warning.
"""

import itertools
import logging
import os
import random
import sys
import threading
import time

logger = logging.getLogger(__name__)

# --- 429 circuit breaker settings ---
CIRCUIT_FAIL_THRESHOLD = 5          # consecutive 429s before opening the circuit
CIRCUIT_COOLDOWN_SECONDS = 60       # how long the circuit stays open

# --- Global Upstox sliding-window limits (unchanged) ---
GLOBAL_KEY = "upstox:rl:hits"
GLOBAL_PER_SECOND = 50  # policy mirror: ACQUIRE_LUA hardcodes 50 in its 1s window check
GLOBAL_PER_MINUTE = 500
# Enforced global 30-min cap: 80% of the upstream 2000/30min limit, so a
# burst of other traffic (or clock skew between bot processes) cannot push
# us over the real cap.  Overridable via UPSTOX_RL_GLOBAL_30MIN_CAP, but
# never above UPSTOX_PER_30MIN_LIMIT (see resolve_global_30min_cap).
GLOBAL_PER_30MIN = 1600
UPSTOX_PER_30MIN_LIMIT = 2000  # upstream documented limit; hard ceiling for env overrides
GLOBAL_30MIN_CAP_ENV_VAR = "UPSTOX_RL_GLOBAL_30MIN_CAP"

# --- Per-consumer budget settings ---
CONSUMER_ENV_VAR = "UPSTOX_RL_CONSUMER"
CONSUMER_CAP_ENV_PREFIX = "UPSTOX_RL_CAP_"
DEFAULT_CONSUMER = "default"

# Default per-consumer minute caps. These sum to exactly GLOBAL_PER_MINUTE
# (120 + 30 + 300 + 50 = 500) so the api slice is reserved: background consumers
# can never eat into it, no matter how saturated they are. The 30/min
# "options" slice is the on-demand stock/index report (SENSEX/RELIANCE); it is
# deliberately separate so a selector fan-out can never starve NIFTY's api
# slice (the 52W batch runs on "api").
DEFAULT_CONSUMER_CAPS = {
    "api": 120,
    "options": 30,
    "bot": 300,
    "orderflow": 50,
}

# Per-consumer 30-min budget settings.  Defaults sum to exactly the
# enforced global 30-min cap (900 + 100 + 400 + 200 = 1600) so the api
# slice is reserved on the 30-min window too, not just per-minute.
CONSUMER_30MIN_CAP_ENV_PREFIX = "UPSTOX_RL_CAP30_"
DEFAULT_CONSUMER_30MIN_CAPS = {
    "api": 900,
    "options": 100,
    "bot": 400,
    "orderflow": 200,
}

# Abnormal-radar depth bursts get their own small slice outside the four
# slices above (which sum to the global caps): a burst of depth polls must not
# starve NIFTY's `api` reads or on-demand `options` reports.
ABNORMAL_CONSUMER_MINUTE_CAP = 5
ABNORMAL_CONSUMER_30MIN_CAP = 100  # override with UPSTOX_RL_CAP30_ABNORMAL

# Entry-point markers for process-role autodetect (basename of sys.argv[0]).
_ROLE_MARKERS = (
    ("runner_cli", "bot"),
    ("orderflow_recorder", "orderflow"),
)


def _normalize_consumer(name) -> str:
    """Lowercase and strip unsafe chars so the name is safe in a Redis key."""
    cleaned = "".join(
        ch for ch in str(name or "").strip().lower()
        if ch.isalnum() or ch in ("_", "-")
    )
    return cleaned or DEFAULT_CONSUMER


def _consumer_key(consumer: str) -> str:
    return f"{GLOBAL_KEY}:{_normalize_consumer(consumer)}"


def _detect_process_role():
    """Return the consumer for known entry points, else None.

    Only inspects the script name (basename of ``sys.argv[0]``), never the
    full argv, so test files with similar names in argv don't false-match.
    """
    try:
        script = os.path.basename(sys.argv[0] or "")
    except Exception:
        return None
    for marker, role in _ROLE_MARKERS:
        if marker in script:
            return role
    return None


def resolve_consumer(explicit=None) -> str:
    """Resolve which rate-limit consumer this process is.

    Precedence: explicit argument > process-role autodetect >
    ``UPSTOX_RL_CONSUMER`` env > ``"default"``.
    """
    if explicit is not None and str(explicit).strip():
        return _normalize_consumer(explicit)
    role = _detect_process_role()
    if role is not None:
        return role
    env = os.getenv(CONSUMER_ENV_VAR, "")
    if env.strip():
        return _normalize_consumer(env)
    return DEFAULT_CONSUMER


def resolve_consumer_cap(consumer) -> int:
    """Per-minute cap for a consumer: env override, else default, else global."""
    name = _normalize_consumer(consumer)
    raw = os.getenv(f"{CONSUMER_CAP_ENV_PREFIX}{name.upper()}", "")
    try:
        value = int(raw)
        if value > 0:
            return value
    except (TypeError, ValueError):
        pass
    if name == "abnormal":
        return ABNORMAL_CONSUMER_MINUTE_CAP
    return DEFAULT_CONSUMER_CAPS.get(name, GLOBAL_PER_MINUTE)


def resolve_global_30min_cap() -> int:
    """Enforced global 30-min cap: env override, else 1600 (80% of 2000).

    The env override is clamped to the upstream 2000/30min limit so a
    misconfigured value (e.g. ``UPSTOX_RL_GLOBAL_30MIN_CAP=20000``) cannot
    silently recreate the sustained-rate breach.  A present-but-invalid
    value (non-numeric or <= 0) falls back to the default.  Both clamping
    and invalid fallbacks log a warning; an unset/blank env is the normal
    default path and stays quiet.
    """
    raw = os.getenv(GLOBAL_30MIN_CAP_ENV_VAR, "")
    if not str(raw).strip():
        return GLOBAL_PER_30MIN
    try:
        value = int(raw)
    except (TypeError, ValueError):
        logger.warning(
            "Invalid %s=%r; falling back to default global 30-min cap %s",
            GLOBAL_30MIN_CAP_ENV_VAR, raw, GLOBAL_PER_30MIN)
        return GLOBAL_PER_30MIN
    if value <= 0:
        logger.warning(
            "Invalid %s=%r (must be > 0); falling back to default global "
            "30-min cap %s", GLOBAL_30MIN_CAP_ENV_VAR, raw, GLOBAL_PER_30MIN)
        return GLOBAL_PER_30MIN
    if value > UPSTOX_PER_30MIN_LIMIT:
        logger.warning(
            "%s=%s exceeds upstream %s/30min limit; clamping to %s",
            GLOBAL_30MIN_CAP_ENV_VAR, value, UPSTOX_PER_30MIN_LIMIT,
            UPSTOX_PER_30MIN_LIMIT)
        return UPSTOX_PER_30MIN_LIMIT
    return value


def resolve_consumer_30min_cap(consumer) -> int:
    """Per-30-min cap for a consumer: env override, else default, else global.

    The result is clamped to the resolved global 30-min cap: a consumer
    slice larger than the total it draws from is meaningless (the global
    Lua check would deny first anyway), so clamping keeps the slice math
    honest when the global cap is lowered via env.  A present-but-invalid
    env value falls back to the consumer default (or the global cap for
    unknown consumers) with a warning; clamping also warns.
    """
    name = _normalize_consumer(consumer)
    global_cap = resolve_global_30min_cap()
    raw = os.getenv(f"{CONSUMER_30MIN_CAP_ENV_PREFIX}{name.upper()}", "")
    candidate = None
    if str(raw).strip():
        try:
            value = int(raw)
        except (TypeError, ValueError):
            logger.warning(
                "Invalid %s%s=%r; falling back to default 30-min cap for "
                "consumer %r", CONSUMER_30MIN_CAP_ENV_PREFIX, name.upper(),
                raw, name)
        else:
            if value > 0:
                candidate = value
            else:
                logger.warning(
                    "Invalid %s%s=%r (must be > 0); falling back to "
                    "default 30-min cap for consumer %r",
                    CONSUMER_30MIN_CAP_ENV_PREFIX, name.upper(), raw, name)
    if candidate is None:
        if name == "abnormal":
            candidate = ABNORMAL_CONSUMER_30MIN_CAP
        else:
            candidate = DEFAULT_CONSUMER_30MIN_CAPS.get(name, global_cap)
    if candidate > global_cap:
        logger.warning(
            "30-min cap for consumer %r (%s) exceeds global cap (%s); "
            "clamping to global cap", name, candidate, global_cap)
        return global_cap
    return candidate


ACQUIRE_LUA = """
local global_key = KEYS[1]
local consumer_key = KEYS[2]
local now = tonumber(ARGV[1])
local member = ARGV[2]
local consumer_cap = tonumber(ARGV[3])
local global_30min_cap = tonumber(ARGV[4])
local consumer_30min_cap = tonumber(ARGV[5])

-- Seconds until the oldest entry in key's 1800s window ages out (the
-- earliest moment a 30-min denial can clear); fall back to 5s if the
-- window is somehow empty.  ZRANGE ... WITHSCORES returns {member, score}.
local function wait_until_oldest_expires(key)
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    if oldest and #oldest >= 2 then
        local wait = math.ceil(tonumber(oldest[2]) + 1800 - now)
        if wait > 0 then
            return wait
        end
    end
    return 5
end

redis.call('ZREMRANGEBYSCORE', global_key, 0, now - 1800)
redis.call('ZREMRANGEBYSCORE', consumer_key, 0, now - 1800)

local minute   = redis.call('ZCOUNT', global_key, now - 60, now)
local second   = redis.call('ZCOUNT', global_key, now - 1, now)
local consumer_minute = redis.call('ZCOUNT', consumer_key, now - 60, now)
local thirty_min = redis.call('ZCOUNT', global_key, now - 1800, now)
local consumer_thirty_min = redis.call('ZCOUNT', consumer_key, now - 1800, now)

if minute + 1 > 500 then
    return {0, 5}
end

if second + 1 > 50 then
    return {0, 1}
end

if consumer_minute + 1 > consumer_cap then
    return {0, 5}
end

if thirty_min + 1 > global_30min_cap then
    return {0, wait_until_oldest_expires(global_key)}
end

if consumer_thirty_min + 1 > consumer_30min_cap then
    return {0, wait_until_oldest_expires(consumer_key)}
end

redis.call('ZADD', global_key, now, member)
redis.call('ZADD', consumer_key, now, member)
redis.call('EXPIRE', global_key, 1800)
redis.call('EXPIRE', consumer_key, 1800)
return {1, 0}
"""

# --- Fail-open alarm (throttled) ---
# acquire() deliberately fails OPEN when Redis/the script is unavailable:
# a dead limiter must not wedge every bot.  But fail-open with no signal
# means ALL local limits are silently disabled while Upstox's upstream
# 2000/30min cap still applies, so outages must be loud.  _warn_fail_open
# logs at most once per _FAIL_OPEN_WARN_INTERVAL_SECONDS per process
# (module-level timestamp, lock-guarded); a successful script execution
# resets the throttle so the NEXT outage warns immediately.  Messages
# carry only the consumer name and a reason category
# (redis_unavailable / script_error) — never exception text, tokens,
# headers or credentialed URLs.
_FAIL_OPEN_WARN_INTERVAL_SECONDS = 60.0
_fail_open_warn_lock = threading.Lock()
_fail_open_last_warned_at = 0.0


def _warn_fail_open(consumer: str, reason: str) -> None:
    """Log a throttled fail-open warning for ``acquire()`` (see above)."""
    global _fail_open_last_warned_at
    now = time.time()
    with _fail_open_warn_lock:
        if now - _fail_open_last_warned_at < _FAIL_OPEN_WARN_INTERVAL_SECONDS:
            return
        _fail_open_last_warned_at = now
    logger.warning(
        "Upstox rate limiter fail-open (local limits DISABLED; upstream "
        "caps still apply): consumer=%s reason=%s", consumer, reason)


def _reset_fail_open_throttle() -> None:
    """Reset the fail-open throttle after a successful script execution."""
    global _fail_open_last_warned_at
    with _fail_open_warn_lock:
        _fail_open_last_warned_at = 0.0


class UpstoxRateLimiter:
    """Redis-backed sliding window rate limiter shared across processes.

    Uses a Lua script so that the check-and-add is atomic — no race
    condition when 14+ bot processes contend simultaneously.

    Each instance keeps a monotonically increasing counter plus a random
    per-instance prefix so that ZSET members are unique even when two
    processes/threads call ``time.time()`` in the same float tick with the
    same counter value — otherwise their ``ZADD``s would collapse onto one
    member and the shared window would undercount.  ``cancel_last()``
    stores the exact member string that was sent to Redis, avoiding
    precision mismatch with ``str(float)`` vs Lua ``tonumber``.

    The ``consumer`` (default from ``resolve_consumer()``) selects the
    per-consumer budget slice this instance draws from.
    """

    def __init__(self, redis_client=None, consumer=None):
        self._redis = redis_client
        self.consumer = resolve_consumer(consumer)
        self._consumer_key = _consumer_key(self.consumer)
        self._last_added = None  # exact member string sent to Redis
        self._last_consumer_key = None  # consumer key the member was added to
        self._member_prefix = f"{os.getpid():x}-{random.getrandbits(32):08x}"
        self._counter = itertools.count()
        self._script = None  # cached Script object

    def _get_redis(self):
        if self._redis is None:
            try:
                from cache.redis_client import get_redis_client
                self._redis = get_redis_client()
            except Exception:
                pass
        if self._redis is not None:
            try:
                self._redis.ping()
                return self._redis
            except Exception:
                self._redis = None
        return None

    def acquire(self, cost: int = 1, timeout: float = 10.0) -> bool:
        """Try to acquire capacity within the timeout.

        Succeeds only when both the global window and this instance's
        per-consumer window have room on the per-second, per-minute and
        30-min checks; the hit is recorded on both keys.

        Returns True if capacity acquired, False if timed out (caller should retry).

        Fail-open: when Redis is unavailable or the Lua script cannot be
        registered/executed, returns True (limits disabled) and emits a
        throttled ``logger.warning`` via ``_warn_fail_open`` instead of
        failing silently.  A successful script execution resets that
        throttle.
        """
        client = self._get_redis()
        if client is None:
            _warn_fail_open(self.consumer, "redis_unavailable")
            return True

        try:
            if self._script is None:
                self._script = client.register_script(ACQUIRE_LUA)
        except Exception:
            _warn_fail_open(self.consumer, "script_error")
            return True

        cap = resolve_consumer_cap(self.consumer)
        global_30min_cap = resolve_global_30min_cap()
        consumer_30min_cap = resolve_consumer_30min_cap(self.consumer)
        deadline = time.time() + timeout
        while time.time() < deadline:
            now = time.time()
            member = f"{now}:{self._member_prefix}:{next(self._counter)}"
            try:
                allowed, wait = self._script(
                    keys=[GLOBAL_KEY, self._consumer_key],
                    args=[now, member, cap, global_30min_cap, consumer_30min_cap],
                )
            except Exception:
                _warn_fail_open(self.consumer, "script_error")
                return True

            # Script executed successfully (Redis healthy): re-arm the
            # fail-open alarm so the next outage warns immediately.
            _reset_fail_open_throttle()
            if allowed:
                self._last_added = member
                self._last_consumer_key = self._consumer_key
                return True
            time.sleep(min(wait, 5.0))
        return False

    def cancel_last(self):
        """Remove the last acquired entry (call when the request got a 429)."""
        if self._last_added is None:
            return
        client = self._get_redis()
        if client is not None:
            try:
                client.zrem(GLOBAL_KEY, self._last_added)
                if self._last_consumer_key:
                    client.zrem(self._last_consumer_key, self._last_added)
            except Exception:
                pass
        self._last_added = None
        self._last_consumer_key = None

    # ------------------------------------------------------------------
    # 429 circuit breaker (shared across processes via Redis)
    # ------------------------------------------------------------------
    def circuit_seconds_to_wait(self) -> int:
        """Seconds to wait before making another request, 0 if the circuit is closed.

        When Cloudflare/Upstox opens a 429 block, this returns the remaining
        cooldown so callers can sleep instead of hammering the endpoint.
        """
        client = self._get_redis()
        if client is None:
            return 0
        try:
            raw = client.get('upstox:circuit:until')
            if raw:
                wait = float(raw) - time.time()
                return int(max(0, wait))
        except Exception:
            pass
        return 0

    def record_failure(self):
        """Record a 429 failure. Opens the shared circuit after N consecutive hits."""
        client = self._get_redis()
        if client is None:
            return
        try:
            fails = client.incr('upstox:circuit:fails')
            client.expire('upstox:circuit:fails', 120)
            if fails >= CIRCUIT_FAIL_THRESHOLD:
                until = time.time() + CIRCUIT_COOLDOWN_SECONDS
                client.set('upstox:circuit:until', until)
                client.expire('upstox:circuit:until', CIRCUIT_COOLDOWN_SECONDS + 60)
                client.delete('upstox:circuit:fails')
        except Exception:
            pass

    def record_success(self):
        """Reset the failure counter on a successful request."""
        client = self._get_redis()
        if client is None:
            return
        try:
            client.delete('upstox:circuit:fails')
        except Exception:
            pass

    def _remaining_budgets(self, consumer=None):
        """(minute_usable_remaining, thirty_min_remaining) for a consumer.

        Each underlying value is the min of the global remaining budget
        and the requested consumer's remaining slice (defaults to this
        instance's consumer), so callers see what *they* can still spend
        — not just the global total, which other consumers may have
        already claimed.  The minute value is additionally capped by the
        30-min remaining value, since ``ACQUIRE_LUA`` would deny on the
        30-min window even when the minute window has room.

        Returns (0, 0) when Redis is unavailable/broken so callers shrink
        their scan budget (fail-safe) instead of assuming a full budget
        while throttling is actually disabled.  (``acquire()`` itself stays
        fail-open in that case; only these budget probes are fail-safe.)
        """
        client = self._get_redis()
        if client is None:
            return (0, 0)
        name = _normalize_consumer(consumer) if consumer is not None else self.consumer
        key = _consumer_key(name)
        cap = resolve_consumer_cap(name)
        global_30min_cap = resolve_global_30min_cap()
        consumer_30min_cap = resolve_consumer_30min_cap(name)
        try:
            now = time.time()
            client.zremrangebyscore(GLOBAL_KEY, 0, now - 1800)
            client.zremrangebyscore(key, 0, now - 1800)
            global_count = client.zcount(GLOBAL_KEY, now - 60, now)
            consumer_count = client.zcount(key, now - 60, now)
            global_30min_count = client.zcount(GLOBAL_KEY, now - 1800, now)
            consumer_30min_count = client.zcount(key, now - 1800, now)
            minute_remaining = min(GLOBAL_PER_MINUTE - global_count,
                                   cap - consumer_count)
            thirty_min_remaining = min(global_30min_cap - global_30min_count,
                                        consumer_30min_cap - consumer_30min_count)
            return (int(max(0, min(minute_remaining, thirty_min_remaining))),
                    int(max(0, thirty_min_remaining)))
        except Exception:
            return (0, 0)

    def remaining_minute_budget(self, consumer=None) -> int:
        """How many requests remain usable under the current windows.

        The min of the per-minute remaining budget and the 30-min
        remaining budget, so a caller sizing a scan never assumes minute
        headroom that the 30-min cap would deny in ``ACQUIRE_LUA``.

        Returns 0 when Redis is unavailable (fail-safe, see
        ``_remaining_budgets``).
        """
        return self._remaining_budgets(consumer)[0]

    def remaining_30min_budget(self, consumer=None) -> int:
        """How many requests remain in the current 1800s window.

        The min of the global 30-min remaining budget and the requested
        consumer's remaining 30-min slice.

        Returns 0 when Redis is unavailable (fail-safe, see
        ``_remaining_budgets``).
        """
        return self._remaining_budgets(consumer)[1]
