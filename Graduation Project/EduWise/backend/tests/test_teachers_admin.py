import uuid

from support import PASSWORD, create_secretary, expect, login, unique_email


def test_r10_registration_creates_an_inactive_teacher_profile(client, admin):
    email = unique_email("teacher")
    body = expect(client.post("/teachers/register", json={
        "full_name": "  Mona Teacher  ", "email": email.upper(), "password": PASSWORD,
        "specialization": "Chemistry",
    }), 201)
    assert body["email"] == email and body["full_name"] == "Mona Teacher"
    assert body["role"] == "TEACHER" and body["specialization"] == "Chemistry"
    assert body["is_active"] is False
    expect(client.post("/auth/login", data={"username": email, "password": PASSWORD}), 401)
    expect(client.post("/auth/login", json={"email": email, "password": PASSWORD}), 401)

    users = expect(client.get("/admin/users", headers=admin.headers), 200)
    account = next(user for user in users if user["id"] == body["id"])
    assert account["is_active"] is False
    activated = expect(client.patch(f"/admin/teachers/{body['id']}/activate", headers=admin.headers), 200)
    assert activated["is_active"] is True
    assert login(client, email, PASSWORD)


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
    expect(client.patch(f"/admin/teachers/{teacher.id}/deactivate", headers=teacher.headers), 403)
    expect(client.get("/admin/teachers/dashboards", headers=teacher.headers), 403)
    expect(client.get("/admin/users", headers=teacher.headers), 403)


def test_r10_admin_can_list_all_user_roles_without_password_hashes(client, admin, teacher):
    secretary = create_secretary(client, teacher)
    users = {user["id"]: user for user in expect(client.get("/admin/users", headers=admin.headers), 200)}
    for actor in (admin, teacher, secretary):
        user = users[actor.id]
        assert {"id", "email", "full_name", "is_active", "role"} == set(user)
        assert user["role"] == actor.role and user["is_active"] is True
    expect(client.get("/admin/users", headers=secretary.headers), 403)


def test_r10_admin_deactivation_blocks_teacher_login_and_existing_token(client, admin, teacher):
    path = f"/admin/teachers/{teacher.id}/deactivate"
    body = expect(client.patch(path, headers=admin.headers), 200)
    assert body["is_active"] is False
    assert expect(client.patch(path, headers=admin.headers), 200) == body
    expect(client.get("/auth/me", headers=teacher.headers), 401)
    expect(client.post("/auth/login", json={"email": teacher.email, "password": teacher.password}), 401)
    expect(client.patch(f"/admin/teachers/{admin.id}/deactivate", headers=admin.headers), 404)


def test_admin_sees_every_teacher_dashboard(client, admin, classroom):
    rows = expect(client.get("/admin/teachers/dashboards", headers=admin.headers), 200)
    row = next(r for r in rows if r["teacher"]["id"] == classroom.teacher.id)
    assert row["teacher"]["email"] == classroom.teacher.email
    assert row["dashboard"]["active_students"] == 1
    assert row["dashboard"]["active_study_groups"] == 1


def test_admin_cannot_use_teacher_scoped_modules(client, admin):
    response = client.get("/students/", headers=admin.headers)
    assert expect(response, 403)["detail"] == "Teacher or Secretary role required"
