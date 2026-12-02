from fastapi import HTTPException, status
from sqlalchemy.orm import Session
from app.models.enums import UserRole
from app.models.grade_record import GradeRecord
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


def get_owned_assessment_for_update(db: Session, model, assessment_id, teacher_id, *, missing_detail):
    # Grade writes and changes to the assessment maximum lock the same row.
    assessment = (
        db.query(model)
        .filter(model.id == assessment_id, model.study_group.has(teacher_id=teacher_id))
        .populate_existing()
        .with_for_update()
        .first()
    )
    if assessment is None:
        raise HTTPException(404, missing_detail)
    return assessment


def require_marks_cover_grades(db: Session, assessment_column, assessment_id, maximum):
    # A locking read sees the latest grade, even if an earlier query already
    # established a read snapshot before the assessment lock was acquired.
    higher_grade = (
        db.query(GradeRecord.id)
        .filter(assessment_column == assessment_id, GradeRecord.marks_obtained > maximum)
        .with_for_update()
        .first()
    )
    if higher_grade is not None:
        raise HTTPException(422, "Maximum marks cannot be lower than a recorded grade")


def commit_or_rollback(db: Session):
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
