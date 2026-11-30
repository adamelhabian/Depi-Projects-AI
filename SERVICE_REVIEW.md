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

## Review and test results

The following checks were run against the assembled code:

- Python `compileall`: passed.
- FastAPI application import and OpenAPI schema generation: passed.
- SQLAlchemy mapper configuration: passed; all 15 existing model tables registered.
- Endpoint registration checks: passed.
- Login OpenAPI schema: only `username` and `password` form fields; no OAuth client fields.
- SQLite in-memory service-flow test: Teacher registration, Secretary creation, student creation, group membership, lesson session, attendance, fee policy assignment, payment, homework, exam, grade, and dashboard: passed.
- HTTP smoke test: Teacher registration, login, `/auth/me`, Secretary creation, student creation/listing: passed.
- Authorization test: Teacher A cannot retrieve Teacher B's student (404); Secretary is denied before permission grant (403) and allowed after Teacher grants `students` (200): passed.

The local test runner did not have `pwdlib` installed. HTTP tests used a temporary in-memory password-hasher stub for the test process only; the project itself still uses the declared `pwdlib[argon2]` dependency and its production Argon2 implementation. Install `requirements.txt` in the target virtual environment before running the real application.

## Deliberate boundaries / next work

- No new DB columns or tables were introduced, so this integration does not add an Alembic migration.
- Logout does not revoke a JWT server-side; add a token denylist or refresh-token rotation if immediate revocation is required.
- Password reset/email verification, pagination/search filters, audit logs, and Admin management endpoints are not implemented in this scope.
- Students have a many-to-many Teacher association in the model. This version creates a student for the current Teacher and uses that association for data isolation; a dedicated controlled workflow to link an existing student to an additional Teacher can be added separately.
- Destructive DELETE endpoints were intentionally avoided where the current model cascades could remove historical attendance/grades. Archive/deactivate patterns are used where available.
