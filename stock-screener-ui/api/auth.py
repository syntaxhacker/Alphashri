"""
Authentication module for Alphashri

Provides:
- Password hashing with bcrypt
- JWT token generation and validation
- Login/register/logout endpoints
- User dependency injection for protected routes
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional
import logging
import math
import os
import secrets
import threading
import time
import weakref

from fastapi import APIRouter, Body, Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr
from sqlalchemy import func, or_, update
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker
import config

from db.database import get_db

logger = logging.getLogger(__name__)

# Configuration
# Use centralized config for security settings
JWT_SECRET_KEY = config.JWT_SECRET_KEY
JWT_ALGORITHM = config.JWT_ALGORITHM
ACCESS_TOKEN_EXPIRE_HOURS = config.ACCESS_TOKEN_EXPIRE_MINUTES // 60
REFRESH_TOKEN_EXPIRE_DAYS = config.REFRESH_TOKEN_EXPIRE_DAYS

# --- Credential policy -------------------------------------------------------
# bcrypt silently truncates past 72 bytes, so the limit is enforced before
# hashing instead of letting two different long passwords verify as equal.
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_BYTES = 72

# Auth throttling: one sliding-window counter per key, shared by every auth
# endpoint that can be made to spend real CPU. Login counts failures per client
# IP and per account, and caps concurrent in-flight attempts against the same
# window; register and refresh reserve a slot per request under their own
# scopes. Same window, lock and 429 + Retry-After shape everywhere, so
# exhausting one endpoint never locks the others.
def _env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name, "") or default))
    except ValueError:
        return default


LOGIN_MAX_ATTEMPTS = _env_int("AUTH_LOGIN_MAX_ATTEMPTS", 5)
LOGIN_ATTEMPT_WINDOW_SECONDS = _env_int("AUTH_LOGIN_WINDOW_SECONDS", 900)

# Unknown accounts still run one bcrypt comparison against this dummy hash, so
# the response time does not reveal whether the email exists. Cost 12 matches
# hash_password()'s default and it is a public constant, never a credential.
_DUMMY_PASSWORD_HASH = "$2b$12$yjELD7h076CXwsGUmYkDHucUpv2JjmF5Pg/s73q9NntwT8ARLtN1u"


# Router
router = APIRouter(prefix="/api/auth", tags=["auth"])

# Security scheme
security = HTTPBearer(
    auto_error=False,
    scheme_name="bearerAuth",
    description="JWT access token from POST /api/auth/login (sent as 'Authorization: Bearer <token>').",
)


# --- Current-user cache -------------------------------------------------------
# Every protected request re-read the same `users` row, which queued a worker
# task (and a SQLite read) behind whatever the TV scans were doing. The row
# changes only through PUT /api/auth/me, so a short TTL plus invalidation on
# that endpoint (and on logout) removes one executor task per request.
#
# Entries are keyed by (user_id, token jti), not user_id alone: the token is what
# proved the identity, so a cached row can never be served to a different
# session, and a refreshed token is revalidated against the DB. A user can be
# deactivated only by an ops write, which the TTL bounds.
USER_CACHE_TTL_SECONDS = 45.0
USER_CACHE_MAX_ENTRIES = 512

_user_cache_lock = threading.Lock()
# Partitioned by bind: one process can serve more than one database (the test
# suite builds a fresh in-memory one per test), and a cached user row must never
# leak across them. Keys are held weakly so a discarded engine drops its bucket.
_user_cache: "weakref.WeakKeyDictionary" = weakref.WeakKeyDictionary()


def _cache_bucket(db: Session):
    try:
        bind = db.get_bind()
    except Exception:
        return None
    if bind is None:
        return None
    try:
        with _user_cache_lock:
            bucket = _user_cache.get(bind)
            if bucket is None:
                bucket = {}
                _user_cache[bind] = bucket
            return bucket
    except TypeError:
        # Bind is not weak-referenceable; caching is optional, so skip it.
        return None


def _cached_user(db: Session, user_id: int, token_id: Optional[str]) -> Optional[User]:
    bucket = _cache_bucket(db)
    if bucket is None:
        return None
    key = (user_id, token_id)
    with _user_cache_lock:
        entry = bucket.get(key)
        if entry is None:
            return None
        expires_at, user = entry
        if expires_at <= time.monotonic():
            bucket.pop(key, None)
            return None
        return user


def _store_user(db: Session, user: User, token_id: Optional[str]) -> None:
    bucket = _cache_bucket(db)
    if bucket is None:
        return
    with _user_cache_lock:
        if len(bucket) >= USER_CACHE_MAX_ENTRIES:
            bucket.clear()
        bucket[(user.id, token_id)] = (time.monotonic() + USER_CACHE_TTL_SECONDS, user)


def _user_snapshot(row: User) -> User:
    """Detached copy of a user row.

    Detached on purpose: the cached instance must not be mutated or flushed by
    whichever request happens to hold it.
    """
    from db.models import User as _User

    return _User(
        id=row.id,
        uuid=row.uuid,
        email=row.email,
        hashed_password=row.hashed_password,
        display_name=row.display_name,
        created_at=row.created_at,
        updated_at=row.updated_at,
        is_active=row.is_active,
        is_admin=row.is_admin,
        initial_capital=row.initial_capital,
    )


def invalidate_user_cache(user_id: Optional[int] = None, db: Optional[Session] = None) -> None:
    """Drop one user (or every user when ``user_id`` is None) from the cache."""
    with _user_cache_lock:
        if db is not None:
            buckets = []
            try:
                bucket = _user_cache.get(db.get_bind())
                if bucket is not None:
                    buckets.append(bucket)
            except Exception:
                pass
        else:
            buckets = list(_user_cache.values())
        for bucket in buckets:
            if user_id is None:
                bucket.clear()
            else:
                for key in [k for k in bucket if k[0] == user_id]:
                    bucket.pop(key, None)


# --- Auth throttling ---------------------------------------------------------
_login_failures: dict[tuple[str, str], list[float]] = {}
_login_lock = threading.Lock()
_LOGIN_FAILURES_MAX_KEYS = 10_000


def _trusted_proxy_networks() -> list:
    """Parsed TRUSTED_PROXY_IPS (IPs or CIDRs); malformed entries are ignored."""
    from ipaddress import ip_network

    raw = getattr(config, "TRUSTED_PROXY_IPS", ()) or ()
    if isinstance(raw, str):
        raw = raw.split(",")
    networks = []
    for entry in raw:
        try:
            networks.append(ip_network(str(entry).strip(), strict=False))
        except ValueError:
            continue
    return networks


def _is_trusted_proxy(host: str) -> bool:
    from ipaddress import ip_address

    try:
        address = ip_address(host)
    except ValueError:
        return False
    return any(address in network for network in _trusted_proxy_networks())


def _client_ip(request: Optional[Request]) -> str:
    """Client address for throttling.

    X-Forwarded-For is only honoured when the socket peer is a configured
    trusted proxy (TRUSTED_PROXY_IPS); otherwise anyone could spoof the header
    and aim failures at a third party's bucket. Walking the chain from the
    right skips our proxies and stops at the first address they did not
    append, so a client-supplied prefix cannot win either.
    """
    if request is None:
        return "unknown"
    peer = request.client.host if request.client is not None else None
    peer = peer or "unknown"
    if peer == "unknown" or not _is_trusted_proxy(peer):
        return peer
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
        for hop in reversed(hops):
            if not _is_trusted_proxy(hop):
                return hop[:64]
        if hops:
            return hops[0][:64]
    return peer


def _recent_failures(key: tuple[str, str], now: float) -> list[float]:
    entries = _login_failures.get(key, [])
    fresh = [t for t in entries if now - t < LOGIN_ATTEMPT_WINDOW_SECONDS]
    if fresh:
        _login_failures[key] = fresh
    else:
        _login_failures.pop(key, None)
    return fresh


def _prune_failures(now: float) -> None:
    """Bound the counter dict; call with ``_login_lock`` held."""
    if len(_login_failures) <= _LOGIN_FAILURES_MAX_KEYS:
        return
    for key in [
        k for k, v in _login_failures.items()
        if not v or now - v[-1] >= LOGIN_ATTEMPT_WINDOW_SECONDS
    ]:
        _login_failures.pop(key, None)
    if len(_login_failures) > _LOGIN_FAILURES_MAX_KEYS:
        _login_failures.clear()


def _locked_retry_after(now: float, keys: tuple[tuple[str, str], ...]) -> int:
    """Seconds until any of ``keys`` may retry, 0 when none is locked."""
    retry = 0.0
    for key in keys:
        entries = _recent_failures(key, now)
        if len(entries) >= LOGIN_MAX_ATTEMPTS:
            retry = max(retry, entries[0] + LOGIN_ATTEMPT_WINDOW_SECONDS - now)
    return max(0, math.ceil(retry))


def _admit(*keys: tuple[str, str]) -> int:
    """Reserve one slot for an expensive auth request, atomically.

    Returns the Retry-After seconds (>= 1) when any key is already at the
    limit, so the caller rejects with 429 before spending bcrypt; returns 0
    after recording the attempt. Check and record share one lock hold, so
    simultaneous requests cannot all pass a limit none of them has hit yet.
    """
    now = time.monotonic()
    with _login_lock:
        retry = _locked_retry_after(now, keys)
        if retry:
            return retry
        for key in keys:
            entries = _recent_failures(key, now)
            entries.append(now)
            _login_failures[key] = entries
        _prune_failures(now)
        return 0


def _too_many_attempts(retry_after: int, detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=detail,
        headers={"Retry-After": str(retry_after)},
    )


#: Concurrent login attempts holding a slot, per throttle key. Counted with
#: the failures so a parallel burst cannot all pass the pre-check before any
#: of them records its failure (the same guarantee ``_admit`` gives register
#: and refresh), without counting successful logins as failures.
_login_inflight: dict[tuple[str, str], int] = {}


def _login_reserve(ip: str, email: str) -> int:
    """Atomically reserve a slot for one login attempt.

    Returns the Retry-After seconds (>= 1) when the IP or account already has
    ``LOGIN_MAX_ATTEMPTS`` failures plus in-flight attempts; otherwise records
    the reservation and returns 0. Check and reserve share one lock hold, so
    simultaneous requests cannot all pass a limit none of them has hit yet.
    """
    keys = (("ip", ip), ("account", email))
    now = time.monotonic()
    with _login_lock:
        retry = _locked_retry_after(now, keys)
        if retry:
            return retry
        for key in keys:
            used = len(_recent_failures(key, now)) + _login_inflight.get(key, 0)
            if used >= LOGIN_MAX_ATTEMPTS:
                return 1
        for key in keys:
            _login_inflight[key] = _login_inflight.get(key, 0) + 1
        return 0


def _login_release(ip: str, email: str, *, failed: bool) -> None:
    """Release a reserved login slot, recording it as a failure when asked."""
    keys = (("ip", ip), ("account", email))
    now = time.monotonic()
    with _login_lock:
        for key in keys:
            remaining = _login_inflight.get(key, 0) - 1
            if remaining > 0:
                _login_inflight[key] = remaining
            else:
                _login_inflight.pop(key, None)
            if failed:
                entries = _recent_failures(key, now)
                entries.append(now)
                _login_failures[key] = entries
        _prune_failures(now)


def _clear_login_failures(email: str) -> None:
    with _login_lock:
        _login_failures.pop(("account", email), None)


def reset_login_throttle() -> None:
    """Drop every auth throttle counter (tests, or an operator after a lockout)."""
    with _login_lock:
        _login_failures.clear()
        _login_inflight.clear()


# --- Access-token deny list --------------------------------------------------
# Access tokens carry the refresh session id ("sid") and are checked against
# the sessions table, so a normal logout kills them durably. This in-memory
# list covers the remaining case: a token minted without a session (legacy or
# service tokens) that was explicitly logged out. Entries are bounded by the
# token expiry and pruned lazily.
_revoked_jtis: dict[str, float] = {}
_revoked_lock = threading.Lock()
_REVOKED_JTI_MAX_ENTRIES = 4096


def _deny_access_token(payload: dict) -> None:
    jti = payload.get("jti")
    if not jti:
        return
    expires_at = payload.get("exp")
    if expires_at is None:
        expires_at = time.time() + ACCESS_TOKEN_EXPIRE_HOURS * 3600
    with _revoked_lock:
        now = time.time()
        if len(_revoked_jtis) >= _REVOKED_JTI_MAX_ENTRIES:
            for key, value in list(_revoked_jtis.items()):
                if value <= now:
                    _revoked_jtis.pop(key, None)
            if len(_revoked_jtis) >= _REVOKED_JTI_MAX_ENTRIES:
                _revoked_jtis.clear()
        _revoked_jtis[str(jti)] = float(expires_at)


def _is_access_token_denied(jti: Optional[str]) -> bool:
    if not jti:
        return False
    with _revoked_lock:
        expires_at = _revoked_jtis.get(jti)
        if expires_at is None:
            return False
        if expires_at <= time.time():
            _revoked_jtis.pop(jti, None)
            return False
        return True


def reset_revoked_tokens() -> None:
    with _revoked_lock:
        _revoked_jtis.clear()


# --- Session helpers ---------------------------------------------------------
def _not_revoked(model) -> object:
    """SQL predicate for "still active", treating the legacy NULL as False."""
    return or_(model.revoked.is_(False), model.revoked.is_(None))


def _session_is_active(db: Session, session_id: str) -> bool:
    """Whether the refresh session behind an access token is still valid."""
    from db.models import UserSession as _UserSession

    lookup = _lookup_session(db)
    session = lookup if lookup is not None else db
    try:
        row = session.query(_UserSession).filter(_UserSession.id == session_id).first()
        if row is None or bool(row.revoked):
            return False
        expires_at = row.expires_at
        if expires_at is not None:
            if expires_at.tzinfo is not None:
                expires_at = expires_at.astimezone(timezone.utc).replace(tzinfo=None)
            if expires_at <= datetime.utcnow():
                return False
        return True
    finally:
        if lookup is not None:
            session.close()


def session_is_active(session_id: str) -> bool:
    """Check a token's ``sid`` against ``UserSession`` outside a request.

    The WebSocket handshake has no ``Depends(get_db)``; it opens its own
    short-lived session on the app engine. Fails closed (False) when the
    database is unavailable rather than admitting a possibly revoked token.
    """
    from db.database import SessionLocal

    db = None
    try:
        db = SessionLocal()
        return _session_is_active(db, session_id)
    except Exception:  # noqa: BLE001 - auth check fails closed
        return False
    finally:
        if db is not None:
            db.close()


def _revoke_session(db: Session, jti: str, user_id: Optional[int] = None) -> int:
    """Atomically revoke one session row; returns the number of rows changed."""
    from db.models import UserSession as _UserSession

    stmt = update(_UserSession).where(
        _UserSession.id == jti, _not_revoked(_UserSession)
    )
    if user_id is not None:
        stmt = stmt.where(_UserSession.user_id == user_id)
    result = db.execute(stmt.values(revoked=True))
    db.commit()
    return int(result.rowcount or 0)


def _revoke_all_sessions(db: Session, user_id: int) -> int:
    from db.models import UserSession as _UserSession

    result = db.execute(
        update(_UserSession)
        .where(_UserSession.user_id == user_id, _not_revoked(_UserSession))
        .values(revoked=True)
    )
    db.commit()
    invalidate_user_cache(user_id)
    return int(result.rowcount or 0)


def _prune_expired_sessions(db: Session) -> None:
    """Delete expired session rows opportunistically; never break the caller.

    Revoked-but-unexpired rows are deliberately kept: replay detection in
    ``refresh_token`` needs to find them. Only rows past their expiry (already
    unusable) are removed, so the table cannot grow without bound.
    """
    from db.models import UserSession as _UserSession

    try:
        removed = (
            db.query(_UserSession)
            .filter(_UserSession.expires_at < datetime.utcnow())
            .delete(synchronize_session=False)
        )
        if removed:
            logger.info("pruned %d expired auth session(s)", removed)
    except Exception as exc:
        logger.warning("auth session prune failed: %s", exc)
        try:
            db.rollback()
        except Exception:
            pass


def _rotate_refresh_session(db: Session, jti: str, user_id: int) -> Optional[str]:
    """Consume a refresh session exactly once and mint its successor.

    The conditional UPDATE is the whole decision: two concurrent refreshes of
    the same token cannot both see ``revoked == False`` and both win. The
    successor row is inserted in the *same transaction* as that UPDATE, so a
    losing replay's family revoke can never commit in between and miss it: the
    replay only becomes possible after this transaction commits, and its
    ``UPDATE ... WHERE NOT revoked`` then sees the new row too.

    Returns the new refresh token on success. Losing the race means the token
    was already used (or never existed); if the row exists it is a replay, so
    every session of that user is revoked and None is returned.
    """
    from db.models import UserSession as _UserSession

    expire = datetime.now(timezone.utc) + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS)
    new_jti = secrets.token_hex(16)
    result = db.execute(
        update(_UserSession)
        .where(
            _UserSession.id == jti,
            _UserSession.user_id == user_id,
            _not_revoked(_UserSession),
        )
        .values(revoked=True)
    )
    if int(result.rowcount or 0) == 1:
        db.add(_UserSession(id=new_jti, user_id=user_id, expires_at=expire))
        db.commit()
        return _refresh_token_jwt(user_id, new_jti, expire)

    db.commit()
    replayed = db.query(_UserSession).filter(
        _UserSession.id == jti, _UserSession.user_id == user_id
    ).first()
    if replayed is not None:
        _revoke_all_sessions(db, user_id)
    return None


def _token_jti(token: str) -> Optional[str]:
    payload = decode_token(token)
    return payload.get("jti") if payload else None


def _validate_password(password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters",
        )
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Password must be at most {MAX_PASSWORD_BYTES} bytes",
        )


# Pydantic models
class UserRegister(BaseModel):
    email: EmailStr
    password: str
    display_name: Optional[str] = None


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int  # seconds


class UserResponse(BaseModel):
    id: int
    email: str
    display_name: Optional[str]
    # The DB column is nullable (a fresh user has none): a required float made
    # GET /me a 500 for such a user.
    initial_capital: Optional[float] = None
    created_at: datetime
    is_admin: bool = False

    class Config:
        from_attributes = True


class RefreshRequest(BaseModel):
    refresh_token: str


# Password utilities
def hash_password(password: str) -> str:
    """Hash a password using bcrypt."""
    import bcrypt

    salt = bcrypt.gensalt()
    hashed = bcrypt.hashpw(password.encode('utf-8'), salt)
    return hashed.decode('utf-8')


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a password against its hash."""
    import bcrypt

    try:
        return bcrypt.checkpw(
            plain_password.encode('utf-8'),
            hashed_password.encode('utf-8')
        )
    except Exception:
        return False


