from support import create_secretary, create_session, create_student, expect, record_attendance


def test_create_and_list_sessions(client, classroom):
    assert classroom.session["status"] == "SCHEDULED"
    assert classroom.session["study_group_id"] == classroom.group["id"]
    sessions = expect(client.get(f"/lesson-sessions/groups/{classroom.group['id']}",
                                 headers=classroom.teacher.headers), 200)
    assert [s["id"] for s in sessions] == [classroom.session["id"]]


def test_session_must_end_after_it_starts(client, classroom):
    teacher = classroom.teacher
    response = client.post(f"/lesson-sessions/groups/{classroom.group['id']}", headers=teacher.headers, json={
        "title": "Backwards", "start_time": "2026-12-10T12:00:00Z", "end_time": "2026-12-10T12:00:00Z",
    })
    expect(response, 422)
    response = client.put(f"/lesson-sessions/{classroom.session['id']}", headers=teacher.headers,
                          json={"start_time": "2026-12-10T13:00:00"})
    expect(response, 422)


def test_update_a_session(client, classroom):
    updated = expect(client.put(f"/lesson-sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                                json={"status": "COMPLETED", "topic": "Friction", "notes": "Homework set"}), 200)
    assert updated["status"] == "COMPLETED" and updated["topic"] == "Friction"
    assert updated["title"] == classroom.session["title"]


def test_delete_a_session(client, classroom):
    path = f"/lesson-sessions/{classroom.session['id']}"
    expect(client.delete(path, headers=classroom.teacher.headers), 200)
    expect(client.put(path, headers=classroom.teacher.headers, json={"title": "Gone"}), 404)


def test_sessions_are_isolated_between_teachers(client, classroom, other_teacher):
    group_path = f"/lesson-sessions/groups/{classroom.group['id']}"
    expect(client.get(group_path, headers=other_teacher.headers), 404)
    expect(client.post(group_path, headers=other_teacher.headers, json={
        "title": "Intruder", "start_time": "2026-12-11T10:00:00Z", "end_time": "2026-12-11T11:00:00Z",
    }), 404)
    session_path = f"/lesson-sessions/{classroom.session['id']}"
    expect(client.put(session_path, headers=other_teacher.headers, json={"title": "Mine"}), 404)
    expect(client.delete(session_path, headers=other_teacher.headers), 404)


def test_record_attendance_defaults_to_present(client, classroom):
    record = record_attendance(client, classroom.teacher, classroom.session["id"], classroom.student["id"])
    assert record["status"] == "PRESENT" and record["lesson_session_id"] == classroom.session["id"]


def test_attendance_is_unique_per_student_and_session(client, classroom):
    record_attendance(client, classroom.teacher, classroom.session["id"], classroom.student["id"])
    response = client.post(f"/attendance/sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                           json={"student_id": classroom.student["id"], "status": "LATE"})
    expect(response, 409)


def test_attendance_requires_group_membership(client, classroom):
    outsider = create_student(client, classroom.teacher)
    response = client.post(f"/attendance/sessions/{classroom.session['id']}", headers=classroom.teacher.headers,
                           json={"student_id": outsider["id"]})
    expect(response, 404)


def test_list_and_filter_attendance(client, classroom):
    teacher = classroom.teacher
    record = record_attendance(client, teacher, classroom.session["id"], classroom.student["id"], status="LATE")
    second = create_session(client, teacher, classroom.group["id"], start_time="2026-12-17T10:00:00Z",
                            end_time="2026-12-17T12:00:00Z")
    record_attendance(client, teacher, second["id"], classroom.student["id"], status="ABSENT")
    by_session = expect(client.get("/attendance/", headers=teacher.headers,
                                   params={"session_id": classroom.session["id"]}), 200)
    assert [r["id"] for r in by_session] == [record["id"]]
    by_student = expect(client.get("/attendance/", headers=teacher.headers,
                                   params={"student_id": classroom.student["id"]}), 200)
    assert {r["status"] for r in by_student} == {"LATE", "ABSENT"}


def test_update_attendance(client, classroom):
    record = record_attendance(client, classroom.teacher, classroom.session["id"], classroom.student["id"])
    updated = expect(client.put(f"/attendance/{record['id']}", headers=classroom.teacher.headers,
                                json={"status": "ABSENT", "behavior_note": "Called parent"}), 200)
    assert updated["status"] == "ABSENT" and updated["behavior_note"] == "Called parent"


def test_attendance_is_isolated_between_teachers(client, classroom, other_teacher):
    record = record_attendance(client, classroom.teacher, classroom.session["id"], classroom.student["id"])
    assert expect(client.get("/attendance/", headers=other_teacher.headers), 200) == []
    expect(client.put(f"/attendance/{record['id']}", headers=other_teacher.headers, json={"status": "ABSENT"}), 404)
    expect(client.post(f"/attendance/sessions/{classroom.session['id']}", headers=other_teacher.headers,
                       json={"student_id": classroom.student["id"]}), 404)


def test_secretary_needs_the_attendance_permission(client, classroom):
    locked = create_secretary(client, classroom.teacher, ["students"])
    expect(client.post(f"/attendance/sessions/{classroom.session['id']}", headers=locked.headers,
                       json={"student_id": classroom.student["id"]}), 403)
    allowed = create_secretary(client, classroom.teacher, ["attendance"])
    record_attendance(client, allowed, classroom.session["id"], classroom.student["id"])
