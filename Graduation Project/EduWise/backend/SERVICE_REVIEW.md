# EduWise Services and API Review

## Implemented services

| Service | Responsibility |
|---|---|
| `auth_service.py` | Verify credentials and issue access JWTs |
| `teacher_service.py` | Pending Teacher registration and profile retrieval |
| `admin_service.py` | List users, activate and deactivate Teachers, and read teacher dashboards |
| `secretary_service.py` | Teacher-owned Secretary creation, listing, status, and permissions |
| `student_service.py` | Student creation, listing, retrieval, update, and archive |
| `study_group_service.py` | Teacher-owned groups and student membership/capacity checks |
| `lesson_session_service.py` | Sessions belonging to a Teacher-owned study group |
| `attendance_service.py` | Attendance creation, listing, and update |
| `fee_policy_service.py` | Fee policy CRUD/update and student policy assignment |
| `payment_service.py` | Payment recording, confirmation, and teacher-scoped listing/retrieval |
| `homework_service.py` | Homework creation, listing, and update |
| `exam_service.py` | Exam creation, listing, and update |
| `grade_service.py` | Exam/homework grade creation, validation, listing, and update |
| `dashboard_service.py` | Teacher dashboard aggregate counts and totals |
| `common.py` | Resolve the owning Teacher from the authenticated account |

## Endpoint inventory

| Area | Method | Endpoint | Access |
|---|---|---|---|
| Auth | POST | `/auth/login` (JSON or form) | Public |
| Auth | GET | `/auth/me` | Authenticated |
| Auth | POST | `/auth/logout` | Authenticated |
| Teachers | POST | `/teachers/register` | Public |
| Teachers | GET | `/teachers/me` | Teacher |
| Admin | GET | `/admin/users` | Admin |
| Admin | PATCH | `/admin/teachers/{teacher_id}/activate` | Admin |
| Admin | PATCH | `/admin/teachers/{teacher_id}/deactivate` | Admin |
| Admin | GET | `/admin/teachers/dashboards` | Admin |
| Secretaries | POST | `/secretaries/` | Teacher |
| Secretaries | GET | `/secretaries/` | Teacher |
| Secretaries | PATCH | `/secretaries/{secretary_id}/permissions` | Teacher |
| Secretaries | PATCH | `/secretaries/{secretary_id}/status` | Teacher |
| Students | POST/GET | `/students/` | Teacher / Secretary with `students` |
| Students | GET/PUT | `/students/{student_id}` | Teacher / Secretary with `students` |
| Students | PATCH | `/students/{student_id}/archive` | Teacher / Secretary with `students` |
| Study Groups | POST/GET | `/study-groups/` | Teacher / Secretary with `study_groups` |
| Study Groups | GET/PUT | `/study-groups/{group_id}` | Teacher / Secretary with `study_groups` |
| Study Groups | GET | `/study-groups/{group_id}/students` | Teacher / Secretary with `study_groups` |
| Study Groups | POST/DELETE | `/study-groups/{group_id}/students/{student_id}` | Teacher / Secretary with `study_groups` |
| Sessions | POST/GET | `/lesson-sessions/groups/{group_id}` | Teacher / Secretary with `attendance` |
| Sessions | PUT/DELETE | `/lesson-sessions/{session_id}` | Teacher / Secretary with `attendance` |
| Attendance | POST | `/attendance/sessions/{session_id}` | Teacher / Secretary with `attendance` |
| Attendance | GET | `/attendance/` | Teacher / Secretary with `attendance` |
| Attendance | PUT | `/attendance/{record_id}` | Teacher / Secretary with `attendance` |
| Fees | POST/GET | `/fee-policies/` | Teacher / Secretary with `payments` |
| Fees | PUT | `/fee-policies/{policy_id}` | Teacher / Secretary with `payments` |
| Fees | POST | `/fee-policies/{policy_id}/students/{student_id}` | Teacher / Secretary with `payments` |
| Payments | POST/GET | `/payments/` | Teacher / Secretary with `payments` |
| Payments | GET | `/payments/{payment_id}` | Teacher / Secretary with `payments` |
| Payments | PATCH | `/payments/{payment_id}` | Teacher / Secretary with `payments` |
| Homework | POST | `/homework/groups/{group_id}` | Teacher / Secretary with `homework` |
| Homework | GET | `/homework/` | Teacher / Secretary with `homework` |
| Homework | PUT | `/homework/{homework_id}` | Teacher / Secretary with `homework` |
| Exams | POST | `/exams/groups/{group_id}` | Teacher / Secretary with `exams` |
| Exams | GET | `/exams/` | Teacher / Secretary with `exams` |
| Exams | PUT | `/exams/{exam_id}` | Teacher / Secretary with `exams` |
| Grades | POST/GET | `/grades/` | Teacher / Secretary with `grades` |
| Grades | PUT | `/grades/{grade_id}` | Teacher / Secretary with `grades` |
| Dashboard | GET | `/dashboard/teacher` | Teacher |

## Review verification

The [MySQL 8.4 end-to-end suite](tests/README.md) exercises the actual REST routes,
Argon2 password verification, database constraints, migrations and the Admin
seed. Its coverage table identifies the cases from the backend review. The
[workspace contract](CONTRACT.md) records resource mappings and open differences
for frontend integration.

## Persistence behavior

- Timestamps are normalized on input and returned in UTC with `Z`. The MySQL `DATETIME` columns store UTC clock values.
- Confirming a pending payment records `paid_at`. A repeated confirmation returns the same timestamp.
- Archiving a student preserves historical rows and blocks payment, enrollment and attendance writes.
- Lowering an assessment's maximum requires it to cover all recorded grades. Exam grades allow a null homework status only.
- Teacher-owned lists use the existing unpaginated response. Logout and account deactivation use the status and expiry checks documented in [authentication setup](AUTH_SETUP.md).
