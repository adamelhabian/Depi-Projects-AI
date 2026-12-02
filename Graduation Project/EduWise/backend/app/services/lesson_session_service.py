from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.lesson_session import LessonSession
from app.models.study_group import StudyGroup
from app.schemas.domain import SessionCreate, SessionUpdate

def create_session(db: Session, teacher_id, group_id, data: SessionCreate):
    group=db.query(StudyGroup).filter_by(id=group_id,teacher_id=teacher_id).first()
    if not group: raise HTTPException(404,"Study group not found")
    if data.end_time <= data.start_time: raise HTTPException(422,"end_time must be after start_time")
    obj=LessonSession(**data.model_dump(),study_group_id=group_id); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_sessions(db: Session, teacher_id, group_id):
    group=db.query(StudyGroup).filter_by(id=group_id,teacher_id=teacher_id).first()
    if not group: raise HTTPException(404,"Study group not found")
    return db.query(LessonSession).filter_by(study_group_id=group_id).all()
def get_session(db: Session, teacher_id, session_id):
    obj=db.query(LessonSession).join(StudyGroup).filter(LessonSession.id==session_id,StudyGroup.teacher_id==teacher_id).first()
    if not obj: raise HTTPException(404,"Lesson session not found")
    return obj
def update_session(db: Session, teacher_id, session_id, data: SessionUpdate):
    obj=get_session(db,teacher_id,session_id)
    values=data.model_dump(exclude_unset=True)
    start=values.get("start_time",obj.start_time); end=values.get("end_time",obj.end_time)
    if end<=start: raise HTTPException(422,"end_time must be after start_time")
    for k,v in values.items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise


def delete_session(db: Session, teacher_id, session_id):
    obj = get_session(db, teacher_id, session_id)
    try:
        db.delete(obj)
        db.commit()
        return {"message": "Lesson session deleted successfully"}
    except Exception:
        db.rollback()
        raise
