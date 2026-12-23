"""
Authentication API Tests for Alphashri.

Tests all authentication endpoints including:
- POST /api/auth/register (7 test cases)
- POST /api/auth/login (8 test cases)
- POST /api/auth/refresh (7 test cases)
- POST /api/auth/logout (4 test cases)
- GET /api/auth/me (6 test cases)
- PUT /api/auth/me (4 test cases)

Total: 36 test cases
"""

import sys
from pathlib import Path
from datetime import datetime, timedelta
from typing import Optional
import bcrypt
import jwt

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from db.models import User, UserSession
from api.auth import (
    JWT_SECRET_KEY,
    JWT_ALGORITHM,
    ACCESS_TOKEN_EXPIRE_HOURS,
    REFRESH_TOKEN_EXPIRE_DAYS,
    hash_password,
)


VALID_EMAIL = "test@example.com"
VALID_PASSWORD = "secure-password"
WEAK_PASSWORD = "123"
INVALID_EMAIL = "invalid-email-format"


# PR tier: these run in the fast shards, not only nightly.
pytestmark = pytest.mark.unit

class TestRegisterUser:
    """Tests for POST /api/auth/register endpoint."""

    def test_register_with_valid_email_and_password(
        self, client: TestClient, db: Session
    ):
        """Test: Register with valid email and password."""
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 201
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["token_type"] == "bearer"
        assert data["expires_in"] == ACCESS_TOKEN_EXPIRE_HOURS * 3600

        user = db.query(User).filter(User.email == VALID_EMAIL).first()
        assert user is not None
        assert user.email == VALID_EMAIL
        assert user.display_name == VALID_EMAIL.split('@')[0]
        assert user.is_active is True

    def test_register_with_existing_email_returns_400(
        self, client: TestClient, test_user: User
    ):
        """Test: Register with existing email (400, without revealing it)."""
        response = client.post("/api/auth/register", json={
            "email": test_user.email,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 400
        data = response.json()
        assert "detail" in data
        # Account enumeration: neither the address nor "already registered".
        assert test_user.email not in data["detail"]
        assert "already" not in data["detail"].lower()
        assert "exist" not in data["detail"].lower()

    def test_register_with_invalid_email_format_returns_422(
        self, client: TestClient
    ):
        """Test: Register with invalid email format (422 Validation Error)."""
        response = client.post("/api/auth/register", json={
            "email": INVALID_EMAIL,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 422
        data = response.json()
        assert "detail" in data

    def test_register_with_missing_fields_returns_422(
        self, client: TestClient
    ):
        """Test: Register with missing fields (422 Validation Error)."""
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL
        })

        assert response.status_code == 422

        response = client.post("/api/auth/register", json={
            "password": VALID_PASSWORD
        })

        assert response.status_code == 422

    def test_register_with_display_name_provided(
        self, client: TestClient, db: Session
    ):
        """Test: Register with display_name provided."""
        display_name = "Custom Display Name"
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL,
            "password": VALID_PASSWORD,
            "display_name": display_name
        })

        assert response.status_code == 201
        user = db.query(User).filter(User.email == VALID_EMAIL).first()
        assert user.display_name == display_name

    def test_register_without_display_name_auto_generates_from_email(
        self, client: TestClient, db: Session
    ):
        """Test: Register without display_name (auto-generate from email)."""
        email = "john.doe@example.com"
        response = client.post("/api/auth/register", json={
            "email": email,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 201
        user = db.query(User).filter(User.email == email).first()
        assert user.display_name == "john.doe"

    def test_register_creates_session_in_database(
        self, client: TestClient, db: Session
    ):
        """Test: Verify session is created in database after registration."""
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 201
        data = response.json()
        refresh_token = data["refresh_token"]

        payload = jwt.decode(
            refresh_token,
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        jti = payload["jti"]

        session = db.query(UserSession).filter(UserSession.id == jti).first()
        assert session is not None
        assert session.revoked is False
        assert session.expires_at > datetime.utcnow()


class TestLoginUser:
    """Tests for POST /api/auth/login endpoint."""

    def test_login_with_valid_credentials(
        self, client: TestClient, test_user: User, test_password: str
    ):
        """Test: Login with valid credentials."""
        response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password
        })

        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["token_type"] == "bearer"
        assert data["expires_in"] == ACCESS_TOKEN_EXPIRE_HOURS * 3600

    def test_login_with_invalid_email_returns_401(
        self, client: TestClient, test_password: str
    ):
        """Test: Login with invalid email (401 Unauthorized)."""
        response = client.post("/api/auth/login", json={
            "email": "nonexistent@example.com",
            "password": test_password
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data
        assert "invalid" in data["detail"].lower()

    def test_login_with_invalid_password_returns_401(
        self, client: TestClient, test_user: User
    ):
        """Test: Login with invalid password (401 Unauthorized)."""
        response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": "wrong-password"
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data

    def test_login_with_non_existent_user_returns_401(
        self, client: TestClient
    ):
        """Test: Login with non-existent user (401 Unauthorized)."""
        response = client.post("/api/auth/login", json={
            "email": "nonexistent@example.com",
            "password": VALID_PASSWORD
        })

        assert response.status_code == 401

    def test_login_with_disabled_user_account_returns_401(
        self, client: TestClient, inactive_user: User, test_password: str
    ):
        """Test: Login with disabled user account (401 Unauthorized)."""
        response = client.post("/api/auth/login", json={
            "email": inactive_user.email,
            "password": test_password
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data
        assert "disabled" in data["detail"].lower()

    def _login_and_decode_token(self, client, email, password, token_field="access_token"):
        response = client.post("/api/auth/login", json={
            "email": email,
            "password": password
        })
        return response.json()[token_field]

    def test_login_verify_jwt_token_structure(
        self, client: TestClient, test_user: User, test_password: str
    ):
        """Test: Verify JWT token structure (has sub, jti, type, exp)."""
        payload = jwt.decode(
            self._login_and_decode_token(client, test_user.email, test_password),
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )

        assert "sub" in payload
        assert "jti" in payload
        assert "type" in payload
        assert payload["type"] == "access"
        assert "exp" in payload
        assert "iat" in payload

    @pytest.mark.parametrize("token_field,duration_units", [
        ("access_token", "hours"),
        ("refresh_token", "days"),
    ], ids=["access_token_24h", "refresh_token_7d"])
    def test_login_verify_token_expiration(
        self, client: TestClient, test_user: User, test_password: str,
        token_field, duration_units,
    ):
        payload = jwt.decode(
            self._login_and_decode_token(client, test_user.email, test_password, token_field),
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )

        exp = datetime.fromtimestamp(payload["exp"])
        iat = datetime.fromtimestamp(payload["iat"])
        delta = exp - iat

        if duration_units == "hours":
            expected = ACCESS_TOKEN_EXPIRE_HOURS
            assert timedelta(hours=expected - 1) < delta
            assert delta < timedelta(hours=expected + 1)
        else:
            expected = REFRESH_TOKEN_EXPIRE_DAYS
            assert timedelta(days=expected - 1) < delta
            assert delta < timedelta(days=expected + 1)


class TestRefreshToken:
    """Tests for POST /api/auth/refresh endpoint."""

    def test_refresh_with_valid_refresh_token(
        self, client: TestClient, valid_refresh_token: str
    ):
        """Test: Refresh with valid refresh token."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": valid_refresh_token
        })

        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["token_type"] == "bearer"
        assert data["refresh_token"] != valid_refresh_token

    def test_refresh_with_invalid_token_returns_401(
        self, client: TestClient
    ):
        """Test: Refresh with invalid token (401)."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": "invalid.token.string"
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data

    def test_refresh_with_expired_token_returns_401(
        self, client: TestClient, expired_refresh_token: str
    ):
        """Test: Refresh with expired token (401)."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": expired_refresh_token
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data

    def test_refresh_with_access_token_returns_401(
        self, client: TestClient, valid_access_token: str
    ):
        """Test: Refresh with access token (401 - wrong type)."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": valid_access_token
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data

    def test_refresh_with_revoked_session_returns_401(
        self, client: TestClient, revoked_refresh_token: str
    ):
        """Test: Refresh with revoked session (401)."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": revoked_refresh_token
        })

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data

    def test_refresh_verify_old_session_is_revoked_after_refresh(
        self,
        client: TestClient,
        valid_refresh_token: str,
        db: Session,
        test_user: User
    ):
        """Test: Verify old session is revoked after refresh."""
        old_payload = jwt.decode(
            valid_refresh_token,
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        old_jti = old_payload["jti"]

        response = client.post("/api/auth/refresh", json={
            "refresh_token": valid_refresh_token
        })

        assert response.status_code == 200

        old_session = db.query(UserSession).filter(
            UserSession.id == old_jti
        ).first()
        assert old_session is not None
        assert old_session.revoked is True

    def test_refresh_verify_new_tokens_are_returned(
        self, client: TestClient, valid_refresh_token: str
    ):
        """Test: Verify new tokens are returned after refresh."""
        response = client.post("/api/auth/refresh", json={
            "refresh_token": valid_refresh_token
        })

        assert response.status_code == 200
        data = response.json()

        assert "access_token" in data
        assert "refresh_token" in data

        access_payload = jwt.decode(
            data["access_token"],
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        assert access_payload["type"] == "access"

        refresh_payload = jwt.decode(
            data["refresh_token"],
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        assert refresh_payload["type"] == "refresh"


class TestLogout:
    """Tests for POST /api/auth/logout endpoint."""

    def test_logout_with_valid_refresh_token(
        self, client: TestClient, valid_refresh_token: str, db: Session
    ):
        """Test: Logout with valid refresh token."""
        payload = jwt.decode(
            valid_refresh_token,
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        jti = payload["jti"]

        response = client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {valid_refresh_token}"}
        )

        assert response.status_code == 200
        data = response.json()
        assert "message" in data

        session = db.query(UserSession).filter(UserSession.id == jti).first()
        assert session.revoked is True

    def test_logout_without_token_returns_success(
        self, client: TestClient
    ):
        """Test: Logout without token (returns success)."""
        response = client.post("/api/auth/logout")

        assert response.status_code == 200
        data = response.json()
        assert "message" in data

    def test_logout_verify_session_is_revoked_in_database(
        self,
        client: TestClient,
        test_user: User,
        test_password: str,
        db: Session
    ):
        """Test: Verify session is revoked in database after logout."""
        # First login to get tokens
        login_response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password
        })
        data = login_response.json()
        refresh_token = data["refresh_token"]

        payload = jwt.decode(
            refresh_token,
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        jti = payload["jti"]

        client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {refresh_token}"}
        )

        session = db.query(UserSession).filter(UserSession.id == jti).first()
        assert session.revoked is True

    def test_logout_already_logged_out_user_succeeds(
        self,
        client: TestClient,
        revoked_refresh_token: str
    ):
        """Test: Logout already logged out user (success)."""
        response = client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {revoked_refresh_token}"}
        )

        assert response.status_code == 200
        data = response.json()
        assert "message" in data


class TestGetCurrentUser:
    """Tests for GET /api/auth/me endpoint."""

    def test_get_user_with_valid_token(
        self, client: TestClient, auth_headers: dict
    ):
        """Test: Get user with valid token."""
        response = client.get("/api/auth/me", headers=auth_headers)

        assert response.status_code == 200
        data = response.json()
        assert "id" in data
        assert "email" in data
        assert "display_name" in data
        assert "initial_capital" in data
        assert "created_at" in data
        assert "authtest" in data["email"]

    def test_get_user_with_null_initial_capital(
        self, client: TestClient, auth_headers: dict, db: Session
    ):
        """A fresh user has no capital: that is a null, never a 500."""
        from db.models import User as UserModel

        row = db.query(UserModel).filter(UserModel.email.like("%authtest%")).first()
        assert row is not None
        row.initial_capital = None
        db.commit()

        response = client.get("/api/auth/me", headers=auth_headers)

        assert response.status_code == 200
        assert response.json()["initial_capital"] is None

    def test_get_user_without_token_returns_401(
        self, client: TestClient
    ):
        """Test: Get user without token (401)."""
        response = client.get("/api/auth/me")

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data
        assert "not authenticated" in data["detail"].lower()

    def test_get_user_with_expired_token_returns_401(
        self, client: TestClient, expired_access_token: str
    ):
        """Test: Get user with expired token (401)."""
        response = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {expired_access_token}"}
        )

        assert response.status_code == 401

    def test_get_user_with_invalid_token_returns_401(
        self, client: TestClient
    ):
        """Test: Get user with invalid token (401)."""
        response = client.get(
            "/api/auth/me",
            headers={"Authorization": "Bearer invalid.token"}
        )

        assert response.status_code == 401

    def test_get_user_with_alg_none_token_returns_401(
        self, client: TestClient
    ):
        """An unsigned forged token (alg=none) must never be trusted."""
        import base64
        import json
        import time as _time

        def segment(data: dict) -> str:
            return base64.urlsafe_b64encode(
                json.dumps(data, separators=(",", ":")).encode()
            ).rstrip(b"=").decode()

        forged = (
            f"{segment({'alg': 'none', 'typ': 'JWT'})}."
            f"{segment({'sub': '1', 'type': 'access', 'exp': int(_time.time()) + 3600})}."
        )

        response = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {forged}"},
        )

        assert response.status_code == 401

    def test_get_user_with_token_signed_by_another_key_returns_401(
        self, client: TestClient
    ):
        """A well-formed token signed with an attacker key fails the signature."""
        forged = jwt.encode(
            {
                "sub": "1",
                "type": "access",
                "exp": datetime.utcnow() + timedelta(hours=1),
            },
            "attacker-controlled-key",
            algorithm="HS256",
        )

        response = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {forged}"},
        )

        assert response.status_code == 401

    def test_get_user_with_wrong_token_type_returns_401(
        self, client: TestClient, access_token_type_refresh: str
    ):
        """Test: Get user with wrong token type (401)."""
        response = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {access_token_type_refresh}"}
        )

        assert response.status_code == 401

    def test_get_user_with_non_existent_user_id_returns_401(
        self, client: TestClient, access_token_for_nonexistent_user: str
    ):
        """Test: Get user with non-existent user_id (401)."""
        response = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {access_token_for_nonexistent_user}"}
        )

        assert response.status_code == 401
        data = response.json()
        assert "detail" in data


class TestUpdateUserSettings:
    """Tests for PUT /api/auth/me endpoint."""

    def test_update_display_name_only(
        self, client: TestClient, auth_headers: dict
    ):
        """Test: Update display_name only."""
        new_name = "Updated Display Name"
        response = client.put(
            "/api/auth/me",
            params={"display_name": new_name},
            headers=auth_headers
        )

        assert response.status_code == 200
        data = response.json()
        assert data["display_name"] == new_name

    def test_update_initial_capital_only(
        self, client: TestClient, auth_headers: dict
    ):
        """Test: Update initial_capital only."""
        new_capital = 5000000.0
        response = client.put(
            "/api/auth/me",
            params={"initial_capital": new_capital},
            headers=auth_headers
        )

        assert response.status_code == 200
        data = response.json()
        assert data["initial_capital"] == new_capital

    def test_update_both_display_name_and_initial_capital(
        self, client: TestClient, auth_headers: dict
    ):
        """Test: Update both display_name and initial_capital."""
        new_name = "New Name"
        new_capital = 2000000.0

        response = client.put(
            "/api/auth/me",
            params={
                "display_name": new_name,
                "initial_capital": new_capital
            },
            headers=auth_headers
        )

        assert response.status_code == 200
        data = response.json()
        assert data["display_name"] == new_name
        assert data["initial_capital"] == new_capital

    def test_update_without_authentication_returns_401(
        self, client: TestClient
    ):
        """Test: Update without authentication (401)."""
        response = client.put(
            "/api/auth/me",
            params={"display_name": "New Name"}
        )

        assert response.status_code == 401


class TestDatabaseConstraints:
    """Tests for database-level constraints."""

    def test_unique_email_constraint(
        self, client: TestClient, db: Session, test_user_data: dict
    ):
        """Test: Verify email uniqueness constraint at database level."""
        # Create first user
        response1 = client.post("/api/auth/register", json=test_user_data)
        assert response1.status_code == 201

        user2 = User(
            email=test_user_data["email"],
            hashed_password=hash_password(test_user_data["password"]),
        )

        with pytest.raises(Exception):  # SQLAlchemy will raise IntegrityError
            db.add(user2)
            db.commit()

    def test_default_initial_capital_value(
        self, client: TestClient, db: Session
    ):
        """Test: Verify default initial_capital is set correctly."""
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL,
            "password": VALID_PASSWORD
        })

        assert response.status_code == 201

        user = db.query(User).filter(User.email == VALID_EMAIL).first()
        assert user.initial_capital == 1000000.0  # 10 Lakhs default


class TestEdgeCases:
    """Additional edge case and security tests."""

    def test_passwords_are_hashed_not_stored_plaintext(
        self, client: TestClient, db: Session, test_password: str
    ):
        """Test: Verify passwords are hashed, not stored as plaintext."""
        response = client.post("/api/auth/register", json={
            "email": VALID_EMAIL,
            "password": test_password
        })

        assert response.status_code == 201

        user = db.query(User).filter(User.email == VALID_EMAIL).first()
        assert user.hashed_password != test_password
        assert user.hashed_password.startswith("$2b$")  # bcrypt prefix

    def test_bcrypt_hash_is_verifiable(
        self, test_user: User, test_password: str
    ):
        """Test: Verify bcrypt hash can be verified."""
        from api.auth import verify_password

        assert verify_password(test_password, test_user.hashed_password) is True
        assert verify_password("wrongpassword", test_user.hashed_password) is False

    def test_jwt_tokens_have_correct_algorithm(
        self, client: TestClient, test_user: User, test_password: str
    ):
        """Test: Verify JWT tokens use HS256 algorithm."""
        response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password
        })

        data = response.json()

        # Decode without verification to check headers
        access_header = jwt.get_unverified_header(data["access_token"])
        refresh_header = jwt.get_unverified_header(data["refresh_token"])

        assert access_header["alg"] == JWT_ALGORITHM
        assert refresh_header["alg"] == JWT_ALGORITHM

    def test_multiple_sessions_can_exist_for_same_user(
        self,
        client: TestClient,
        test_user: User,
        test_password: str,
        db: Session
    ):
        """Test: Verify user can have multiple active sessions."""
        # Login first time
        response1 = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password
        })
        data1 = response1.json()

        response2 = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password
        })
        data2 = response2.json()

        assert data1["refresh_token"] != data2["refresh_token"]

        sessions = db.query(UserSession).filter(
            UserSession.user_id == test_user.id,
            UserSession.revoked == False
        ).all()

        assert len(sessions) >= 2

    def test_user_cannot_access_other_users_sessions(
        self,
        client: TestClient,
        multiple_users: list[User],
        test_password: str
    ):
        """Test: Verify users can only access their own sessions."""
        # Login as first user
        user1 = multiple_users[0]
        response = client.post("/api/auth/login", json={
            "email": user1.email,
            "password": test_password
        })

        assert response.status_code == 200
        data = response.json()

        payload = jwt.decode(
            data["access_token"],
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM]
        )
        assert int(payload["sub"]) == user1.id


class TestCurrentUserCache:
    """The per-request user lookup is cached for a short TTL.

    ``_user_snapshot`` runs only on a cache miss (it is the function that turns a
    freshly queried row into the detached copy), so counting its calls is an
    exact proxy for "did this request touch the database".
    """

    def test_repeated_requests_reuse_the_cached_user(
        self, client: TestClient, auth_headers: dict, monkeypatch
    ):
        from api import auth

        auth.invalidate_user_cache()
        calls: list[int] = []
        real_snapshot = auth._user_snapshot

        def counting_snapshot(row):
            calls.append(row.id)
            return real_snapshot(row)

        monkeypatch.setattr(auth, "_user_snapshot", counting_snapshot)

        for _ in range(3):
            response = client.get("/api/auth/me", headers=auth_headers)
            assert response.status_code == 200

        assert len(calls) == 1

    def test_cached_entry_expires_after_the_ttl(
        self, client: TestClient, auth_headers: dict, monkeypatch
    ):
        import time as _time

        from api import auth

        auth.invalidate_user_cache()
        calls: list[int] = []
        real_snapshot = auth._user_snapshot

        def counting_snapshot(row):
            calls.append(row.id)
            return real_snapshot(row)

        monkeypatch.setattr(auth, "_user_snapshot", counting_snapshot)
        monkeypatch.setattr(auth, "USER_CACHE_TTL_SECONDS", 0.05)

        assert client.get("/api/auth/me", headers=auth_headers).status_code == 200
        _time.sleep(0.1)
        assert client.get("/api/auth/me", headers=auth_headers).status_code == 200

        assert len(calls) == 2

    def test_cache_holds_a_detached_copy_not_the_session_row(
        self, client: TestClient, auth_headers: dict, db: Session
    ):
        from api import auth

        auth.invalidate_user_cache()
        assert client.get("/api/auth/me", headers=auth_headers).status_code == 200

        token = auth_headers["Authorization"].split()[1]
        jti = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])["jti"]
        user_id = db.query(User).filter(User.email.like("authtest%")).one().id

        cached = auth._cached_user(db, user_id, jti)
        assert cached is not None
        assert cached not in db
        assert cached.email.startswith("authtest")

    def test_update_me_invalidates_the_cache(
        self, client: TestClient, auth_headers: dict
    ):
        from api import auth

        auth.invalidate_user_cache()
        assert client.get("/api/auth/me", headers=auth_headers).status_code == 200

        response = client.put(
            "/api/auth/me",
            params={"display_name": "Cache Busted"},
            headers=auth_headers,
        )
        assert response.status_code == 200
        assert response.json()["display_name"] == "Cache Busted"

        # Without invalidation the stale snapshot would be served for the TTL.
        assert client.get("/api/auth/me", headers=auth_headers).json()["display_name"] == "Cache Busted"

    def test_logout_invalidates_the_cache(
        self, client: TestClient, auth_headers: dict, db: Session
    ):
        from api import auth

        auth.invalidate_user_cache()
        me = client.get("/api/auth/me", headers=auth_headers).json()
        user_id = me["id"]

        token = auth_headers["Authorization"].split()[1]
        jti = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])["jti"]
        assert auth._cached_user(db, user_id, jti) is not None

        assert client.post(
            "/api/auth/logout", headers={"Authorization": f"Bearer {token}"}
        ).status_code == 200

        assert auth._cached_user(db, user_id, jti) is None

    def test_cache_is_partitioned_per_database_bind(self, auth_headers, db: Session):
        from api import auth
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        auth.invalidate_user_cache()
        user = db.query(User).filter(User.email.like("authtest%")).one()

        other_engine = create_engine("sqlite:///:memory:")
        OtherSession = sessionmaker(bind=other_engine)
        other_session = OtherSession()
        try:
            assert auth._cache_bucket(db) is not auth._cache_bucket(other_session)
            auth._store_user(db, auth._user_snapshot(user), "jti-a")
            assert auth._cached_user(other_session, user.id, "jti-a") is None
        finally:
            other_session.close()
            other_engine.dispose()

    def test_cache_entry_is_scoped_to_the_token_that_proved_it(
        self, client: TestClient, auth_headers: dict, db: Session
    ):
        from api import auth

        auth.invalidate_user_cache()
        assert client.get("/api/auth/me", headers=auth_headers).status_code == 200

        user_id = db.query(User).filter(User.email.like("authtest%")).one().id
        assert auth._cached_user(db, user_id, "some-other-jti") is None

    def test_auth_handlers_run_outside_the_event_loop(self):
        import inspect

        from api import auth

        for handler in (
            auth.get_current_user,
            auth.register,
            auth.login,
            auth.refresh_token,
            auth.logout,
            auth.get_me,
            auth.update_me,
        ):
            assert not inspect.iscoroutinefunction(handler), handler.__name__


class TestLogoutRevocation:
    """Logout must kill both the refresh session and its access tokens."""

    def _login(self, client, test_user, test_password):
        response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password,
        })
        assert response.status_code == 200, response.text
        return response.json()

    def test_logout_with_refresh_token_in_body_revokes_access_token(
        self, client: TestClient, test_user: User, test_password: str, db: Session
    ):
        # The browser sends the refresh token in the JSON body (and the access
        # token in the header), never the refresh token as the bearer.
        tokens = self._login(client, test_user, test_password)
        jti = jwt.decode(
            tokens["refresh_token"], JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM]
        )["jti"]

        response = client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
            json={"refresh_token": tokens["refresh_token"]},
        )
        assert response.status_code == 200

        session = db.query(UserSession).filter(UserSession.id == jti).first()
        assert session is not None and session.revoked is True

        # The access token was minted from that session and must die with it.
        me = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert me.status_code == 401

        refreshed = client.post(
            "/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        assert refreshed.status_code == 401

    def test_logout_with_body_only_revokes_the_access_token(
        self, client: TestClient, test_user: User, test_password: str
    ):
        tokens = self._login(client, test_user, test_password)

        response = client.post(
            "/api/auth/logout",
            json={"refresh_token": tokens["refresh_token"]},
        )
        assert response.status_code == 200

        me = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert me.status_code == 401

    def test_logout_with_access_token_only_denies_that_token(
        self, client: TestClient, test_user: User, test_password: str
    ):
        tokens = self._login(client, test_user, test_password)

        response = client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert response.status_code == 200

        me = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert me.status_code == 401

    def test_access_token_rejected_when_its_session_is_revoked(
        self, client: TestClient, test_user: User, test_password: str, db: Session
    ):
        from api import auth

        tokens = self._login(client, test_user, test_password)
        jti = jwt.decode(
            tokens["refresh_token"], JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM]
        )["jti"]

        # Revoke out-of-band (ops action): the access token carries the sid.
        row = db.query(UserSession).filter(UserSession.id == jti).one()
        row.revoked = True
        db.commit()
        auth.invalidate_user_cache(test_user.id)

        me = client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert me.status_code == 401


class TestRefreshRotation:
    """Refresh tokens are single-use; a replay revokes every session."""

    def _login(self, client, test_user, test_password):
        response = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password,
        })
        assert response.status_code == 200, response.text
        return response.json()

    def test_replayed_refresh_token_revokes_all_sessions(
        self, client: TestClient, test_user: User, test_password: str, db: Session
    ):
        first = self._login(client, test_user, test_password)
        second = self._login(client, test_user, test_password)

        rotated = client.post(
            "/api/auth/refresh", json={"refresh_token": first["refresh_token"]}
        )
        assert rotated.status_code == 200

        replay = client.post(
            "/api/auth/refresh", json={"refresh_token": first["refresh_token"]}
        )
        assert replay.status_code == 401

        # Reuse means the token leaked: every session of the user is gone,
        # including the unrelated one and the freshly rotated one.
        active = db.query(UserSession).filter(
            UserSession.user_id == test_user.id, UserSession.revoked == False
        ).all()
        assert active == []

        for token in (second["refresh_token"], rotated.json()["refresh_token"]):
            assert client.post(
                "/api/auth/refresh", json={"refresh_token": token}
            ).status_code == 401

    def test_rotate_refresh_session_has_exactly_one_winner(self, tmp_path, test_user, db):
        """The conditional UPDATE decides, not a read-then-write race."""
        import threading
        from concurrent.futures import ThreadPoolExecutor

        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        from api import auth
        from db.database import Base

        token = auth.create_refresh_token(test_user.id, db)
        jti = auth.decode_token(token)["jti"]

        engine = create_engine(
            f"sqlite:///{tmp_path / 'rotate.db'}",
            connect_args={"timeout": 30},
        )
        Base.metadata.create_all(engine)
        SessionLocal = sessionmaker(bind=engine)

        seed = SessionLocal()
        try:
            seed.add(UserSession(
                id=jti,
                user_id=test_user.id,
                expires_at=datetime.utcnow() + timedelta(days=1),
                revoked=False,
            ))
            seed.commit()
        finally:
            seed.close()

        barrier = threading.Barrier(2)

        def attempt():
            session = SessionLocal()
            try:
                barrier.wait(timeout=10)
                return auth._rotate_refresh_session(session, jti, test_user.id)
            finally:
                session.close()

        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = [f.result(timeout=30) for f in [pool.submit(attempt), pool.submit(attempt)]]
        finally:
            engine.dispose()

        assert sorted(result is not None for result in results) == [False, True]

    def test_replay_revoke_cannot_race_the_minted_successor(self, tmp_path, test_user, db):
        """The loser's family revoke must never commit between the winner's
        CAS and the winner's mint.

        The after_commit hook runs the replay right after the CAS commits --
        the exact window the old code left open. The successor row must
        already exist there, so the family revoke catches it.
        """
        from sqlalchemy import create_engine, event as sa_event
        from sqlalchemy.orm import sessionmaker

        from api import auth
        from db.database import Base

        token = auth.create_refresh_token(test_user.id, db)
        jti = auth.decode_token(token)["jti"]

        engine = create_engine(
            f"sqlite:///{tmp_path / 'interleave.db'}",
            connect_args={"timeout": 30},
        )
        Base.metadata.create_all(engine)
        SessionLocal = sessionmaker(bind=engine)

        seed = SessionLocal()
        try:
            seed.add(UserSession(
                id=jti,
                user_id=test_user.id,
                expires_at=datetime.utcnow() + timedelta(days=1),
                revoked=False,
            ))
            seed.commit()
        finally:
            seed.close()

        replay_result = {}
        armed = True

        @sa_event.listens_for(SessionLocal, "after_commit")
        def _replay_after_winner_cas(session):
            nonlocal armed
            if not armed:
                return
            armed = False
            replayer = SessionLocal()
            try:
                replay_result["value"] = auth._rotate_refresh_session(
                    replayer, jti, test_user.id
                )
            finally:
                replayer.close()

        winner = SessionLocal()
        try:
            result = auth._rotate_refresh_session(winner, jti, test_user.id)
        finally:
            winner.close()
        sa_event.remove(SessionLocal, "after_commit", _replay_after_winner_cas)

        assert replay_result["value"] is None
        assert result is not None
        # Old shape of the function: the endpoint minted after it returned.
        # Keep that path runnable so this test really fails without the fix.
        if not isinstance(result, str):
            late = SessionLocal()
            try:
                result = auth.create_refresh_token(test_user.id, late)
            finally:
                late.close()

        new_jti = auth.decode_token(result)["jti"]
        check = SessionLocal()
        try:
            row = check.query(UserSession).filter(UserSession.id == new_jti).one()
            # The replay revoked the family; the successor must not survive.
            assert row.revoked is True
        finally:
            check.close()
            engine.dispose()


class TestLoginThrottle:
    def test_failed_logins_lock_the_account_and_the_ip(
        self, client: TestClient, test_user: User, monkeypatch
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 3)

        for _ in range(3):
            response = client.post("/api/auth/login", json={
                "email": test_user.email,
                "password": "wrong-password",
            })
            assert response.status_code == 401

        locked = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": "wrong-password",
        })
        assert locked.status_code == 429
        assert int(locked.headers["Retry-After"]) > 0

        # Same client IP, different account: still locked.
        other = client.post("/api/auth/login", json={
            "email": "someone-else@example.com",
            "password": "wrong-password",
        })
        assert other.status_code == 429

    def test_success_clears_the_account_failures(
        self, client: TestClient, test_user: User, test_password: str, monkeypatch
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 50)
        for _ in range(2):
            assert client.post("/api/auth/login", json={
                "email": test_user.email, "password": "wrong-password",
            }).status_code == 401

        assert client.post("/api/auth/login", json={
            "email": test_user.email, "password": test_password,
        }).status_code == 200
        assert ("account", test_user.email.lower()) not in auth._login_failures

    def test_parallel_logins_cannot_burst_past_the_limit(
        self, tmp_path, monkeypatch
    ):
        """The login slot is reserved atomically, like register and refresh.

        Eight simultaneous wrong-password logins with a limit of three must
        spend bcrypt only three times. Counting failures after the fact let
        every request pass the pre-check before any of them recorded one.
        """
        import threading
        from concurrent.futures import ThreadPoolExecutor

        from fastapi import HTTPException
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from starlette.requests import Request

        from api import auth
        from db.database import Base

        auth.reset_login_throttle()
        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 3)

        engine = create_engine(
            f"sqlite:///{tmp_path / 'login-burst.db'}",
            connect_args={"timeout": 30},
        )
        Base.metadata.create_all(engine)
        SessionLocal = sessionmaker(bind=engine)

        seed = SessionLocal()
        try:
            seed.add(User(
                email="burst@example.com", hashed_password="x", is_active=True
            ))
            seed.commit()
        finally:
            seed.close()

        workers, limit = 8, 3
        barrier = threading.Barrier(limit)
        counts_lock = threading.Lock()
        entered: list[int] = []
        statuses: list[int] = []

        def counted_verify(password, hashed):
            with counts_lock:
                entered.append(1)
            barrier.wait(timeout=5)
            return False

        monkeypatch.setattr(auth, "verify_password", counted_verify)

        def attempt():
            session = SessionLocal()
            try:
                try:
                    auth.login(
                        auth.UserLogin(email="burst@example.com", password="wrong"),
                        Request({
                            "type": "http",
                            "method": "POST",
                            "path": "/api/auth/login",
                            "headers": [],
                            "client": ("10.9.8.7", 1234),
                        }),
                        session,
                    )
                    status_code = 200
                except HTTPException as exc:
                    status_code = exc.status_code
                except Exception:
                    status_code = 500
            finally:
                session.close()
            with counts_lock:
                statuses.append(status_code)

        try:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                for future in [pool.submit(attempt) for _ in range(workers)]:
                    future.result(timeout=30)
        finally:
            engine.dispose()
            auth.reset_login_throttle()

        assert len(entered) == limit
        assert statuses.count(429) == workers - limit
        assert not auth._login_inflight


class TestAuthWriteThrottle:
    """Register and refresh reuse the login sliding window, in their own scopes.

    Both endpoints spend real work per call (bcrypt for register, a JWT decode
    plus session rotation for refresh), so they reserve a slot per request
    instead of counting failures like login.
    """

    @pytest.fixture
    def counted_hash(self, monkeypatch):
        """Spy on register's bcrypt call, hashing at cost 4 to keep tests fast."""
        from api import auth

        hashed: list[str] = []

        def counting_hash(password):
            hashed.append(password)
            return bcrypt.hashpw(
                password.encode("utf-8"), bcrypt.gensalt(rounds=4)
            ).decode("utf-8")

        monkeypatch.setattr(auth, "hash_password", counting_hash)
        return hashed

    @staticmethod
    def _register(client, email):
        return client.post("/api/auth/register", json={
            "email": email,
            "password": VALID_PASSWORD,
        })

    def test_rapid_registrations_hit_429_and_stop_hashing(
        self, client: TestClient, monkeypatch, counted_hash
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 3)

        for i in range(3):
            response = self._register(client, f"burst-{i}@example.com")
            assert response.status_code == 201, response.text
        assert len(counted_hash) == 3

        limited = self._register(client, "burst-extra@example.com")
        assert limited.status_code == 429
        assert int(limited.headers["Retry-After"]) > 0
        # Rejected before bcrypt: the CPU-exhaustion path is closed.
        assert len(counted_hash) == 3

    def test_register_limit_is_per_client_ip(
        self, client: TestClient, monkeypatch, counted_hash
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 2)
        current = {"ip": "198.51.100.1"}
        monkeypatch.setattr(auth, "_client_ip", lambda request: current["ip"])

        for i in range(2):
            assert self._register(client, f"ip-a-{i}@example.com").status_code == 201
        assert self._register(client, "ip-a-extra@example.com").status_code == 429

        current["ip"] = "198.51.100.2"
        assert self._register(client, "ip-b-0@example.com").status_code == 201

    def test_register_lockout_does_not_lock_login_or_refresh(
        self, client: TestClient, test_user: User, test_password: str,
        monkeypatch, counted_hash
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 2)
        for i in range(2):
            assert self._register(client, f"scope-{i}@example.com").status_code == 201
        assert self._register(client, "scope-extra@example.com").status_code == 429

        login = client.post("/api/auth/login", json={
            "email": test_user.email,
            "password": test_password,
        })
        assert login.status_code == 200, login.text

        refreshed = client.post("/api/auth/refresh", json={
            "refresh_token": login.json()["refresh_token"],
        })
        assert refreshed.status_code == 200, refreshed.text

    def test_rapid_refreshes_hit_429_before_rotation(
        self, client: TestClient, db: Session, test_user: User, monkeypatch
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 3)
        rotated: list[str] = []
        real_rotate = auth._rotate_refresh_session

        def counting_rotate(session, jti, user_id):
            rotated.append(jti)
            return real_rotate(session, jti, user_id)

        monkeypatch.setattr(auth, "_rotate_refresh_session", counting_rotate)

        for _ in range(3):
            token = auth.create_refresh_token(test_user.id, db)
            response = client.post("/api/auth/refresh", json={"refresh_token": token})
            assert response.status_code == 200, response.text
        assert len(rotated) == 3

        extra = auth.create_refresh_token(test_user.id, db)
        limited = client.post("/api/auth/refresh", json={"refresh_token": extra})
        assert limited.status_code == 429
        assert int(limited.headers["Retry-After"]) > 0
        # Rejected before the session is consumed.
        assert len(rotated) == 3

    def test_refresh_limit_is_per_client_ip(
        self, client: TestClient, db: Session, test_user: User, monkeypatch
    ):
        from api import auth

        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 2)
        current = {"ip": "203.0.113.1"}
        monkeypatch.setattr(auth, "_client_ip", lambda request: current["ip"])

        for _ in range(2):
            token = auth.create_refresh_token(test_user.id, db)
            assert client.post(
                "/api/auth/refresh", json={"refresh_token": token}
            ).status_code == 200

        token = auth.create_refresh_token(test_user.id, db)
        assert client.post(
            "/api/auth/refresh", json={"refresh_token": token}
        ).status_code == 429

        current["ip"] = "203.0.113.2"
        token = auth.create_refresh_token(test_user.id, db)
        assert client.post(
            "/api/auth/refresh", json={"refresh_token": token}
        ).status_code == 200


class TestClientIpTrust:
    """X-Forwarded-For only counts when the socket peer is a trusted proxy."""

    @staticmethod
    def _request(peer: str, forwarded: Optional[str] = None):
        from types import SimpleNamespace

        headers = {}
        if forwarded is not None:
            headers["x-forwarded-for"] = forwarded
        return SimpleNamespace(
            client=SimpleNamespace(host=peer),
            headers=headers,
        )

    def test_forwarded_for_is_ignored_from_an_untrusted_peer(self, monkeypatch):
        from api import auth

        monkeypatch.setattr(auth.config, "TRUSTED_PROXY_IPS", [])
        request = self._request("198.51.100.7", "203.0.113.9")
        assert auth._client_ip(request) == "198.51.100.7"

    def test_forwarded_for_is_used_from_a_trusted_proxy(self, monkeypatch):
        from api import auth

        monkeypatch.setattr(auth.config, "TRUSTED_PROXY_IPS", ["127.0.0.1"])
        request = self._request("127.0.0.1", "203.0.113.9")
        assert auth._client_ip(request) == "203.0.113.9"

    def test_forwarded_chain_is_walked_right_to_left_past_trusted_proxies(self, monkeypatch):
        from api import auth

        monkeypatch.setattr(auth.config, "TRUSTED_PROXY_IPS", ["127.0.0.1", "10.0.0.0/8"])
        # The leftmost hop is client-supplied; the rightmost untrusted hop is
        # the address our proxy actually saw.
        request = self._request("127.0.0.1", "6.6.6.6, 203.0.113.9, 10.0.0.5")
        assert auth._client_ip(request) == "203.0.113.9"

    def test_spoofed_header_cannot_fill_a_third_party_bucket(
        self, client: TestClient, test_user: User, monkeypatch
    ):
        from api import auth

        auth.reset_login_throttle()
        monkeypatch.setattr(auth, "LOGIN_MAX_ATTEMPTS", 3)
        monkeypatch.setattr(auth.config, "TRUSTED_PROXY_IPS", [])
        try:
            for _ in range(3):
                response = client.post(
                    "/api/auth/login",
                    json={"email": test_user.email, "password": "wrong-password"},
                    headers={"X-Forwarded-For": "203.0.113.9"},
                )
                assert response.status_code == 401

            # The spoofed address got no failures; the real peer got them all.
            assert ("ip", "203.0.113.9") not in auth._login_failures
            assert ("ip", "testclient") in auth._login_failures
        finally:
            auth.reset_login_throttle()


class TestPasswordPolicy:
    def test_short_password_is_rejected(self, client: TestClient):
        response = client.post("/api/auth/register", json={
            "email": "short-password@example.com",
            "password": "short",
        })
        assert response.status_code == 422

    def test_password_over_bcrypt_limit_is_rejected(self, client: TestClient):
        response = client.post("/api/auth/register", json={
            "email": "long-password@example.com",
            "password": "A" * 73,
        })
        assert response.status_code == 422

    def test_minimum_length_password_is_accepted(self, client: TestClient):
        response = client.post("/api/auth/register", json={
            "email": "minimum-password@example.com",
            "password": "A" * 8,
        })
        assert response.status_code == 201, response.text


class TestLoginEnumeration:
    def test_unknown_user_still_runs_a_bcrypt_comparison(self, client: TestClient, monkeypatch):
        from api import auth

        seen = []
        real = auth.verify_password

        def recording(password, hashed):
            seen.append(hashed)
            return real(password, hashed)

        monkeypatch.setattr(auth, "verify_password", recording)

        response = client.post("/api/auth/login", json={
            "email": "ghost@example.com",
            "password": "whatever-password",
        })
        assert response.status_code == 401
        assert seen == [auth._DUMMY_PASSWORD_HASH]


class TestAuthEmailNormalisation:
    """Email is one account regardless of case, on write and on lookup."""

    def test_register_stores_lowercased_email(self, client: TestClient, db: Session):
        response = client.post("/api/auth/register", json={
            "email": "Mixed.Case@Example.COM",
            "password": VALID_PASSWORD,
        })
        assert response.status_code == 201, response.text

        user = db.query(User).filter(User.email == "mixed.case@example.com").first()
        assert user is not None
        assert user.display_name == "mixed.case"

    def test_register_duplicate_is_case_insensitive(self, client: TestClient):
        first = client.post("/api/auth/register", json={
            "email": "Dup.Case@Example.com",
            "password": VALID_PASSWORD,
        })
        assert first.status_code == 201, first.text

        second = client.post("/api/auth/register", json={
            "email": "dup.case@example.com",
            "password": VALID_PASSWORD,
        })
        assert second.status_code == 400

    def test_login_is_case_insensitive(self, client: TestClient):
        registered = client.post("/api/auth/register", json={
            "email": "Login.Case@Example.com",
            "password": VALID_PASSWORD,
        })
        assert registered.status_code == 201, registered.text

        for email in ("login.case@example.com", "LOGIN.CASE@EXAMPLE.COM"):
            response = client.post("/api/auth/login", json={
                "email": email,
                "password": VALID_PASSWORD,
            })
            assert response.status_code == 200, (email, response.text)


class TestAuthRegisterCommit:
    def test_register_commit_goes_through_sqlite_lock_retry(
        self, client: TestClient, monkeypatch
    ):
        import db.database as database

        seen_sessions = []
        real = database.retry_on_sqlite_lock

        def recording(fn, *, session=None, **kwargs):
            seen_sessions.append(session)
            return real(fn, session=session, **kwargs)

        monkeypatch.setattr(database, "retry_on_sqlite_lock", recording)

        response = client.post("/api/auth/register", json={
            "email": "retry-register@example.com",
            "password": VALID_PASSWORD,
        })
        assert response.status_code == 201, response.text
        assert seen_sessions and seen_sessions[0] is not None

    def test_register_unique_race_is_400_not_500(self, client: TestClient, monkeypatch):
        from sqlalchemy.exc import IntegrityError

        import db.database as database

        def losing_insert(fn, *, session=None, **kwargs):
            raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed: users.email"))

        monkeypatch.setattr(database, "retry_on_sqlite_lock", losing_insert)

        response = client.post("/api/auth/register", json={
            "email": "race-register@example.com",
            "password": VALID_PASSWORD,
        })
        assert response.status_code == 400
        assert response.json()["detail"] == "Registration failed"


class TestAuthSessionPruning:
    def test_login_prunes_expired_sessions_but_keeps_live_ones(
        self, client: TestClient, db: Session
    ):
        registered = client.post("/api/auth/register", json={
            "email": "prune@example.com",
            "password": VALID_PASSWORD,
        })
        assert registered.status_code == 201, registered.text
        user = db.query(User).filter(User.email == "prune@example.com").one()

        expired = UserSession(
            id="expired-session",
            user_id=user.id,
            expires_at=datetime.utcnow() - timedelta(days=1),
        )
        live = UserSession(
            id="live-session",
            user_id=user.id,
            expires_at=datetime.utcnow() + timedelta(days=1),
        )
        db.add_all([expired, live])
        db.commit()

        response = client.post("/api/auth/login", json={
            "email": "prune@example.com",
            "password": VALID_PASSWORD,
        })
        assert response.status_code == 200, response.text

        remaining = {row.id for row in db.query(UserSession).filter(UserSession.user_id == user.id)}
        assert "expired-session" not in remaining
        assert "live-session" in remaining
