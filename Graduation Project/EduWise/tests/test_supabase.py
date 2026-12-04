from sqlalchemy import text
from src.backend.app.core.database import engine

with engine.connect() as conn:
    result = conn.execute(text("""
        SELECT
            current_database(),
            current_user,
            current_schema(),
            inet_server_addr()
    """))
    print(result.fetchone())