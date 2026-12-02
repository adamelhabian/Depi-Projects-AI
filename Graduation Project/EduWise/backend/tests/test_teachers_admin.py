import uuid

from support import PASSWORD, expect, unique_email


def test_registration_creates_a_teacher_profile(client):
    email = unique_email("teacher")
    body = expect(client.post("/teachers/register", json={
        "full_name": "  Mona Teacher  ", "email": email.upper(), "password": PASSWORD,
        "specialization": "Chemistry",
    }), 201)
    assert body["email"] == email and body["full_name"] == "Mona Teacher"
    assert body["role"] == "TEACHER" and body["specialization"] == "Chemistry"


def test_registering_an_existing_email_is_a_conflict(client, teacher):
    response = client.post("/teachers/register", json={
        "full_name": "Copy Cat", "email": teacher.email.upper(), "password": PASSWORD,
    })
    assert expect(response, 409)["detail"] == "Email is already registered"


def test_registration_validates_its_input(client):
    base = {"full_name": "Valid Name", "email": unique_email("teacher"), "password": PASSWORD}
    expect(client.post("/teachers/register", json={**base, "password": "short"}), 422)
    expect(client.post("/teachers/register", json={**base, "email": "not-an-email"}), 422)
    expect(client.post("/teachers/register", json={**base, "specialization": "x" * 101}), 422)
    expect(client.post("/teachers/register", json={**base, "full_name": "A"}), 422)


def test_teacher_profile_is_for_teachers_only(client, teacher, admin):
    profile = expect(client.get("/teachers/me", headers=teacher.headers), 200)
    assert profile["id"] == teacher.id and profile["specialization"] == "Physics"
    expect(client.get("/teachers/me", headers=admin.headers), 403)


def test_admin_activates_a_teacher(client, admin, teacher):
    body = expect(client.patch(f"/admin/teachers/{teacher.id}/activate", headers=admin.headers), 200)
    assert body["id"] == teacher.id and body["is_active"] is True


def test_activating_an_unknown_teacher_is_not_found(client, admin):
    expect(client.patch(f"/admin/teachers/{uuid.uuid4()}/activate", headers=admin.headers), 404)


def test_admin_endpoints_reject_teachers(client, teacher):
    expect(client.patch(f"/admin/teachers/{teacher.id}/activate", headers=teacher.headers), 403)
    expect(client.get("/admin/teachers/dashboards", headers=teacher.headers), 403)


def test_admin_sees_every_teacher_dashboard(client, admin, classroom):
    rows = expect(client.get("/admin/teachers/dashboards", headers=admin.headers), 200)
    row = next(r for r in rows if r["teacher"]["id"] == classroom.teacher.id)
    assert row["teacher"]["email"] == classroom.teacher.email
    assert row["dashboard"]["active_students"] == 1
    assert row["dashboard"]["active_study_groups"] == 1


def test_admin_cannot_use_teacher_scoped_modules(client, admin):
    response = client.get("/students/", headers=admin.headers)
    assert expect(response, 403)["detail"] == "Teacher or Secretary role required"
