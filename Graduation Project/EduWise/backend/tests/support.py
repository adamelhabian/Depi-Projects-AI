"""Helpers shared by the end-to-end tests (plain functions, no app imports)."""
from __future__ import annotations

import uuid
from dataclasses import dataclass

PASSWORD = "Passw0rd-for-tests"
ALLOWED_ORIGIN = "http://localhost:5173"  # the app under test gets CORS_ORIGINS=ALLOWED_ORIGIN


@dataclass
class Actor:
    id: str
    email: str
    password: str
    role: str
    token: str

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"}


@dataclass
class Classroom:
    teacher: Actor
    student: dict
    group: dict
    session: dict


def expect(response, status_code: int):
    """Assert the status code and return the decoded JSON body (None if not JSON)."""
    assert response.status_code == status_code, (
        f"{response.request.method} {response.request.url.path} -> {response.status_code} "
        f"(expected {status_code}): {response.text}"
    )
    is_json = response.headers.get("content-type", "").startswith("application/json")
    return response.json() if response.content and is_json else None


def unique_email(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}@example.com"


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def login(client, email: str, password: str) -> str:
    """Form login, as Swagger sends it."""
    response = client.post("/auth/login", data={"username": email, "password": password})
    return expect(response, 200)["access_token"]


def register_teacher(client, admin: Actor, *, specialization: str = "Physics") -> Actor:
    """Self-register a teacher, have the admin activate it and log in."""
    email = unique_email("teacher")
    body = expect(client.post("/teachers/register", json={
        "full_name": "Test Teacher", "email": email, "password": PASSWORD,
        "specialization": specialization,
    }), 201)
    expect(client.patch(f"/admin/teachers/{body['id']}/activate", headers=admin.headers), 200)
    return Actor(id=body["id"], email=email, password=PASSWORD, role="TEACHER",
                 token=login(client, email, PASSWORD))


def create_secretary(client, teacher: Actor, permissions: list[str] | tuple[str, ...] = ()) -> Actor:
    email = unique_email("secretary")
    body = expect(client.post("/secretaries/", headers=teacher.headers, json={
        "full_name": "Test Secretary", "email": email, "password": PASSWORD,
    }), 201)
    if permissions:
        grant(client, teacher, body["id"], permissions)
    return Actor(id=body["id"], email=email, password=PASSWORD, role="SECRETARY",
                 token=login(client, email, PASSWORD))


def grant(client, teacher: Actor, secretary_id: str, permissions) -> dict:
    return expect(client.patch(
        f"/secretaries/{secretary_id}/permissions", headers=teacher.headers,
        json={"permissions": {key: True for key in permissions}},
    ), 200)


def create_student(client, actor: Actor, **fields) -> dict:
    payload = {"full_name": "Omar Ahmed", "phone": "01000000001", "school_grade": "Grade 12",
               "parent_name": "Ahmed Omar", "parent_phone": "01000000002", **fields}
    return expect(client.post("/students/", json=payload, headers=actor.headers), 201)


def create_group(client, actor: Actor, **fields) -> dict:
    payload = {"name": "Physics A", "grade_level": "Grade 12", "subject": "Physics",
               "max_students": 30, **fields}
    return expect(client.post("/study-groups/", json=payload, headers=actor.headers), 201)


def enroll(client, actor: Actor, group_id: str, student_id: str) -> dict:
    return expect(client.post(f"/study-groups/{group_id}/students/{student_id}", headers=actor.headers), 200)


def create_session(client, actor: Actor, group_id: str, **fields) -> dict:
    payload = {"title": "Newton's laws", "start_time": "2026-12-10T10:00:00Z",
               "end_time": "2026-12-10T12:00:00Z", **fields}
    return expect(client.post(f"/lesson-sessions/groups/{group_id}", json=payload, headers=actor.headers), 201)


def record_attendance(client, actor: Actor, session_id: str, student_id: str, **fields) -> dict:
    payload = {"student_id": student_id, **fields}
    return expect(client.post(f"/attendance/sessions/{session_id}", json=payload, headers=actor.headers), 201)


def create_policy(client, actor: Actor, **fields) -> dict:
    payload = {"name": "Monthly fee", "policy_type": "MONTHLY", "amount": "500.00", **fields}
    return expect(client.post("/fee-policies/", json=payload, headers=actor.headers), 201)


def create_payment(client, actor: Actor, student_id: str, **fields) -> dict:
    payload = {"student_id": student_id, "amount": "250.00", "payment_method": "CASH", **fields}
    return expect(client.post("/payments/", json=payload, headers=actor.headers), 201)


def create_homework(client, actor: Actor, group_id: str, **fields) -> dict:
    payload = {"title": "Sheet 1", "max_marks": "10", **fields}
    return expect(client.post(f"/homework/groups/{group_id}", json=payload, headers=actor.headers), 201)


def create_exam(client, actor: Actor, group_id: str, **fields) -> dict:
    payload = {"title": "Quiz 1", "exam_type": "QUIZ", "exam_date": "2026-12-15T09:00:00Z",
               "total_marks": "20", **fields}
    return expect(client.post(f"/exams/groups/{group_id}", json=payload, headers=actor.headers), 201)


def create_grade(client, actor: Actor, student_id: str, **fields) -> dict:
    payload = {"student_id": student_id, **fields}
    return expect(client.post("/grades/", json=payload, headers=actor.headers), 201)


def build_classroom(client, teacher: Actor) -> Classroom:
    student = create_student(client, teacher)
    group = create_group(client, teacher)
    enroll(client, teacher, group["id"], student["id"])
    session = create_session(client, teacher, group["id"])
    return Classroom(teacher=teacher, student=student, group=group, session=session)
