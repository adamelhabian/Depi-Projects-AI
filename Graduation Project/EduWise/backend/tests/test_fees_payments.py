from support import create_payment, create_policy, create_secretary, create_student, expect


def test_create_list_and_update_a_fee_policy(client, teacher):
    policy = create_policy(client, teacher, description="Paid on the 1st")
    assert policy["amount"] == "500.00" and policy["teacher_id"] == teacher.id
    ids = {p["id"] for p in expect(client.get("/fee-policies/", headers=teacher.headers), 200)}
    assert policy["id"] in ids
    updated = expect(client.put(f"/fee-policies/{policy['id']}", headers=teacher.headers,
                                json={"amount": "650.50", "policy_type": "PER_TERM"}), 200)
    assert updated["amount"] == "650.50" and updated["policy_type"] == "PER_TERM" and updated["name"] == policy["name"]


def test_fee_policy_amount_must_be_positive(client, teacher):
    for amount in ("0", "-10"):
        response = client.post("/fee-policies/", headers=teacher.headers,
                               json={"name": "Free", "policy_type": "ONE_TIME", "amount": amount})
        expect(response, 422)


def test_assign_a_fee_policy_once(client, teacher):
    policy = create_policy(client, teacher)
    student = create_student(client, teacher)
    path = f"/fee-policies/{policy['id']}/students/{student['id']}"
    assignment = expect(client.post(path, headers=teacher.headers, json={"custom_amount": "400.00"}), 201)
    assert assignment["student_id"] == student["id"] and assignment["fee_policy_id"] == policy["id"]
    # Money is a decimal string everywhere, like the other endpoints.
    assert assignment["custom_amount"] == "400.00"
    assert assignment["is_active"] is True and assignment["assigned_at"]
    assert set(assignment) == {"id", "student_id", "fee_policy_id", "assigned_at", "custom_amount", "is_active"}
    expect(client.post(path, headers=teacher.headers, json={}), 409)


def test_fee_policies_are_isolated_between_teachers(client, teacher, other_teacher):
    policy = create_policy(client, teacher)
    expect(client.put(f"/fee-policies/{policy['id']}", headers=other_teacher.headers, json={"amount": "1.00"}), 404)
    stranger = create_student(client, other_teacher)
    expect(client.post(f"/fee-policies/{policy['id']}/students/{stranger['id']}",
                       headers=teacher.headers, json={}), 404)


def test_record_a_paid_payment(client, teacher):
    student = create_student(client, teacher)
    payment = create_payment(client, teacher, student["id"], reference="RCPT-1")
    assert payment["status"] == "PAID" and payment["paid_at"] is not None
    assert payment["recorded_by"] == teacher.id and payment["amount"] == "250.00"


def test_record_a_pending_payment(client, teacher):
    student = create_student(client, teacher)
    payment = create_payment(client, teacher, student["id"], status="PENDING", payment_method="TRANSFER")
    assert payment["status"] == "PENDING" and payment["paid_at"] is None


def test_list_filter_and_read_payments(client, teacher):
    first, second = create_student(client, teacher), create_student(client, teacher)
    payment = create_payment(client, teacher, first["id"])
    create_payment(client, teacher, second["id"])
    filtered = expect(client.get("/payments/", headers=teacher.headers, params={"student_id": first["id"]}), 200)
    assert [p["id"] for p in filtered] == [payment["id"]]
    assert len(expect(client.get("/payments/", headers=teacher.headers), 200)) == 2
    assert expect(client.get(f"/payments/{payment['id']}", headers=teacher.headers), 200) == payment


def test_payment_amount_must_be_positive(client, teacher):
    student = create_student(client, teacher)
    for amount in ("0", "-5"):
        response = client.post("/payments/", headers=teacher.headers,
                               json={"student_id": student["id"], "amount": amount, "payment_method": "CASH"})
        expect(response, 422)


def test_payments_are_isolated_between_teachers(client, teacher, other_teacher):
    student = create_student(client, teacher)
    payment = create_payment(client, teacher, student["id"])
    expect(client.get(f"/payments/{payment['id']}", headers=other_teacher.headers), 404)
    assert expect(client.get("/payments/", headers=other_teacher.headers), 200) == []
    expect(client.post("/payments/", headers=other_teacher.headers,
                       json={"student_id": student["id"], "amount": "10", "payment_method": "CASH"}), 404)


def test_secretary_payment_is_recorded_by_the_secretary(client, teacher):
    secretary = create_secretary(client, teacher, ["payments"])
    student = create_student(client, teacher)
    payment = create_payment(client, secretary, student["id"])
    assert payment["recorded_by"] == secretary.id
    teacher_view = expect(client.get(f"/payments/{payment['id']}", headers=teacher.headers), 200)
    assert teacher_view["recorded_by"] == secretary.id