# JWT utilities
def create_access_token(
    user_id: int,
    expires_delta: Optional[timedelta] = None,
    session_id: Optional[str] = None,
) -> tuple[str, str]:
    """Create access token and return (token, jti).

    ``session_id`` ties the access token to the refresh session it was issued
    with, so revoking that session (logout, rotation, replay) also invalidates
    the access token instead of leaving it live for its full 24 hours.
    """
    import jwt

    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(hours=ACCESS_TOKEN_EXPIRE_HOURS)

    jti = secrets.token_hex(16)

    payload = {
        "sub": str(user_id),
        "jti": jti,
        "type": "access",
        "exp": expire,
        "iat": datetime.now(timezone.utc),
    }
    if session_id:
        payload["sid"] = session_id

    token = jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)
    return token, jti


def _refresh_token_jwt(user_id: int, jti: str, expire: datetime) -> str:
    """Sign a refresh JWT for an already-decided session id/expiry."""
    import jwt

    payload = {
        "sub": str(user_id),
        "jti": jti,
        "type": "refresh",
        "exp": expire,
        "iat": datetime.now(timezone.utc),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def create_refresh_token(user_id: int, db: Session) -> str:
    """Create refresh token and store session in database."""
    from db.models import UserSession as _UserSession

    expire = datetime.now(timezone.utc) + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS)
    jti = secrets.token_hex(16)
    token = _refresh_token_jwt(user_id, jti, expire)

    # Store session in database
    _prune_expired_sessions(db)
    session = _UserSession(
        id=jti,
        user_id=user_id,
        expires_at=expire,
    )
    db.add(session)
    db.commit()

    return token


