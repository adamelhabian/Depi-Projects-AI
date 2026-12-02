# Backend end-to-end tests

The suite runs the real FastAPI app in-process (Starlette `TestClient`) against a
real MySQL 8.4 started from `../compose.yaml`. Nothing is mocked: requests go
through routing, auth, services, SQLAlchemy and MySQL, so constraint errors and
datetime handling behave exactly as in production.

## Running the suite

Run the commands from `Graduation Project/EduWise/backend`.

```bash
# 1. Python environment (once). Python 3.12 matches the Dockerfile.
uv venv --python 3.12 .venv
uv pip install -r requirements-dev.txt
#   without uv: python -m venv .venv, then .venv/bin/pip (or .venv\Scripts\pip) install -r requirements-dev.txt

# 2. Throwaway MySQL 8.4: its own compose project, container, volume and port (3308),
#    so it never touches a development database.
docker compose --env-file tests/test-db.env up -d --wait db

# 3. Run the tests
.venv/bin/python -m pytest -q --basetemp=.pytest_temp

# 4. Remove the container and its volume
docker compose --env-file tests/test-db.env down -v
```

On Windows PowerShell, run `.\.venv\Scripts\python.exe -m pytest -q --basetemp=.pytest_temp` in step 3.

### Test database initialization

1. Check that the database name contains `test` before running any setup that
   can wipe its data. `EDUWISE_TEST_ALLOW_ANY_DB=1` overrides this check.
2. Run `alembic upgrade head`.
3. Truncate every table and seed the admin (`admin@example.com`).
4. Run the app with the fixture's `DATABASE_URL`, random `SECRET_KEY`,
   `ADMIN_*` and `CORS_ORIGINS=http://localhost:5173` values.

`test_health.py::test_models_match_the_migrations` is the same check as
`alembic check`.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `EDUWISE_TEST_DATABASE_URL` | built from `tests/test-db.env`: `mysql+pymysql://eduwise_test:…@127.0.0.1:3308/eduwise_test?charset=utf8mb4` | Use another disposable MySQL database. |
| `EDUWISE_TEST_ALLOW_ANY_DB` | unset | Set to `1` to allow a database whose name lacks `test`. |

## Layout

| File | Covers |
|---|---|
| `conftest.py` | Database guard, migration, wipe + admin seed, `client`, `admin`, `teacher`, `other_teacher`, `classroom` fixtures |
| `support.py` | `Actor`, `expect()` and small factories (`create_student`, `create_session`, ...) |
| `test-db.env` | Compose variables of the throwaway database (not secrets) |
| `test_health.py` | Health route, models vs. migrations, idempotent admin seed |
| `test_auth.py` | Login, `/auth/me`, rejected tokens (missing, malformed, expired, foreign key, forged role, unknown user), logout |
| `test_teachers_admin.py` | Teacher registration, teacher profile, admin endpoints |
| `test_secretaries.py` | Secretary creation, per-module permissions, deactivation |
| `test_students.py` | Student CRUD, archive, isolation between teachers |
| `test_study_groups.py` | Groups, enrolment, capacity, isolation |
| `test_sessions_attendance.py` | Lesson sessions and attendance |
| `test_fees_payments.py` | Fee policies, assignments, payments |
| `test_assessments.py` | Homework, exams and grades |
| `test_dashboard.py` | Teacher dashboard numbers and access |
| `test_error_handling.py` | MySQL error mapping to 409 and 422, rollback and availability after error |
| `test_review_regressions.py` | Review defects and boundary cases for CORS, invalid inputs, UTC timestamps, payment confirmation, marks and archived students |

Tests that create teacher data use unique teachers. Keep runs against the same
database sequential because startup truncates the schema.

## Review coverage

The suite covers the endpoint paths in the original 86-scenario MySQL review and
adds boundary cases around the reported failures. The review grouped some
failures under a shared cause, so a row can map to multiple collected tests.

| Review item | MySQL checks |
|---|---|
| 1. CORS | Successful preflight and ordinary requests from the configured origin, and rejection of an unconfigured origin. |
| 2. Invalid input returned 500 | Null name, time, attendance status and marks, over-length phones and strings, decimal overflow and precision, nullable clears, and global MySQL error responses after rollback. |
| 3. Time zones | Session create and partial update with mixed offsets, UTC order validation, readback, offset-free input, plus exam, homework, attendance, payment and fee-assignment response timestamps. |
| 4. Committed credentials | Review the tracked-file cleanup and current sources separately from HTTP tests. The test configuration uses disposable database credentials and creates a JWT key for each run. |
| 5. Pending payment | Confirmation with a UTC timestamp, replay, cancelled status, ownership and secretary payments permission. |
| 6–8. Marks | Positive homework maximum on update, exam and homework maxima constrained by recorded grades, clearing a homework maximum, and homework status validation on exam grades. |
| 9. Archived students | Block payment creation and confirmation, enrollment and attendance creation and correction. Verify historical reads and ability to resume permitted operations after reactivation. |
| 10. Teacher accounts | Inactive on self-registration, explicit activation, admin-only listing and deactivation, and rejection of an issued token while the user is inactive. |
| 11. Login formats | JSON and both form encodings, invalid input, credential redaction and OpenAPI media types. |
| 12–18. Repository cleanup and testability | The suite checks migration parity and idempotent Admin seeding. Repository layout, dependency trimming, shell line endings and tracked test source are covered by the Git changes. The service and workspace docs describe pagination and logout behavior. |
