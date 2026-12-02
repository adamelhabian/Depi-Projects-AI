"""One regression test per failure in the backend-edu review (backend-edu-review.md).

Test names start with the review item they cover: r1 = CORS, r2 = 500 instead
of 422, r3 = time zones, r5-r11 = logic issues. Each of these failed against
backend-edu b1733d1.
"""
import re

import pytest

from support import (
    ALLOWED_ORIGIN, create_exam, create_grade, create_group, create_homework, create_payment, create_policy,
    create_secretary, create_session, create_student, expect, grant, record_attendance,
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


# r3: MySQL DATETIME keeps no offset. An aware end_time crashed the end > start
# comparison (500), and 10:00+02:00 was stored and returned as 10:00.

UTC_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")


def test_r3_session_update_with_a_utc_end_time_works(client, classroom):
    response = client.put(f"/lesson-sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                          json={"end_time": "2026-12-10T13:00:00Z"})
    body = expect(response, 200)
    assert body["start_time"] == "2026-12-10T10:00:00Z" and body["end_time"] == "2026-12-10T13:00:00Z"


def test_r3_offsets_are_converted_to_utc_instead_of_dropped(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    created = create_session(client, teacher, group_id, start_time="2026-12-12T10:00:00+02:00",
                             end_time="2026-12-12T11:30:00+02:00")
    assert created["start_time"] == "2026-12-12T08:00:00Z" and created["end_time"] == "2026-12-12T09:30:00Z"
    listed = expect(client.get(f"/lesson-sessions/groups/{group_id}", headers=teacher.headers), 200)
    stored = next(s for s in listed if s["id"] == created["id"])
    assert stored["start_time"] == "2026-12-12T08:00:00Z" and stored["end_time"] == "2026-12-12T09:30:00Z"
    updated = expect(client.put(f"/lesson-sessions/{created['id']}", headers=teacher.headers,
                                json={"start_time": "2026-12-12T09:00:00+02:00"}), 200)
    assert updated["start_time"] == "2026-12-12T07:00:00Z"


def test_r3_input_without_an_offset_is_taken_as_utc(client, classroom):
    created = create_session(client, classroom.teacher, classroom.group["id"],
                             start_time="2026-12-13T10:00:00", end_time="2026-12-13T11:00:00")
    assert created["start_time"] == "2026-12-13T10:00:00Z" and created["end_time"] == "2026-12-13T11:00:00Z"


def test_r3_end_after_start_is_checked_in_utc(client, classroom):
    # The session runs 10:00Z-12:00Z; 11:00+02:00 is 09:00Z, before the start.
    response = client.put(f"/lesson-sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                          json={"end_time": "2026-12-10T11:00:00+02:00"})
    expect(response, 422)


def test_r3_every_datetime_in_responses_is_utc_with_z(client, classroom):
    teacher, group_id, student_id = classroom.teacher, classroom.group["id"], classroom.student["id"]
    record = record_attendance(client, teacher, classroom.session["id"], student_id)
    payment = create_payment(client, teacher, student_id)
    homework = create_homework(client, teacher, group_id, due_date="2026-12-20T18:00:00+02:00")
    exam = create_exam(client, teacher, group_id, exam_date="2026-12-21T09:00:00+02:00")
    assignment = expect(client.post(f"/fee-policies/{create_policy(client, teacher)['id']}/students/{student_id}",
                                    headers=teacher.headers, json={}), 201)
    assert homework["due_date"] == "2026-12-20T16:00:00Z" and exam["exam_date"] == "2026-12-21T07:00:00Z"
    for value in (record["recorded_at"], payment["recorded_at"], payment["paid_at"], homework["assigned_at"],
                  assignment["assigned_at"]):
        assert UTC_ISO.match(value), value

    homework = expect(client.put(f"/homework/{homework['id']}", headers=teacher.headers,
                                 json={"due_date": "2026-12-20T20:00:00+03:00"}), 200)
    exam = expect(client.put(f"/exams/{exam['id']}", headers=teacher.headers,
                             json={"exam_date": "2026-12-22T09:00:00-05:00"}), 200)
    assert homework["due_date"] == "2026-12-20T17:00:00Z" and exam["exam_date"] == "2026-12-22T14:00:00Z"
    listed = expect(client.get("/exams/", headers=teacher.headers, params={"group_id": group_id}), 200)
    assert listed[0]["exam_date"] == "2026-12-22T14:00:00Z"


# r5: A pending payment could be created but could never be confirmed.


def test_r5_confirmation_sets_paid_at_and_retries_return_the_same_payment(client, teacher):
    student = create_student(client, teacher)
    pending = create_payment(client, teacher, student["id"], status="PENDING", reference="receipt-1")
    path = f"/payments/{pending['id']}"
    assert pending["paid_at"] is None
    confirmed = expect(client.patch(path, headers=teacher.headers, json={"status": "PAID"}), 200)

    assert confirmed["status"] == "PAID"
    assert UTC_ISO.fullmatch(confirmed["paid_at"])
    assert confirmed == {**pending, "status": "PAID", "paid_at": confirmed["paid_at"]}
    assert expect(client.get(path, headers=teacher.headers), 200) == confirmed
    assert expect(client.patch(path, headers=teacher.headers), 200) == confirmed
    dashboard = expect(client.get("/dashboard/teacher", headers=teacher.headers), 200)
    assert dashboard["total_paid_amount"] == pending["amount"]


def test_r5_confirmation_refuses_other_status_changes(client, teacher):
    student = create_student(client, teacher)
    cancelled = create_payment(client, teacher, student["id"], status="CANCELLED")
    expect(client.patch(f"/payments/{cancelled['id']}", headers=teacher.headers), 409)
    pending = create_payment(client, teacher, student["id"], status="PENDING")
    path = f"/payments/{pending['id']}"
    expect(client.patch(path, headers=teacher.headers, json={"status": "CANCELLED"}), 422)
    assert expect(client.get(path, headers=teacher.headers), 200) == pending


def test_r5_confirmation_requires_payment_permissions_and_teacher_scope(client, teacher, other_teacher):
    student = create_student(client, teacher)
    pending = create_payment(client, teacher, student["id"], status="PENDING")
    path = f"/payments/{pending['id']}"
    expect(client.patch(path, headers=other_teacher.headers), 404)
    secretary = create_secretary(client, teacher)
    expect(client.patch(path, headers=secretary.headers), 403)
    grant(client, teacher, secretary.id, ["payments"])
    confirmed = expect(client.patch(path, headers=secretary.headers), 200)
    assert confirmed["status"] == "PAID" and confirmed["recorded_by"] == teacher.id


# r6: HomeworkUpdate.max_marks had no gt=0, so -3 was accepted.

def test_r6_homework_update_rejects_non_positive_max_marks(client, classroom):
    homework = create_homework(client, classroom.teacher, classroom.group["id"])
    for value in ("-3", "0"):
        response = client.put(f"/homework/{homework['id']}", headers=classroom.teacher.headers,
                              json={"max_marks": value})
        assert expect(response, 422)["detail"][0]["loc"] == ["body", "max_marks"], value


# r7: Lowering a maximum below an earned grade made the assessment inconsistent.


@pytest.mark.parametrize(("kind", "maximum_field", "link_field"), [
    ("exams", "total_marks", "exam_id"),
    ("homework", "max_marks", "homework_id"),
])
def test_r7_maximum_cannot_drop_below_recorded_marks(client, classroom, kind, maximum_field, link_field):
    teacher, group_id, student_id = classroom.teacher, classroom.group["id"], classroom.student["id"]
    create_assessment = create_exam if kind == "exams" else create_homework
    assessment = create_assessment(client, teacher, group_id)
    grade = create_grade(client, teacher, student_id, **{link_field: assessment["id"]}, marks_obtained="8")
    path = f"/{kind}/{assessment['id']}"

    expect(client.put(path, headers=teacher.headers, json={maximum_field: "7.99"}), 422)
    stored = expect(client.get(f"/{kind}/", headers=teacher.headers), 200)
    assert stored == [assessment]
    updated = expect(client.put(path, headers=teacher.headers, json={maximum_field: "8"}), 200)
    assert updated[maximum_field] == "8.00"
    expect(client.put(f"/grades/{grade['id']}", headers=teacher.headers, json={"marks_obtained": "8.01"}), 422)
    assert expect(client.get("/grades/", headers=teacher.headers), 200) == [grade]


def test_r7_homework_can_remove_its_ceiling_but_cannot_add_one_below_a_grade(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    homework = create_homework(client, teacher, group_id)
    path = f"/homework/{homework['id']}"
    create_grade(client, teacher, classroom.student["id"], homework_id=homework["id"], marks_obtained="8")
    unlimited = expect(client.put(path, headers=teacher.headers, json={"max_marks": None}), 200)
    assert unlimited["max_marks"] is None
    expect(client.put(path, headers=teacher.headers, json={"max_marks": "7"}), 422)


# r8: Updates accepted a homework status on a grade tied to an exam.


def test_r8_exam_grade_rejects_homework_status_on_update(client, classroom):
    teacher, group_id, student_id = classroom.teacher, classroom.group["id"], classroom.student["id"]
    exam = create_exam(client, teacher, group_id)
    grade = create_grade(client, teacher, student_id, exam_id=exam["id"], marks_obtained="8")
    expect(client.put(f"/grades/{grade['id']}", headers=teacher.headers, json={
        "homework_status": "LATE", "note": "Should be rejected along with the status",
    }), 422)
    assert expect(client.get("/grades/", headers=teacher.headers), 200) == [grade]
    homework = create_homework(client, teacher, group_id)
    grade = create_grade(client, teacher, student_id, homework_id=homework["id"], marks_obtained="8")
    updated = expect(client.put(f"/grades/{grade['id']}", headers=teacher.headers,
                                json={"homework_status": "LATE"}), 200)
    assert updated["homework_status"] == "LATE"


# r9: Archiving a student did not block new payments, enrollment, or attendance.


def test_r9_archived_students_reject_payments_enrollment_and_attendance(client, classroom):
    teacher = classroom.teacher
    student_id, group_id = classroom.student["id"], classroom.group["id"]
    pending = create_payment(client, teacher, student_id, status="PENDING")
    record = record_attendance(client, teacher, classroom.session["id"], student_id)
    another_group = create_group(client, teacher)
    next_session = create_session(client, teacher, group_id)
    archived = expect(client.patch(f"/students/{student_id}/archive", headers=teacher.headers), 200)
    assert archived["is_active"] is False

    payment_path = f"/payments/{pending['id']}"
    checks = [
        ("post", "/payments/", {"student_id": student_id, "amount": "1.00", "payment_method": "CASH"}),
        ("patch", payment_path, {"status": "PAID"}),
        ("post", f"/study-groups/{another_group['id']}/students/{student_id}", None),
        ("post", f"/attendance/sessions/{next_session['id']}", {"student_id": student_id, "status": "PRESENT"}),
        ("put", f"/attendance/{record['id']}", {"status": "ABSENT"}),
    ]
    for method, path, body in checks:
        response = client.request(method, path, headers=teacher.headers, json=body)
        assert expect(response, 409)["detail"] == "Student is archived"
    assert expect(client.get(payment_path, headers=teacher.headers), 200) == pending
    assert expect(client.get("/attendance/", headers=teacher.headers), 200) == [record]
    assert expect(client.get(f"/study-groups/{another_group['id']}/students", headers=teacher.headers), 200) == []

    expect(client.put(f"/students/{student_id}", headers=teacher.headers, json={"is_active": True}), 200)
    assert expect(client.patch(payment_path, headers=teacher.headers), 200)["status"] == "PAID"
    record_attendance(client, teacher, next_session["id"], student_id)
