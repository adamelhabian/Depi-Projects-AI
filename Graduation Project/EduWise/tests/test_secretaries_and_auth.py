"""Tests for teacher registration, login, and secretary management endpoints."""

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database.base import Base
import app.models  # noqa: F401
from app.database.session import get_db
from src.main import app


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


def _login(client: TestClient, email: str, password: str) -> str:
    res = client.post("/auth/login", data={"username": email, "password": password})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def test_teacher_register_and_secretary_lifecycle(client: TestClient):
    reg = client.post(
        "/teachers/register",
        json={
            "full_name": "Youssef Teacher",
            "email": "youssef.teacher@example.com",
            "password": "Password123!",
            "specialization": "Physics",
        },
    )
    assert reg.status_code == 201, reg.text
    teacher = reg.json()
    assert teacher["role"] == "TEACHER"
    assert teacher["specialization"] == "Physics"

    # Duplicate email returns 409
    dup = client.post(
        "/teachers/register",
        json={
            "full_name": "Other",
            "email": "youssef.teacher@example.com",
            "password": "Password123!",
        },
    )
    assert dup.status_code == 409

    teacher_token = _login(client, "youssef.teacher@example.com", "Password123!")
    teacher_headers = {"Authorization": f"Bearer {teacher_token}"}

    me = client.get("/auth/me", headers=teacher_headers)
    assert me.status_code == 200
    assert me.json()["specialization"] == "Physics"

    # Create secretary
    sec_res = client.post(
        "/secretaries/",
        headers=teacher_headers,
        json={
            "full_name": "Sara Secretary",
            "email": "sara.sec@example.com",
            "password": "Password123!",
        },
    )
    assert sec_res.status_code == 201, sec_res.text
    sec = sec_res.json()
    assert sec["permissions"] == {}
    sec_id = sec["id"]

    # List & get single secretary
    listed = client.get("/secretaries/", headers=teacher_headers)
    assert listed.status_code == 200
    assert len(listed.json()) == 1
    detail = client.get(f"/secretaries/{sec_id}", headers=teacher_headers)
    assert detail.status_code == 200
    assert detail.json()["email"] == "sara.sec@example.com"

    # Update permissions
    perm_res = client.patch(
        f"/secretaries/{sec_id}/permissions",
        headers=teacher_headers,
        json={"permissions": {"students": True, "payments": True, "attendance": False}},
    )
    assert perm_res.status_code == 200, perm_res.text
    assert perm_res.json()["permissions"] == {"students": True, "payments": True, "attendance": False}

    # Secretary logs in and sees permissions in /auth/me and /secretaries/me
    sec_token = _login(client, "sara.sec@example.com", "Password123!")
    sec_headers = {"Authorization": f"Bearer {sec_token}"}
    sec_me = client.get("/auth/me", headers=sec_headers)
    assert sec_me.status_code == 200
    assert sec_me.json()["permissions"] == {"students": True, "payments": True, "attendance": False}
    sec_profile = client.get("/secretaries/me", headers=sec_headers)
    assert sec_profile.status_code == 200
    assert sec_profile.json()["permissions"] == {"students": True, "payments": True, "attendance": False}

    # Deactivate secretary blocks login
    status_res = client.patch(
        f"/secretaries/{sec_id}/status",
        headers=teacher_headers,
        json={"is_active": False},
    )
    assert status_res.status_code == 200
    assert status_res.json()["is_active"] is False
    blocked = client.post("/auth/login", data={"username": "sara.sec@example.com", "password": "Password123!"})
    assert blocked.status_code == 401
