"""Database errors that reach the request boundary become 409/422, never 500."""
import pytest
from fastapi import Depends

from support import expect, unique_email


@pytest.fixture
def raw_user_insert(app):
    """A throwaway route that writes a user straight to MySQL, skipping every service check."""
    from sqlalchemy.orm import Session

    from app.database.session import get_db
    from app.models.enums import UserRole
    from app.models.user import User

    def insert_user(email: str, full_name: str | None = None, db: Session = Depends(get_db)):
        db.add(User(full_name=full_name, email=email, password_hash="not-a-hash",
                    role=UserRole.TEACHER, is_active=False))
        db.commit()
        return {"inserted": email}

    app.add_api_route("/__tests__/users", insert_user, methods=["POST"])
    route = app.router.routes[-1]
    try:
        yield "/__tests__/users"
    finally:
        app.router.routes.remove(route)


def test_unique_violation_is_a_409(client, admin, raw_user_insert):
    response = client.post(raw_user_insert, params={"email": admin.email, "full_name": "Duplicate Admin"})
    assert expect(response, 409)["detail"] == "The request conflicts with existing data"
    # The failed transaction was rolled back and the pooled connection is reusable.
    expect(client.post(raw_user_insert, params={"email": unique_email("raw"), "full_name": "Fine"}), 200)


def test_not_null_violation_is_a_422(client, raw_user_insert):
    response = client.post(raw_user_insert, params={"email": unique_email("raw")})
    assert expect(response, 422)["detail"] == "A required field cannot be null"


def test_value_too_long_for_a_text_column_is_a_422(client, classroom):
    teacher = classroom.teacher
    response = client.put(f"/lesson-sessions/{classroom.session['id']}", headers=teacher.headers,
                          json={"topic": "x" * 70_000})  # TEXT holds 65,535 bytes
    assert expect(response, 422)["detail"] == "A value is too long or out of range for its field"
    sessions = expect(client.get(f"/lesson-sessions/groups/{classroom.group['id']}", headers=teacher.headers), 200)
    assert sessions[0]["topic"] is None


def test_integer_out_of_range_is_a_422(client, teacher):
    response = client.post("/study-groups/", headers=teacher.headers, json={
        "name": "Stadium", "grade_level": "12", "subject": "Physics", "max_students": 10**12,
    })
    expect(response, 422)