def decode_token(token: str) -> Optional[dict]:
    """Decode and validate a JWT token."""
    import jwt

    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        return payload
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _lookup_session(db: Session) -> Optional[Session]:
    """Short-lived session on the same bind as the request session.

    The bind is derived from the Depends(get_db) session so dependency
    overrides (test fixtures bound to in-memory engines) keep working,
    while the request session itself is never queried, closed, or
    committed here — closing/expunging it breaks handlers and fixtures
    that share it. Returns None for stub sessions without a real bind;
    callers then fall back to the passed session without touching it.
    """
    try:
        bind = db.get_bind()
    except Exception:
        return None
    if not isinstance(bind, (Engine, Connection)):
        return None
    try:
        return sessionmaker(autocommit=False, autoflush=False, bind=bind)()
    except Exception:
        return None


# Dependency for protected routes.
# Sync on purpose: FastAPI runs it on the anyio worker pool, so the user lookup
# never touches the event loop. On a cache hit it performs no I/O at all.
def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: Session = Depends(get_db)
) -> User:
    """Get current user from JWT token."""
    if credentials is None:
        raise _unauthorized("Not authenticated")

    token = credentials.credentials
    payload = decode_token(token)

    if payload is None:
        raise _unauthorized("Invalid or expired token")

    if payload.get("type") != "access":
        raise _unauthorized("Invalid token type")

    user_id = payload.get("sub")
    if user_id is None:
        raise _unauthorized("Invalid token: missing subject")
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        raise _unauthorized("Invalid token: malformed subject")

    token_id = payload.get("jti")
    if _is_access_token_denied(token_id):
        raise _unauthorized("Token has been revoked")

    user = _cached_user(db, user_id, token_id)
    if user is None:
        # The session check only runs on a cache miss: every revocation path
        # invalidates the cache, so a warm entry cannot outlive a logout, and
        # the hot path stays free of I/O. Across processes the TTL (45s)
        # bounds the staleness.
        session_id = payload.get("sid")
        if session_id and not _session_is_active(db, session_id):
            raise _unauthorized("Session has been revoked")

        from db.models import User as _User

        # Own short-lived session: the request session is neither queried
        # (no pool connection pinned for the handler's duration) nor closed
        # or expunged (handlers/fixtures sharing it stay intact).
        lookup = _lookup_session(db)
        session = lookup if lookup is not None else db
        try:
            row = session.query(_User).filter(_User.id == user_id, _User.is_active == True).first()
            if row is None:
                raise _unauthorized("User not found or inactive")
            user = _user_snapshot(row)
            if lookup is not None:
                session.expunge(row)
            _store_user(session, user, token_id)
        finally:
            if lookup is not None:
                session.close()

    return user


