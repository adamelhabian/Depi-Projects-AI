from alembic import command

from support import expect


def test_root_reports_the_api_is_running(client):
    assert expect(client.get("/"), 200) == {"message": "EduWise API is running"}


def test_models_match_the_migrations(alembic_config):
    # Same check as `alembic check`: autogenerate must find nothing to migrate.
    command.check(alembic_config)


def test_admin_seed_can_run_again(admin):
    from app.database.seed import seed_admin
    from app.database.session import SessionLocal
    from app.models.user import User

    session = SessionLocal()
    try:
        seed_admin(session)
        admins = session.query(User).filter(User.email == admin.email).all()
        assert len(admins) == 1 and admins[0].role.value == "ADMIN"
    finally:
        session.close()
