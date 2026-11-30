"""Create the initial administrator account. Safe to run more than once."""
import os

from dotenv import load_dotenv
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.database.session import SessionLocal
from app.models.enums import UserRole
from app.models.user import User

load_dotenv()

ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "minaelhamem@gmail.com").strip().lower()
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "12345678")
ADMIN_FULL_NAME = os.getenv("ADMIN_FULL_NAME", "System Administrator")


def seed_admin(db: Session) -> None:
    admin = db.query(User).filter(User.email == ADMIN_EMAIL).first()
    if admin:
        # Never silently treat a Teacher/Secretary account as the system Admin.
        if admin.role != UserRole.ADMIN:
            raise RuntimeError(
                f"{ADMIN_EMAIL} is already registered with role {admin.role.value}; "
                "choose a different ADMIN_EMAIL or resolve the account manually."
            )
        # Do not overwrite an existing Admin password on reruns.
        print(f"Admin already exists: {ADMIN_EMAIL}")
        return

    admin = User(
        full_name=ADMIN_FULL_NAME,
        email=ADMIN_EMAIL,
        password_hash=hash_password(ADMIN_PASSWORD),
        role=UserRole.ADMIN,
        is_active=True,
    )
    db.add(admin)
    db.commit()
    print(f"Admin created successfully: {ADMIN_EMAIL}")


if __name__ == "__main__":
    session = SessionLocal()
    try:
        seed_admin(session)
    finally:
        session.close()