def require_admin(user=Depends(get_current_user)):
    """Dependency for endpoints that change global (not per-user) state."""
    if not getattr(user, "is_admin", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )
    return user


# API Endpoints
@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register(
    user_data: UserRegister,
    request: Request,
    db: Session = Depends(get_db)
):
    """Register a new user."""
    from db.models import User as _User

    _validate_password(user_data.password)

    # Both branches below spend bcrypt (insert, or duplicate check): reserve a
    # slot first, keyed like login on client IP + account, so a burst is a 429
    # instead of unbounded hashing. The reservation is per request because
    # every admitted call costs the same CPU whether or not it succeeds.
    ip = _client_ip(request)
    email = user_data.email.lower()
    retry_after = _admit(("register-ip", ip), ("register-account", email))
    if retry_after:
        raise _too_many_attempts(
            retry_after, "Too many registration attempts. Try again later."
        )

    existing_user = db.query(_User).filter(func.lower(_User.email) == email).first()
    if existing_user:
        # One bcrypt comparison for the duplicate too, so the response time
        # matches a real insert, and the detail names neither the email nor
        # the fact that it is taken (account enumeration).
        verify_password(user_data.password, existing_user.hashed_password)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Registration failed",
        )

    hashed_password = hash_password(user_data.password)

    user = _User(
        email=email,
        hashed_password=hashed_password,
        display_name=user_data.display_name or email.split('@')[0],
    )

    def _insert_user():
        db.add(user)
        db.commit()
        db.refresh(user)

    # The single SQLite writer can be held by a recorder/backup at this
    # instant; retry the transient lock like login does instead of a 500.
    from db.database import retry_on_sqlite_lock

    try:
        retry_on_sqlite_lock(_insert_user, session=db)
    except IntegrityError:
        # Concurrent register won the unique-email insert after both passed
        # the check above: same 400 as the sequential duplicate, not a 500.
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Registration failed",
        )

    # Create tokens
    refresh_token = create_refresh_token(user.id, db)
    access_token, _ = create_access_token(user.id, session_id=_token_jti(refresh_token))

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=ACCESS_TOKEN_EXPIRE_HOURS * 3600,
    )


