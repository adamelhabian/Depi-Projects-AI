"""Verify the configured database connection, including PostgreSQL metadata on Supabase."""
from sqlalchemy import text

from app.database.session import engine


def test_database_connection():
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT 1")) == 1
        if conn.dialect.name == "postgresql":
            database, user, schema, _address = conn.execute(text(
                "SELECT current_database(), current_user, current_schema(), inet_server_addr()"
            )).one()
            assert database and user and schema
