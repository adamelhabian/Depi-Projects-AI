import uuid

from support import create_student, expect


def test_create_and_read_a_student(client, teacher):
    student = create_student(client, teacher, full_name="Salma Mahmoud", phone="+20 100 000 0003")
    assert student["is_active"] is True and student["phone"] == "+20 100 000 0003"
    fetched = expect(client.get(f"/students/{student['id']}", headers=teacher.headers), 200)
    assert fetched == student


def test_student_creation_validates_input(client, teacher):
    expect(client.post("/students/", headers=teacher.headers, json={"full_name": "A"}), 422)
    expect(client.post("/students/", headers=teacher.headers, json={"full_name": "Long Phone", "phone": "1" * 21}), 422)
    expect(client.post("/students/", headers=teacher.headers, json={"phone": "0100"}), 422)


def test_teacher_lists_only_own_students(client, teacher, other_teacher):
    mine = create_student(client, teacher)
    theirs = create_student(client, other_teacher)
    ids = {s["id"] for s in expect(client.get("/students/", headers=teacher.headers), 200)}
    assert mine["id"] in ids and theirs["id"] not in ids


def test_other_teacher_cannot_read_or_change_a_student(client, teacher, other_teacher):
    student = create_student(client, teacher)
    expect(client.get(f"/students/{student['id']}", headers=other_teacher.headers), 404)
    expect(client.put(f"/students/{student['id']}", headers=other_teacher.headers, json={"full_name": "Hijack"}), 404)
    expect(client.patch(f"/students/{student['id']}/archive", headers=other_teacher.headers), 404)


def test_partial_update_changes_only_the_sent_fields(client, teacher):
    student = create_student(client, teacher)
    updated = expect(client.put(f"/students/{student['id']}", headers=teacher.headers,
                                json={"school_grade": "Grade 11", "parent_phone": None}), 200)
    assert updated["school_grade"] == "Grade 11" and updated["parent_phone"] is None
    assert updated["full_name"] == student["full_name"] and updated["phone"] == student["phone"]


def test_archive_and_reactivate_a_student(client, teacher):
    student = create_student(client, teacher)
    archived = expect(client.patch(f"/students/{student['id']}/archive", headers=teacher.headers), 200)
    assert archived["is_active"] is False
    restored = expect(client.put(f"/students/{student['id']}", headers=teacher.headers, json={"is_active": True}), 200)
    assert restored["is_active"] is True


def test_unknown_and_malformed_student_ids(client, teacher):
    expect(client.get(f"/students/{uuid.uuid4()}", headers=teacher.headers), 404)
    expect(client.get("/students/not-a-uuid", headers=teacher.headers), 422)