@router.post("/login", response_model=TokenResponse)
def login(
    credentials: UserLogin,
    request: Request,
    db: Session = Depends(get_db)
):
    """Login and get tokens."""
    from db.database import retry_on_sqlite_lock

    email = credentials.email.lower()
    ip = _client_ip(request)

    retry_after = _login_reserve(ip, email)
    if retry_after:
        raise _too_many_attempts(
            retry_after, "Too many login attempts. Try again later."
        )

    def _login_once():
        from db.models import User as _User

        user = db.query(_User).filter(func.lower(_User.email) == email).first()

        if user is None:
            # Same bcrypt cost as the real check below: a missing account must
            # not answer measurably faster than a wrong password.
            verify_password(credentials.password, _DUMMY_PASSWORD_HASH)
            raise _unauthorized("Invalid email or password")

        if not verify_password(credentials.password, user.hashed_password):
            raise _unauthorized("Invalid email or password")

        if not user.is_active:
            raise _unauthorized("User account is disabled")

        # Create tokens
        refresh_token = create_refresh_token(user.id, db)
        access_token, _ = create_access_token(
            user.id, session_id=_token_jti(refresh_token)
        )
        return access_token, refresh_token

    # A background writer can hold SQLite's single write lock while the
    # session row is inserted; retry the transient lock instead of a 500.
    failed = False
    try:
        access_token, refresh_token = retry_on_sqlite_lock(_login_once, session=db)
    except HTTPException as exc:
        failed = exc.status_code == status.HTTP_401_UNAUTHORIZED
        raise
    finally:
        _login_release(ip, email, failed=failed)
    _clear_login_failures(email)

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=ACCESS_TOKEN_EXPIRE_HOURS * 3600,
    )


