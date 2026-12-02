from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import DATABASE_URL

engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    except Exception:
        # Errors that escape the request (e.g. an IntegrityError turned into a
        # 409 by app.core.errors) must not leave a half-done transaction behind.
        db.rollback()
        raise
    finally:
        db.close()
