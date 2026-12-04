from support import PASSWORD, bearer, create_secretary, create_student, expect, grant, login, unique_email


def test_teacher_creates_a_secretary(client, teacher):
    email = unique_email("secretary")
    body = expect(client.post("/secretaries/", headers=teacher.headers, json={
        "full_name": "Sara Secretary", "email": email, "password": PASSWORD,
    }), 201)
    assert body["teacher_id"] == teacher.id and body["role"] == "SECRETARY" and body["is_active"] is True


def test_secretary_email_must_be_unique(client, teacher):
    secretary = create_secretary(client, teacher)
    response = client.post("/secretaries/", headers=teacher.headers, json={
        "full_name": "Second Sara", "email": secretary.email, "password": PASSWORD,
    })
    expect(response, 409)


def test_teacher_lists_only_own_secretaries(client, teacher, other_teacher):
    mine = create_secretary(client, teacher)
    theirs = create_secretary(client, other_teacher)
    ids = {s["id"] for s in expect(client.get("/secretaries/", headers=teacher.headers), 200)}
    assert mine.id in ids and theirs.id not in ids


def test_secretary_has_no_module_access_by_default(client, teacher):
    secretary = create_secretary(client, teacher)
    response = client.get("/students/", headers=secretary.headers)
    assert expect(response, 403)["detail"] == "Secretary permission required: students"


def test_permission_opens_only_the_granted_module(client, teacher):
    secretary = create_secretary(client, teacher, ["students"])
    expect(client.get("/students/", headers=secretary.headers), 200)
    expect(client.get("/payments/", headers=secretary.headers), 403)
    expect(client.get("/study-groups/", headers=secretary.headers), 403)


def test_secretary_works_inside_the_teacher_scope(client, teacher, other_teacher):
    secretary = create_secretary(client, teacher, ["students"])
    student = create_student(client, secretary, full_name="Added By Secretary")
    teacher_ids = {s["id"] for s in expect(client.get("/students/", headers=teacher.headers), 200)}
    other_ids = {s["id"] for s in expect(client.get("/students/", headers=other_teacher.headers), 200)}
    assert student["id"] in teacher_ids and student["id"] not in other_ids


def test_unknown_permission_keys_are_rejected(client, teacher):
    secretary = create_secretary(client, teacher)
    response = client.patch(f"/secretaries/{secretary.id}/permissions", headers=teacher.headers,
                            json={"permissions": {"admin": True}})
    expect(response, 422)


def test_teacher_cannot_manage_another_teachers_secretary(client, teacher, other_teacher):
    secretary = create_secretary(client, teacher)
    expect(client.patch(f"/secretaries/{secretary.id}/permissions", headers=other_teacher.headers,
                        json={"permissions": {"students": True}}), 404)
    expect(client.patch(f"/secretaries/{secretary.id}/status", headers=other_teacher.headers,
                        json={"is_active": False}), 404)


def test_deactivated_secretary_token_stops_working_immediately(client, teacher):
    secretary = create_secretary(client, teacher, ["students"])
    body = expect(client.patch(f"/secretaries/{secretary.id}/status", headers=teacher.headers,
                               json={"is_active": False}), 200)
    assert body["is_active"] is False
    expect(client.get("/auth/me", headers=secretary.headers), 401)
    expect(client.get("/students/", headers=secretary.headers), 401)

    expect(client.patch(f"/secretaries/{secretary.id}/status", headers=teacher.headers,
                        json={"is_active": True}), 200)
    token = login(client, secretary.email, secretary.password)
    expect(client.get("/students/", headers=bearer(token)), 200)


def test_secretary_cannot_manage_secretaries_or_read_the_teacher_dashboard(client, teacher):
    secretary = create_secretary(client, teacher, ["students", "payments", "attendance"])
    expect(client.post("/secretaries/", headers=secretary.headers, json={
        "full_name": "Nested Secretary", "email": unique_email("secretary"), "password": PASSWORD,
    }), 403)
    expect(client.get("/dashboard/teacher", headers=secretary.headers), 403)


def test_permission_changes_apply_to_existing_tokens(client, teacher):
    secretary = create_secretary(client, teacher, ["students"])
    expect(client.get("/students/", headers=secretary.headers), 200)
    grant(client, teacher, secretary.id, [])  # replace with an empty permission set
    expect(client.get("/students/", headers=secretary.headers), 403)
