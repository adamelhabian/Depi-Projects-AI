from fastapi import HTTPException
from sqlalchemy.orm import Session, joinedload
from sqlalchemy.exc import IntegrityError
from app.core.security import hash_password
from app.models.enums import UserRole
from app.models.secretary import Secretary
from app.models.teacher import Teacher
from app.models.user import User
from app.schemas.auth import SecretaryCreate


def create_secretary(db: Session, teacher_user: User, data: SecretaryCreate) -> Secretary:
    teacher = db.query(Teacher).filter(Teacher.id == teacher_user.id).first()
    if teacher is None:
        raise HTTPException(status_code=403, detail="Teacher profile was not found")
    email = str(data.email).strip().lower()
    if db.query(User.id).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="Email is already registered")
    user = User(full_name=data.full_name.strip(), email=email,
                password_hash=hash_password(data.password), role=UserRole.SECRETARY,
                is_active=True)
    try:
        db.add(user); db.flush()
        secretary = Secretary(id=user.id, teacher_id=teacher.id, permissions={})
        db.add(secretary); db.commit()
        return db.query(Secretary).options(joinedload(Secretary.user)).filter(Secretary.id == user.id).one()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Email is already registered") from exc
    except Exception:
        db.rollback(); raise


def list_secretaries(db: Session, teacher_id):
    return db.query(Secretary).options(joinedload(Secretary.user)).filter(Secretary.teacher_id == teacher_id).all()


def get_secretary(db: Session, teacher_id, secretary_id) -> Secretary:
    secretary = (
        db.query(Secretary)
        .options(joinedload(Secretary.user))
        .filter(Secretary.id == secretary_id, Secretary.teacher_id == teacher_id)
        .first()
    )
    if not secretary:
        raise HTTPException(status_code=404, detail="Secretary not found")
    return secretary


def get_secretary_for_user(db: Session, user_id) -> Secretary:
    secretary = (
        db.query(Secretary)
        .options(joinedload(Secretary.user))
        .filter(Secretary.id == user_id)
        .first()
    )
    if not secretary:
        raise HTTPException(status_code=404, detail="Secretary profile not found")
    return secretary


def update_secretary_permissions(db: Session, teacher_id, secretary_id, permissions: dict):
    secretary = db.query(Secretary).filter(Secretary.id == secretary_id, Secretary.teacher_id == teacher_id).first()
    if not secretary:
        raise HTTPException(status_code=404, detail="Secretary not found")
    allowed = {"students", "study_groups", "attendance", "payments", "homework", "exams", "grades"}
    if set(permissions) - allowed:
        raise HTTPException(status_code=422, detail=f"Allowed permission keys: {', '.join(sorted(allowed))}")
    secretary.permissions = {key: value is True for key, value in permissions.items()}
    try:
        db.commit(); db.refresh(secretary); return secretary
    except Exception:
        db.rollback(); raise


def set_secretary_status(db: Session, teacher_id, secretary_id, is_active: bool):
    secretary = db.query(Secretary).filter(Secretary.id == secretary_id, Secretary.teacher_id == teacher_id).first()
    if not secretary:
        raise HTTPException(status_code=404, detail="Secretary not found")
    secretary.user.is_active = is_active
    try:
        db.commit(); db.refresh(secretary); return secretary
    except Exception:
        db.rollback(); raise