@router.post("/refresh", response_model=TokenResponse)
def refresh_token(
    refresh_data: RefreshRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    """Refresh access token using refresh token.

    Rotation is single-use: the old session is consumed atomically. Replaying
    an already-used token revokes every session of the user, because a replay
    means the token leaked (or the client raced itself) and none of them can
    be trusted.
    """
    # Every call decodes a JWT and most do a DB rotation: same per-IP window as
    # login, in its own scope, before any of that work.
    retry_after = _admit(("refresh-ip", _client_ip(request)))
    if retry_after:
        raise _too_many_attempts(
            retry_after, "Too many refresh attempts. Try again later."
        )

    payload = decode_token(refresh_data.refresh_token)

    if payload is None or payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    jti = payload.get("jti")
    try:
        user_id = int(payload.get("sub"))
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    new_refresh_token = _rotate_refresh_session(db, jti, user_id) if jti else None
    if not new_refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session not found or revoked",
        )

    # The old access token is tied to the consumed session; drop the cached
    # user so the next request re-checks it instead of serving it for the TTL.
    invalidate_user_cache(user_id)

    access_token, _ = create_access_token(
        user_id, session_id=_token_jti(new_refresh_token)
    )

    return TokenResponse(
        access_token=access_token,
        refresh_token=new_refresh_token,
        expires_in=ACCESS_TOKEN_EXPIRE_HOURS * 3600,
    )


