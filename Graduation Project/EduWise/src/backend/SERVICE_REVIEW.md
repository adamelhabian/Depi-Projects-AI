# EduWise Services and API Review

## Implemented services

| Service | Responsibility |
|---|---|
| `auth_service.py` | Verify credentials and issue access JWTs |
| `teacher_service.py` | Public Teacher registration and profile retrieval |
| `secretary_service.py` | Teacher-owned Secretary creation, listing, status, and permissions |
| `student_service.py` | Student creation, listing, retrieval, update, and archive |
| `study_group_service.py` | Teacher-owned groups and student membership/capacity checks |
| `lesson_session_service.py` | Sessions belonging to a Teacher-owned study group |
| `attendance_service.py` | Attendance creation, listing, and update |
| `fee_policy_service.py` | Fee policy CRUD/update and student policy assignment |
| `payment_service.py` | Payment creation and teacher-scoped listing/retrieval |
| `homework_service.py` | Homework creation, listing, and update |
| `exam_service.py` | Exam creation, listing, and update |
| `grade_service.py` | Exam/homework grade creation, validation, listing, and update |
| `dashboard_service.py` | Teacher dashboard aggregate counts and totals |
| `academic_risk_service.py` | Version-checked ML prediction, SHAP explanations, and what-if simulation |
| `common.py` | Resolve the owning Teacher from the authenticated account |

## Endpoint inventory

| Area | Method | Endpoint | Access |
|---|---|---|---|
| Auth | POST | `/auth/login` | Public |
| Auth | GET | `/auth/me` | Authenticated |
| Auth | POST | `/auth/logout` | Authenticated |
| Teachers | POST | `/teachers/register` | Public |
| Teachers | GET | `/teachers/me` | Teacher |
| Secretaries | POST | `/secretaries/` | Teacher |
| Secretaries | GET | `/secretaries/` | Teacher |
| Secretaries | PATCH | `/secretaries/{secretary_id}/permissions` | Teacher |
| Secretaries | PATCH | `/secretaries/{secretary_id}/status` | Teacher |
| Students | POST/GET | `/students/` | Teacher / Secretary with `students` |
| Students | GET/PUT | `/students/{student_id}` | Teacher / Secretary with `students` |
| Students | PATCH | `/students/{student_id}/archive` | Teacher / Secretary with `students` |
| Study Groups | POST/GET | `/study-groups/` | Teacher / Secretary with `study_groups` |
| Study Groups | GET/PUT | `/study-groups/{group_id}` | Teacher / Secretary with `study_groups` |
| Study Groups | POST/DELETE | `/study-groups/{group_id}/students/{student_id}` | Teacher / Secretary with `study_groups` |
| Sessions | POST/GET | `/lesson-sessions/groups/{group_id}` | Teacher / Secretary with `attendance` |
| Sessions | PUT | `/lesson-sessions/{session_id}` | Teacher / Secretary with `attendance` |
| Attendance | POST | `/attendance/sessions/{session_id}` | Teacher / Secretary with `attendance` |
| Attendance | GET | `/attendance/` | Teacher / Secretary with `attendance` |
| Attendance | PUT | `/attendance/{record_id}` | Teacher / Secretary with `attendance` |
| Fees | POST/GET | `/fee-policies/` | Teacher / Secretary with `payments` |
| Fees | PUT | `/fee-policies/{policy_id}` | Teacher / Secretary with `payments` |
| Fees | POST | `/fee-policies/{policy_id}/students/{student_id}` | Teacher / Secretary with `payments` |
| Payments | POST/GET | `/payments/` | Teacher / Secretary with `payments` |
| Payments | GET | `/payments/{payment_id}` | Teacher / Secretary with `payments` |
| Homework | POST | `/homework/groups/{group_id}` | Teacher / Secretary with `homework` |
| Homework | GET | `/homework/` | Teacher / Secretary with `homework` |
| Homework | PUT | `/homework/{homework_id}` | Teacher / Secretary with `homework` |
| Exams | POST | `/exams/groups/{group_id}` | Teacher / Secretary with `exams` |
| Exams | GET | `/exams/` | Teacher / Secretary with `exams` |
| Exams | PUT | `/exams/{exam_id}` | Teacher / Secretary with `exams` |
| Grades | POST/GET | `/grades/` | Teacher / Secretary with `grades` |
| Grades | PUT | `/grades/{grade_id}` | Teacher / Secretary with `grades` |
| Dashboard | GET | `/dashboard/teacher` | Teacher |
| Automation | POST | `/api/v1/alerts/trigger-risk-eval` | Operator token |
| Automation | GET | `/api/v1/alerts/events/{event_id}` | Operator token |
| Automation | POST | `/api/v1/alerts/claim` | Workflow callback token |
| Automation | POST | `/api/v1/alerts/audit-callback` | Workflow callback token |
| Homework automation | POST | `/api/v1/homework/context` | Workflow callback token |
| Homework automation | POST | `/api/v1/homework/submissions` | Workflow callback token |
| Homework automation | POST | `/api/v1/homework/feedback-callback` | Workflow callback token |
| Homework automation | GET | `/api/v1/homework/submissions/{submission_id}` | Operator token |

## Review and test results

The consolidation and static/runtime checks performed for this cleaned package:

- Python `compileall` across `src/`: passed.
- Canonical application import and OpenAPI generation: passed.
- OpenAPI inventory: 46 paths / 57 HTTP operations registered.
- Route reachability smoke test: all 57 operations returned a non-404, non-405, non-5xx response when called without credentials (public endpoints returned validation/success responses; protected endpoints rejected the request).
- API registration + n8n automation regression tests: 20 passed; one ML inference test was excluded from this run because the available test environment does not match the saved model runtime.
- ML data/preprocessing tests: 4 passed.
- Full ML inference was not verifiable in this container: the shipped model artifact requires Python 3.13, NumPy 2.5.5, pandas 3.1.1, scikit-learn 1.9.1, XGBoost 3.4.1, joblib 1.6.0, and SciPy 1.18.1, while the provided execution environment has different versions. These exact artifact versions are now pinned in `requirements.txt`, and the Docker base image is Python 3.13.
- The local execution environment did not have `pwdlib` installed. A temporary test-only hasher stub was used for the HTTP regression run; production code still requires the declared `pwdlib[argon2]` package.

The route smoke test verifies that every declared route is mounted and rejects neither the HTTP method nor the path. It is not a substitute for running full database-backed CRUD flows against a configured MySQL instance. Run the full suite after installing the pinned dependencies and configuring the backend `.env`.

## Deliberate boundaries / next work

- No new DB columns or tables were introduced, so this integration does not add an Alembic migration.
- Logout does not revoke a JWT server-side; add a token denylist or refresh-token rotation if immediate revocation is required.
- Password reset/email verification, pagination/search filters, audit logs, and Admin management endpoints are not implemented in this scope.
- Students have a many-to-many Teacher association in the model. This version creates a student for the current Teacher and uses that association for data isolation; a dedicated controlled workflow to link an existing student to an additional Teacher can be added separately.
- Destructive DELETE endpoints were intentionally avoided where the current model cascades could remove historical attendance/grades. Archive/deactivate patterns are used where available.
