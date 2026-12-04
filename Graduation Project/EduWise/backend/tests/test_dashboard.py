from support import create_group, create_payment, create_secretary, create_student, expect, record_attendance


def test_teacher_dashboard_totals(client, classroom):
    teacher = classroom.teacher
    record_attendance(client, teacher, classroom.session["id"], classroom.student["id"], status="LATE")
    create_payment(client, teacher, classroom.student["id"], amount="100.50")
    create_payment(client, teacher, classroom.student["id"], amount="40", status="PENDING")
    archived = create_student(client, teacher)
    expect(client.patch(f"/students/{archived['id']}/archive", headers=teacher.headers), 200)
    inactive_group = create_group(client, teacher, name="Closed group")
    expect(client.put(f"/study-groups/{inactive_group['id']}", headers=teacher.headers, json={"is_active": False}), 200)

    dashboard = expect(client.get("/dashboard/teacher", headers=teacher.headers), 200)
    assert dashboard == {
        "active_students": 1,
        "active_study_groups": 1,
        "total_paid_amount": "100.50",
        "attendance_records": {"LATE": 1},
    }


def test_dashboard_is_for_teachers_only(client, teacher, admin):
    secretary = create_secretary(client, teacher, ["students", "payments", "attendance"])
    expect(client.get("/dashboard/teacher", headers=secretary.headers), 403)
    expect(client.get("/dashboard/teacher", headers=admin.headers), 403)
