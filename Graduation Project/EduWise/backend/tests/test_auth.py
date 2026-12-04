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


def test_r11_json_login_returns_the_same_bearer_token_shape(client, teacher):
    body = expect(client.post("/auth/login", json={"email": teacher.email.upper(), "password": teacher.password}), 200)
    assert body["token_type"] == "bearer"
    assert expect(client.get("/auth/me", headers=bearer(body["access_token"])), 200)["id"] == teacher.id
    wrong = client.post("/auth/login", json={"email": teacher.email, "password": "wrong"})
    expect(wrong, 401)
    assert wrong.headers["www-authenticate"] == "Bearer"


def test_r11_malformed_json_and_validation_errors_never_echo_credentials(client):
    sensitive_value = "login-validation-sentinel"
    missing_email = client.post("/auth/login", json={"password": sensitive_value})
    assert expect(missing_email, 422)["detail"][0]["loc"] == ["body", "email"]
    assert sensitive_value not in missing_email.text
    non_object = client.post("/auth/login", json=[sensitive_value])
    expect(non_object, 422)
    assert sensitive_value not in non_object.text
    malformed = client.post("/auth/login", content=f'{{"password":"{sensitive_value}"',
                            headers={"content-type": "application/json; charset=utf-8"})
    assert expect(malformed, 422)["detail"][0]["type"] == "json_invalid"
    assert sensitive_value not in malformed.text


def test_r11_multipart_form_login_still_works(client, teacher):
    body = expect(client.post("/auth/login", files={
        "username": (None, teacher.email), "password": (None, teacher.password),
    }), 200)
    assert expect(client.get("/auth/me", headers=bearer(body["access_token"])), 200)["id"] == teacher.id


def test_r11_openapi_documents_json_and_swagger_form_login(client):
    schema = expect(client.get("/openapi.json"), 200)
    content = schema["paths"]["/auth/login"]["post"]["requestBody"]["content"]
    assert {"email", "password"} == set(content["application/json"]["schema"]["required"])
    assert {"username", "password"} == set(content["application/x-www-form-urlencoded"]["schema"]["required"])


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
