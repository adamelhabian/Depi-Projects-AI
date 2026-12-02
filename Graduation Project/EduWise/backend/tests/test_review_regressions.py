"""One regression test per failure in the backend-edu review (backend-edu-review.md).

Test names start with the review item they cover: r1 = CORS, r2 = 500 instead
of 422, r3 = time zones, r5-r11 = logic issues. Each of these failed against
backend-edu b1733d1.
"""
import pytest

from support import (
    ALLOWED_ORIGIN, create_exam, create_grade, create_group, create_homework, create_payment, create_policy,
    create_student, expect, record_attendance,
)


# r1: CORSMiddleware was imported but never added; preflight returned 405.

def test_r1_preflight_from_the_frontend_origin_is_allowed(client):
    response = client.options("/students/", headers={
        "Origin": ALLOWED_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
    })
    expect(response, 200)
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "authorization" in response.headers["access-control-allow-headers"].lower()


def test_r1_unknown_origins_get_no_cors_grant(client, teacher):
    preflight = client.options("/students/", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "POST",
    })
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers
    response = client.get("/students/", headers={**teacher.headers, "Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


def test_r1_actual_requests_carry_the_cors_headers(client, teacher):
    response = client.get("/students/", headers={**teacher.headers, "Origin": ALLOWED_ORIGIN})
    expect(response, 200)
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN


# r2: invalid input reached MySQL and came back as 500 instead of 422.

def test_r2_student_update_rejects_a_null_full_name(client, teacher):
    student = create_student(client, teacher)
    response = client.put(f"/students/{student['id']}", headers=teacher.headers, json={"full_name": None})
    assert expect(response, 422)["detail"][0]["loc"] == ["body", "full_name"]


def test_r2_student_update_rejects_a_phone_longer_than_its_column(client, teacher):
    student = create_student(client, teacher)
    response = client.put(f"/students/{student['id']}", headers=teacher.headers, json={"phone": "1" * 21})
    assert expect(response, 422)["detail"][0]["loc"] == ["body", "phone"]


def test_r2_group_update_rejects_a_null_name(client, teacher):
    group = create_group(client, teacher)
    expect(client.put(f"/study-groups/{group['id']}", headers=teacher.headers, json={"name": None}), 422)


def test_r2_session_update_rejects_a_null_start_time(client, classroom):
    response = client.put(f"/lesson-sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                          json={"start_time": None})
    expect(response, 422)


def test_r2_attendance_update_rejects_a_null_status(client, classroom):
    record = record_attendance(client, classroom.teacher, classroom.session["id"], classroom.student["id"])
    expect(client.put(f"/attendance/{record['id']}", headers=classroom.teacher.headers, json={"status": None}), 422)


def test_r2_exam_update_rejects_null_total_marks(client, classroom):
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    expect(client.put(f"/exams/{exam['id']}", headers=classroom.teacher.headers, json={"total_marks": None}), 422)


def test_r2_payment_amount_must_fit_numeric_10_2(client, teacher):
    student = create_student(client, teacher)
    for amount in ("123456789012", "100000000", "10.123"):
        response = client.post("/payments/", headers=teacher.headers,
                               json={"student_id": student["id"], "amount": amount, "payment_method": "CASH"})
        assert expect(response, 422)["detail"][0]["loc"] == ["body", "amount"], amount
    assert create_payment(client, teacher, student["id"], amount="99999999.99")["amount"] == "99999999.99"


# Every NOT NULL column behind a PUT body: an explicit null must be a 422.
NOT_NULL_UPDATE_FIELDS = [
    ("student", "full_name"), ("student", "is_active"),
    ("group", "name"), ("group", "grade_level"), ("group", "subject"), ("group", "max_students"),
    ("group", "is_active"),
    ("session", "title"), ("session", "start_time"), ("session", "end_time"), ("session", "status"),
    ("attendance", "status"),
    ("policy", "name"), ("policy", "policy_type"), ("policy", "amount"),
    ("homework", "title"), ("homework", "is_active"),
    ("exam", "title"), ("exam", "exam_type"), ("exam", "exam_date"), ("exam", "total_marks"),
    ("grade", "marks_obtained"),
]


def _update_path(client, classroom, kind):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    if kind == "student":
        return f"/students/{classroom.student['id']}"
    if kind == "group":
        return f"/study-groups/{group_id}"
    if kind == "session":
        return f"/lesson-sessions/{classroom.session['id']}"
    if kind == "attendance":
        record = record_attendance(client, teacher, classroom.session["id"], classroom.student["id"])
        return f"/attendance/{record['id']}"
    if kind == "policy":
        return f"/fee-policies/{create_policy(client, teacher)['id']}"
    if kind == "homework":
        return f"/homework/{create_homework(client, teacher, group_id)['id']}"
    exam = create_exam(client, teacher, group_id)
    if kind == "exam":
        return f"/exams/{exam['id']}"
    grade = create_grade(client, teacher, classroom.student["id"], exam_id=exam["id"], marks_obtained="5")
    return f"/grades/{grade['id']}"


@pytest.mark.parametrize(("kind", "field"), NOT_NULL_UPDATE_FIELDS)
def test_r2_explicit_null_for_a_not_null_column_is_422(client, classroom, kind, field):
    path = _update_path(client, classroom, kind)
    response = client.put(path, headers=classroom.teacher.headers, json={field: None})
    assert expect(response, 422)["detail"][0]["loc"] == ["body", field]


# Create limits are mirrored on update, and every String(n) column has a max_length.
TOO_LONG_ON_CREATE = [
    ("/study-groups/", {"name": "G", "grade_level": "12", "subject": "S", "max_students": 5}, "description", 501),
    ("/fee-policies/", {"name": "Fee", "policy_type": "MONTHLY", "amount": "1"}, "name", 101),
    ("/fee-policies/", {"name": "Fee", "policy_type": "MONTHLY", "amount": "1"}, "description", 501),
]


@pytest.mark.parametrize(("path", "body", "field", "length"), TOO_LONG_ON_CREATE)
def test_r2_over_long_strings_are_422_on_create(client, teacher, path, body, field, length):
    response = client.post(path, headers=teacher.headers, json={**body, field: "x" * length})
    assert expect(response, 422)["detail"][0]["loc"] == ["body", field]


def test_r2_over_long_strings_are_422_on_update_and_nested_creates(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    student_path, session_path = f"/students/{classroom.student['id']}", f"/lesson-sessions/{classroom.session['id']}"
    checks = [
        ("put", student_path, {"school_grade": "x" * 151}),
        ("put", student_path, {"parent_name": "x" * 151}),
        ("put", student_path, {"parent_phone": "1" * 21}),
        ("put", f"/study-groups/{group_id}", {"description": "x" * 501}),
        ("post", f"/lesson-sessions/groups/{group_id}",
         {"title": "x" * 151, "start_time": "2026-12-20T10:00:00Z", "end_time": "2026-12-20T11:00:00Z"}),
        ("put", session_path, {"title": "x" * 151}),
        ("post", f"/homework/groups/{group_id}", {"title": "x" * 151}),
        ("post", f"/exams/groups/{group_id}",
         {"title": "x" * 151, "exam_type": "QUIZ", "exam_date": "2026-12-20T10:00:00Z", "total_marks": "10"}),
        ("post", "/payments/",
         {"student_id": classroom.student["id"], "amount": "1", "payment_method": "CASH", "reference": "x" * 101}),
    ]
    for method, path, body in checks:
        expect(client.request(method, path, headers=teacher.headers, json=body), 422)


def test_r2_marks_must_fit_numeric_10_2(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    expect(client.post(f"/exams/groups/{group_id}", headers=teacher.headers, json={
        "title": "Huge", "exam_type": "FINAL", "exam_date": "2026-12-20T10:00:00Z", "total_marks": "123456789012",
    }), 422)
    homework = create_homework(client, teacher, group_id)
    expect(client.put(f"/homework/{homework['id']}", headers=teacher.headers, json={"max_marks": "1.005"}), 422)
    exam = create_exam(client, teacher, group_id)
    expect(client.post("/grades/", headers=teacher.headers, json={
        "student_id": classroom.student["id"], "exam_id": exam["id"], "marks_obtained": "1.234",
    }), 422)


def test_r2_fee_assignment_custom_amount_must_fit_numeric_10_2(client, teacher):
    policy, student = create_policy(client, teacher), create_student(client, teacher)
    response = client.post(f"/fee-policies/{policy['id']}/students/{student['id']}", headers=teacher.headers,
                           json={"custom_amount": "123456789012"})
    expect(response, 422)


# r6: HomeworkUpdate.max_marks had no gt=0, so -3 was accepted.

def test_r6_homework_update_rejects_non_positive_max_marks(client, classroom):
    homework = create_homework(client, classroom.teacher, classroom.group["id"])
    for value in ("-3", "0"):
        response = client.put(f"/homework/{homework['id']}", headers=classroom.teacher.headers,
                              json={"max_marks": value})
        assert expect(response, 422)["detail"][0]["loc"] == ["body", "max_marks"], value
