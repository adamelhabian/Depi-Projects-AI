from fastapi import HTTPException
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app.core.security import hash_password
from app.models.enums import UserRole
from app.models.teacher import Teacher
from app.models.user import User
from app.schemas.teacher import TeacherRegister


def register_teacher(db: Session, data: TeacherRegister):
    email = str(data.email).strip().lower()
    if db.query(User.id).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="Email is already registered")
    user = User(full_name=data.full_name.strip(), email=email,
                password_hash=hash_password(data.password), role=UserRole.TEACHER,
                is_active=False)
    try:
        db.add(user)
        db.flush()
        profile = Teacher(id=user.id, specialization=data.specialization)
        db.add(profile)
        db.commit()
        db.refresh(user)
        db.refresh(profile)
        return user, profile
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Email is already registered") from exc
    except Exception:
        db.rollback()
        raise


def get_teacher_profile(db: Session, user_id):
    profile = db.query(Teacher).filter(Teacher.id == user_id).first()
    if not profile:
        raise HTTPException(status_code=404, detail="Teacher profile not found")
    return profile
