# Backend end-to-end tests

The suite runs the real FastAPI app in-process (Starlette `TestClient`) against a
real MySQL 8.4 started from `../compose.yaml`. Nothing is mocked: requests go
through routing, auth, services, SQLAlchemy and MySQL, so constraint errors and
datetime handling behave exactly as in production.

## Run it

From `Graduation Project/EduWise/backend`:

```bash
# 1. Python environment (once). Python 3.12 matches the Dockerfile.
uv venv --python 3.12 .venv
uv pip install --python .venv -r requirements-dev.txt
#   without uv: python -m venv .venv, then .venv/bin/pip (or .venv\Scripts\pip) install -r requirements-dev.txt

# 2. Throwaway MySQL 8.4: its own compose project, container, volume and port (3308),
#    so it never touches a development database.
docker compose --env-file tests/test-db.env up -d --wait db

# 3. Run the tests (Windows: .venv\Scripts\python -m pytest)
.venv/bin/python -m pytest

# 4. Remove the container and its volume
docker compose --env-file tests/test-db.env down -v
```

On every run `conftest.py`:

1. refuses to continue unless the database name contains `test`
   (override with `EDUWISE_TEST_ALLOW_ANY_DB=1`), because step 3 wipes it;
2. runs `alembic upgrade head`;
3. truncates every table and seeds the admin (`admin@example.com`);
4. configures the app with its own `DATABASE_URL`, a random `SECRET_KEY`,
   `ADMIN_*` and `CORS_ORIGINS=http://localhost:5173` (your `backend/.env` is
   not used for these).

`test_health.py::test_models_match_the_migrations` is the same check as
`alembic check`.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `EDUWISE_TEST_DATABASE_URL` | built from `tests/test-db.env`: `mysql+pymysql://eduwise_test:…@127.0.0.1:3308/eduwise_test?charset=utf8mb4` | Use another disposable MySQL database. |
| `EDUWISE_TEST_ALLOW_ANY_DB` | unset | Set to `1` to allow a database whose name lacks `test`. |

### Doing the same steps by hand

```bash
export DATABASE_URL="mysql+pymysql://eduwise_test:eduwise-test-only@127.0.0.1:3308/eduwise_test?charset=utf8mb4"
export SECRET_KEY="$(python -c 'import secrets;print(secrets.token_urlsafe(48))')"
alembic upgrade head
alembic check          # "No new upgrade operations detected."
python -m pytest
```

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

Every test registers its own teacher (unique email), so tests do not share
data and can run in any order.
