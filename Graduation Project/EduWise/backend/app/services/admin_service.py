from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.enums import UserRole
from app.models.teacher import Teacher
from app.models.user import User
from app.services.common import commit_or_rollback
from app.services.dashboard_service import teacher_dashboard


def set_teacher_account_status(db: Session, teacher_id, *, is_active: bool):
    user = (
        db.query(User)
        .filter(User.id == teacher_id, User.role == UserRole.TEACHER, User.teacher_profile.has())
        .with_for_update()
        .first()
    )
    if user is None:
        raise HTTPException(status_code=404, detail="Teacher not found")

    user.is_active = is_active
    commit_or_rollback(db)
    db.refresh(user)
    return user


def list_users(db: Session):
    return db.query(User).order_by(User.full_name, User.id).all()


def all_teacher_dashboards(db: Session):
    teachers = (
        db.query(Teacher)
        .join(User, Teacher.id == User.id)
        .filter(User.role == UserRole.TEACHER)
        .order_by(User.full_name.asc())
        .all()
    )

    return [
        {
            "teacher": {
                "id": teacher.user.id,
                "full_name": teacher.user.full_name,
                "email": teacher.user.email,
                "specialization": teacher.specialization,
                "is_active": teacher.user.is_active,
            },
            "dashboard": teacher_dashboard(db, teacher.id),
        }
        for teacher in teachers
    ]
