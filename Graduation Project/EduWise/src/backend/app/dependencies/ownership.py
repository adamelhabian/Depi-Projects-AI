from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.auth import get_current_user
from app.models.enums import UserRole
from app.models.user import User
from app.services.common import get_owner_teacher_id


def get_teacher_scope(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if current_user.role not in (UserRole.TEACHER, UserRole.SECRETARY):
        raise HTTPException(status_code=403, detail="Teacher or Secretary role required")
    return get_owner_teacher_id(db, current_user)
