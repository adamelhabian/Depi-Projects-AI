from fastapi import HTTPException, status
from sqlalchemy.orm import Session
from app.models.enums import UserRole
from app.models.secretary import Secretary
from app.models.teacher import Teacher
from app.models.user import User


def get_owner_teacher_id(db: Session, user: User):
    if user.role == UserRole.TEACHER:
        teacher = db.query(Teacher).filter(Teacher.id == user.id).first()
        if not teacher:
            raise HTTPException(status_code=403, detail="Teacher profile not found")
        return teacher.id
    if user.role == UserRole.SECRETARY:
        secretary = db.query(Secretary).filter(Secretary.id == user.id).first()
        if not secretary:
            raise HTTPException(status_code=403, detail="Secretary profile not found")
        return secretary.teacher_id
    raise HTTPException(status_code=403, detail="This operation is not available for this role")


def get_teacher_owned(db: Session, model, object_id, teacher_id, owner_field="teacher_id"):
    obj = db.query(model).filter(model.id == object_id).first()
    if obj is None or getattr(obj, owner_field) != teacher_id:
        raise HTTPException(status_code=404, detail="Resource not found")
    return obj


def commit_or_rollback(db: Session):
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
