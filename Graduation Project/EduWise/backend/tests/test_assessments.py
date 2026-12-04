from support import create_exam, create_grade, create_group, create_homework, create_student, expect


def test_create_list_and_update_homework(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    homework = create_homework(client, teacher, group_id, description="Problems 1-5")
    assert homework["max_marks"] == "10.00" and homework["is_active"] is True
    listed = expect(client.get("/homework/", headers=teacher.headers, params={"group_id": group_id}), 200)
    assert [h["id"] for h in listed] == [homework["id"]]
    updated = expect(client.put(f"/homework/{homework['id']}", headers=teacher.headers,
                                json={"title": "Sheet 1 (revised)", "is_active": False}), 200)
    assert updated["title"] == "Sheet 1 (revised)" and updated["is_active"] is False
    assert updated["max_marks"] == "10.00"


def test_homework_max_marks_must_be_positive_on_create(client, classroom):
    response = client.post(f"/homework/groups/{classroom.group['id']}", headers=classroom.teacher.headers,
                           json={"title": "Bad", "max_marks": "0"})
    expect(response, 422)


def test_create_list_and_update_an_exam(client, classroom):
    teacher, group_id = classroom.teacher, classroom.group["id"]
    exam = create_exam(client, teacher, group_id)
    assert exam["total_marks"] == "20.00" and exam["exam_type"] == "QUIZ"
    listed = expect(client.get("/exams/", headers=teacher.headers, params={"group_id": group_id}), 200)
    assert [e["id"] for e in listed] == [exam["id"]]
    updated = expect(client.put(f"/exams/{exam['id']}", headers=teacher.headers,
                                json={"exam_type": "MONTHLY", "total_marks": "25"}), 200)
    assert updated["exam_type"] == "MONTHLY" and updated["total_marks"] == "25.00"


def test_exam_total_marks_must_be_positive(client, classroom):
    response = client.post(f"/exams/groups/{classroom.group['id']}", headers=classroom.teacher.headers, json={
        "title": "Zero", "exam_type": "QUIZ", "exam_date": "2026-12-15T09:00:00Z", "total_marks": "0",
    })
    expect(response, 422)


def test_assessments_are_isolated_between_teachers(client, classroom, other_teacher):
    homework = create_homework(client, classroom.teacher, classroom.group["id"])
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    assert expect(client.get("/homework/", headers=other_teacher.headers), 200) == []
    assert expect(client.get("/exams/", headers=other_teacher.headers), 200) == []
    expect(client.put(f"/homework/{homework['id']}", headers=other_teacher.headers, json={"title": "x"}), 404)
    expect(client.put(f"/exams/{exam['id']}", headers=other_teacher.headers, json={"title": "x"}), 404)
    expect(client.post(f"/homework/groups/{classroom.group['id']}", headers=other_teacher.headers,
                       json={"title": "x"}), 404)


def test_record_an_exam_grade(client, classroom):
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    grade = create_grade(client, classroom.teacher, classroom.student["id"], exam_id=exam["id"],
                         marks_obtained="18.5", note="Good")
    assert grade["exam_id"] == exam["id"] and grade["homework_id"] is None
    assert grade["marks_obtained"] == "18.50" and grade["homework_status"] is None


def test_record_a_homework_grade_with_status(client, classroom):
    homework = create_homework(client, classroom.teacher, classroom.group["id"])
    grade = create_grade(client, classroom.teacher, classroom.student["id"], homework_id=homework["id"],
                         marks_obtained="7", homework_status="LATE")
    assert grade["homework_id"] == homework["id"] and grade["homework_status"] == "LATE"


def test_grade_needs_exactly_one_assessment(client, classroom):
    teacher = classroom.teacher
    exam = create_exam(client, teacher, classroom.group["id"])
    homework = create_homework(client, teacher, classroom.group["id"])
    both = {"student_id": classroom.student["id"], "exam_id": exam["id"], "homework_id": homework["id"],
            "marks_obtained": "1"}
    expect(client.post("/grades/", headers=teacher.headers, json=both), 422)
    neither = {"student_id": classroom.student["id"], "marks_obtained": "1"}
    expect(client.post("/grades/", headers=teacher.headers, json=neither), 422)


def test_grade_cannot_exceed_the_maximum(client, classroom):
    teacher = classroom.teacher
    exam = create_exam(client, teacher, classroom.group["id"])
    response = client.post("/grades/", headers=teacher.headers,
                           json={"student_id": classroom.student["id"], "exam_id": exam["id"], "marks_obtained": "21"})
    assert expect(response, 422)["detail"] == "Obtained marks cannot exceed maximum marks"
    grade = create_grade(client, teacher, classroom.student["id"], exam_id=exam["id"], marks_obtained="20")
    expect(client.put(f"/grades/{grade['id']}", headers=teacher.headers, json={"marks_obtained": "20.01"}), 422)


def test_duplicate_grade_is_a_conflict(client, classroom):
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    create_grade(client, classroom.teacher, classroom.student["id"], exam_id=exam["id"], marks_obtained="10")
    response = client.post("/grades/", headers=classroom.teacher.headers,
                           json={"student_id": classroom.student["id"], "exam_id": exam["id"], "marks_obtained": "12"})
    expect(response, 409)


def test_homework_status_is_rejected_on_exam_grade_creation(client, classroom):
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    response = client.post("/grades/", headers=classroom.teacher.headers, json={
        "student_id": classroom.student["id"], "exam_id": exam["id"], "marks_obtained": "10",
        "homework_status": "SUBMITTED",
    })
    expect(response, 422)


def test_grade_requires_membership_of_the_assessment_group(client, classroom):
    teacher = classroom.teacher
    other_group = create_group(client, teacher, name="Physics B")
    exam = create_exam(client, teacher, other_group["id"])
    response = client.post("/grades/", headers=teacher.headers,
                           json={"student_id": classroom.student["id"], "exam_id": exam["id"], "marks_obtained": "5"})
    expect(response, 422)


def test_update_and_list_grades(client, classroom):
    teacher = classroom.teacher
    homework = create_homework(client, teacher, classroom.group["id"])
    grade = create_grade(client, teacher, classroom.student["id"], homework_id=homework["id"], marks_obtained="5")
    updated = expect(client.put(f"/grades/{grade['id']}", headers=teacher.headers,
                                json={"marks_obtained": "9", "homework_status": "SUBMITTED", "note": "Redone"}), 200)
    assert updated["marks_obtained"] == "9.00" and updated["homework_status"] == "SUBMITTED"
    listed = expect(client.get("/grades/", headers=teacher.headers, params={"student_id": classroom.student["id"]}), 200)
    assert [g["id"] for g in listed] == [grade["id"]]


def test_grades_are_isolated_between_teachers(client, classroom, other_teacher):
    exam = create_exam(client, classroom.teacher, classroom.group["id"])
    grade = create_grade(client, classroom.teacher, classroom.student["id"], exam_id=exam["id"], marks_obtained="3")
    assert expect(client.get("/grades/", headers=other_teacher.headers), 200) == []
    expect(client.put(f"/grades/{grade['id']}", headers=other_teacher.headers, json={"marks_obtained": "1"}), 404)
    stranger = create_student(client, other_teacher)
    expect(client.post("/grades/", headers=classroom.teacher.headers,
                       json={"student_id": stranger["id"], "exam_id": exam["id"], "marks_obtained": "1"}), 404)
