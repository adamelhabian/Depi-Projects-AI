from sqlalchemy.orm import Session

from app.core.security import verify_password, create_access_token
from app.models.user import User


def login_user(db: Session, email: str, password: str) -> str | None:
    user = db.query(User).filter(User.email == email.strip().lower()).first()
    if user is None or not user.is_active:
        return None
    if not verify_password(password, user.password_hash):
        return None
    return create_access_token(user_id=user.id, role=user.role.value)