class LogoutRequest(BaseModel):
    refresh_token: Optional[str] = None


@router.post("/logout")
def logout(
    request: Request,
    body: Optional[LogoutRequest] = Body(default=None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: Session = Depends(get_db)
):
    """Logout and revoke the current session.

    The browser sends the refresh token in the JSON body (and its access token
    in the Authorization header), so both sources are honoured. Revoking the
    refresh session also kills every access token minted from it.
    """
    tokens = []
    if body is not None and body.refresh_token:
        tokens.append(body.refresh_token)
    if credentials is not None and credentials.credentials:
        tokens.append(credentials.credentials)

    subjects: set[int] = set()
    for token in tokens:
        payload = decode_token(token)
        if not payload:
            continue

        try:
            if payload.get("sub") is not None:
                subjects.add(int(payload.get("sub")))
        except (TypeError, ValueError):
            pass

        jti = payload.get("jti")
        token_type = payload.get("type")
        if token_type == "refresh" and jti:
            _revoke_session(db, jti)
        elif token_type == "access":
            # Deny the exact token even when it has no session to revoke, and
            # revoke its session when it has one.
            _deny_access_token(payload)
            session_id = payload.get("sid")
            if session_id:
                _revoke_session(db, session_id)

    for user_id in subjects:
        invalidate_user_cache(user_id)

    if not tokens:
        return {"message": "Logged out"}
    return {"message": "Logged out successfully"}


@router.get("/me", response_model=UserResponse)
def get_me(
    user: User = Depends(get_current_user)
):
    """Get current user info."""
    return UserResponse.model_validate(user)


@router.put("/me", response_model=UserResponse)
def update_me(
    display_name: Optional[str] = None,
    initial_capital: Optional[float] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Update current user settings."""
    from db.models import User as _User

    # Re-read the live row: `user` may be the cached snapshot, which must not be
    # written back through this request's session.
    row = db.query(_User).filter(_User.id == user.id).first()
    if row is None:
        raise _unauthorized("User not found or inactive")

    if display_name is not None:
        row.display_name = display_name
    if initial_capital is not None:
        # inf/nan are parseable as floats but are not capital: inf was stored
        # as null and nan made the response validation a 500.
        if not math.isfinite(initial_capital):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="initial_capital must be a finite number",
            )
        row.initial_capital = initial_capital

    db.commit()
    db.refresh(row)
    invalidate_user_cache(row.id)

    return UserResponse.model_validate(row)
