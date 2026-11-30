from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.enums import UserRole
from app.models.teacher import Teacher
from app.models.user import User
from app.services.dashboard_service import teacher_dashboard


def activate_teacher_account(db: Session, teacher_id):
    teacher = (
        db.query(Teacher)
        .join(User, Teacher.id == User.id)
        .filter(Teacher.id == teacher_id, User.role == UserRole.TEACHER)
        .first()
    )
    if teacher is None:
        raise HTTPException(status_code=404, detail="Teacher not found")

    teacher.user.is_active = True
    try:
        db.commit()
        db.refresh(teacher.user)
        return teacher.user
    except Exception:
        db.rollback()
        raise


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
