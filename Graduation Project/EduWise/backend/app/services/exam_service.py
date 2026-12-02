from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.exam import Exam
from app.models.grade_record import GradeRecord
from app.models.study_group import StudyGroup
from app.schemas.domain import ExamCreate, ExamUpdate
from app.services.common import commit_or_rollback, get_owned_assessment_for_update, require_marks_cover_grades

def create_exam(db: Session, teacher_id, group_id, data: ExamCreate):
    group=db.query(StudyGroup).filter_by(id=group_id,teacher_id=teacher_id).first()
    if not group: raise HTTPException(404,"Study group not found")
    obj=Exam(**data.model_dump(),study_group_id=group_id); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_exams(db: Session, teacher_id, group_id=None):
    q=db.query(Exam).join(StudyGroup).filter(StudyGroup.teacher_id==teacher_id)
    if group_id: q=q.filter(Exam.study_group_id==group_id)
    return q.all()
def update_exam(db: Session, teacher_id, exam_id, data: ExamUpdate):
    exam = get_owned_assessment_for_update(db, Exam, exam_id, teacher_id, missing_detail="Exam not found")
    values = data.model_dump(exclude_unset=True)
    if "total_marks" in values:
        require_marks_cover_grades(db, GradeRecord.exam_id, exam.id, values["total_marks"])
    for field, value in values.items():
        setattr(exam, field, value)
    commit_or_rollback(db)
    db.refresh(exam)
    return exam
