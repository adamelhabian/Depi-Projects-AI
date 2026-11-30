from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.exam import Exam
from app.models.study_group import StudyGroup
from app.schemas.domain import ExamCreate, ExamUpdate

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
    obj=db.query(Exam).join(StudyGroup).filter(Exam.id==exam_id,StudyGroup.teacher_id==teacher_id).first()
    if not obj: raise HTTPException(404,"Exam not found")
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
