"""End-to-end fixtures: the real FastAPI app against a real, throwaway MySQL.

The database is migrated to head, emptied and seeded with the admin once per
test run, so point EDUWISE_TEST_DATABASE_URL only at a disposable database.
Without it, the URL is built from tests/test-db.env (the compose test stack).
See tests/README.md.
"""
from __future__ import annotations

import os
import secrets
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from support import Actor, build_classroom, login, register_teacher

BACKEND_DIR = Path(__file__).resolve().parents[1]
TEST_DB_ENV = Path(__file__).with_name("test-db.env")

ADMIN_EMAIL = "admin@example.com"
ADMIN_PASSWORD = "Admin-Passw0rd-for-tests"
ALLOWED_ORIGIN = "http://localhost:5173"


def _read_env_file(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def _test_database_url() -> str:
    explicit = os.environ.get("EDUWISE_TEST_DATABASE_URL")
    if explicit:
        return explicit
    env = _read_env_file(TEST_DB_ENV)
    return (
        f"mysql+pymysql://{env['MYSQL_USER']}:{env['MYSQL_PASSWORD']}"
        f"@127.0.0.1:{env['MYSQL_HOST_PORT']}/{env['MYSQL_DATABASE']}?charset=utf8mb4"
    )


TEST_DATABASE_URL = _test_database_url()

# app.core.config and app.database.seed read the environment at import time,
# so configure it before any app module is imported. Values already in the
# environment win over backend/.env because load_dotenv() does not override.
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
os.environ["SECRET_KEY"] = "e2e-" + secrets.token_urlsafe(48)
os.environ["ADMIN_EMAIL"] = ADMIN_EMAIL
os.environ["ADMIN_PASSWORD"] = ADMIN_PASSWORD
os.environ["ADMIN_FULL_NAME"] = "Test Administrator"
os.environ["CORS_ORIGINS"] = ALLOWED_ORIGIN


def _alembic_config():
    from alembic.config import Config

    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return config


@pytest.fixture(scope="session")
def alembic_config():
    return _alembic_config()


@pytest.fixture(scope="session", autouse=True)
def database(alembic_config):
    url = make_url(TEST_DATABASE_URL)
    if "test" not in (url.database or "") and os.environ.get("EDUWISE_TEST_ALLOW_ANY_DB") != "1":
        pytest.exit(
            f"Refusing to wipe database {url.database!r}: its name must contain 'test' "
            "(or set EDUWISE_TEST_ALLOW_ANY_DB=1).",
            returncode=2,
        )
    probe = create_engine(TEST_DATABASE_URL)
    try:
        with probe.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment problem, not a test failure
        pytest.exit(
            f"Cannot reach the test database at {url.render_as_string(hide_password=True)} ({exc}). "
            "Start it with: docker compose --env-file tests/test-db.env up -d --wait db",
            returncode=2,
        )
    finally:
        probe.dispose()

    from alembic import command

    command.upgrade(alembic_config, "head")

    import app.models  # noqa: F401  (registers every table on Base.metadata)
    from app.database.base import Base
    from app.database.seed import seed_admin
    from app.database.session import SessionLocal, engine

    with engine.begin() as connection:
        connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS = 0")
        for table in Base.metadata.sorted_tables:
            connection.exec_driver_sql(f"TRUNCATE TABLE `{table.name}`")
        connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS = 1")

    session = SessionLocal()
    try:
        seed_admin(session)
    finally:
        session.close()
    yield


@pytest.fixture(scope="session")
def app(database):
    from app.main import app as fastapi_app

    return fastapi_app


@pytest.fixture(scope="session")
def client(app):
    from fastapi.testclient import TestClient

    # Unhandled errors become plain 500 responses, as a browser would see them.
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.fixture(scope="session")
def admin(client) -> Actor:
    token = login(client, ADMIN_EMAIL, ADMIN_PASSWORD)
    profile = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"}).json()
    return Actor(id=profile["id"], email=ADMIN_EMAIL, password=ADMIN_PASSWORD, role="ADMIN", token=token)


@pytest.fixture
def teacher(client, admin) -> Actor:
    return register_teacher(client, admin)


@pytest.fixture
def other_teacher(client, admin) -> Actor:
    return register_teacher(client, admin)


@pytest.fixture
def classroom(client, teacher):
    """A teacher with one student enrolled in one group that has one session."""
    return build_classroom(client, teacher)
