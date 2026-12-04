from support import create_group, create_student, enroll, expect


def test_create_a_group(client, teacher):
    group = create_group(client, teacher, description="Saturday 2 pm")
    assert group["teacher_id"] == teacher.id and group["is_active"] is True
    assert group["description"] == "Saturday 2 pm" and group["max_students"] == 30


def test_group_creation_validates_input(client, teacher):
    base = {"name": "G", "grade_level": "12", "subject": "Physics", "max_students": 10}
    expect(client.post("/study-groups/", headers=teacher.headers, json={**base, "max_students": 0}), 422)
    expect(client.post("/study-groups/", headers=teacher.headers, json={**base, "name": ""}), 422)
    without_subject = {k: v for k, v in base.items() if k != "subject"}
    expect(client.post("/study-groups/", headers=teacher.headers, json=without_subject), 422)


def test_groups_are_isolated_between_teachers(client, teacher, other_teacher):
    group = create_group(client, teacher)
    other_ids = {g["id"] for g in expect(client.get("/study-groups/", headers=other_teacher.headers), 200)}
    assert group["id"] not in other_ids
    expect(client.get(f"/study-groups/{group['id']}", headers=other_teacher.headers), 404)
    expect(client.put(f"/study-groups/{group['id']}", headers=other_teacher.headers, json={"name": "Mine"}), 404)
    expect(client.get(f"/study-groups/{group['id']}/students", headers=other_teacher.headers), 404)


def test_partial_group_update(client, teacher):
    group = create_group(client, teacher)
    updated = expect(client.put(f"/study-groups/{group['id']}", headers=teacher.headers,
                                json={"max_students": 12, "is_active": False}), 200)
    assert updated["max_students"] == 12 and updated["is_active"] is False and updated["name"] == group["name"]


def test_enrol_and_list_group_students(client, classroom):
    students = expect(client.get(f"/study-groups/{classroom.group['id']}/students",
                                 headers=classroom.teacher.headers), 200)
    assert [s["id"] for s in students] == [classroom.student["id"]]


def test_enrolling_the_same_student_twice_is_a_conflict(client, classroom):
    response = client.post(f"/study-groups/{classroom.group['id']}/students/{classroom.student['id']}",
                           headers=classroom.teacher.headers)
    assert expect(response, 409)["detail"] == "Student is already in this group"


def test_group_capacity_is_enforced(client, teacher):
    group = create_group(client, teacher, max_students=1)
    enroll(client, teacher, group["id"], create_student(client, teacher)["id"])
    response = client.post(f"/study-groups/{group['id']}/students/{create_student(client, teacher)['id']}",
                           headers=teacher.headers)
    assert expect(response, 409)["detail"] == "Study group is full"


def test_cannot_enrol_another_teachers_student(client, teacher, other_teacher):
    group = create_group(client, teacher)
    stranger = create_student(client, other_teacher)
    expect(client.post(f"/study-groups/{group['id']}/students/{stranger['id']}", headers=teacher.headers), 404)


def test_remove_a_student_from_a_group(client, classroom):
    path = f"/study-groups/{classroom.group['id']}/students/{classroom.student['id']}"
    assert expect(client.delete(path, headers=classroom.teacher.headers), 200) == {"message": "Student removed from group"}
    expect(client.delete(path, headers=classroom.teacher.headers), 404)
