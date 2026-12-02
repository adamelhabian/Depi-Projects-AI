import os
import uuid
from datetime import datetime, timedelta, timezone

import jwt

from support import bearer, expect, login


def _token(claims: dict, key: str | None = None) -> str:
    return jwt.encode(claims, key or os.environ["SECRET_KEY"], algorithm="HS256")


def _claims(user_id: str, role: str, *, minutes: int = 30) -> dict:
    now = datetime.now(timezone.utc)
    return {"sub": user_id, "role": role, "type": "access", "iat": now, "exp": now + timedelta(minutes=minutes)}


def test_admin_logs_in_and_reads_own_profile(client, admin):
    profile = expect(client.get("/auth/me", headers=admin.headers), 200)
    assert profile["email"] == admin.email
    assert profile["role"] == "ADMIN" and profile["is_active"] is True


def test_login_rejects_a_wrong_password(client, teacher):
    response = client.post("/auth/login", data={"username": teacher.email, "password": "not-the-password"})
    assert expect(response, 401)["detail"] == "Incorrect email or password"


def test_login_rejects_an_unknown_email(client):
    response = client.post("/auth/login", data={"username": "nobody@example.com", "password": "whatever-123"})
    expect(response, 401)


def test_login_email_is_case_insensitive(client, teacher):
    token = login(client, teacher.email.upper(), teacher.password)
    assert expect(client.get("/auth/me", headers=bearer(token)), 200)["id"] == teacher.id


def test_missing_token_is_rejected(client):
    expect(client.get("/auth/me"), 401)


def test_malformed_token_is_rejected(client):
    expect(client.get("/auth/me", headers=bearer("not-a-jwt")), 401)


def test_expired_token_is_rejected(client, teacher):
    expect(client.get("/auth/me", headers=bearer(_token(_claims(teacher.id, "TEACHER", minutes=-1)))), 401)


def test_token_signed_with_another_key_is_rejected(client, teacher):
    forged = _token(_claims(teacher.id, "TEACHER"), key="x" * 64)
    expect(client.get("/auth/me", headers=bearer(forged)), 401)


def test_token_whose_role_claim_does_not_match_the_account_is_rejected(client, teacher):
    # Even a correctly signed token cannot promote a teacher to admin.
    elevated = _token(_claims(teacher.id, "ADMIN"))
    expect(client.get("/admin/teachers/dashboards", headers=bearer(elevated)), 401)


def test_token_for_a_deleted_or_unknown_user_is_rejected(client):
    expect(client.get("/auth/me", headers=bearer(_token(_claims(str(uuid.uuid4()), "TEACHER")))), 401)


def test_logout_is_client_side_only(client, teacher):
    expect(client.post("/auth/logout", headers=teacher.headers), 204)
    # Documented limitation: the bearer token stays valid until it expires.
    expect(client.get("/auth/me", headers=teacher.headers), 200)
