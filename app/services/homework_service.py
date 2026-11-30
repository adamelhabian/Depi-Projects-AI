from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.homework_assignment import HomeworkAssignment
from app.models.study_group import StudyGroup
from app.schemas.domain import HomeworkCreate, HomeworkUpdate

def create_homework(db: Session, teacher_id, group_id, data: HomeworkCreate):
    group=db.query(StudyGroup).filter_by(id=group_id,teacher_id=teacher_id).first()
    if not group: raise HTTPException(404,"Study group not found")
    obj=HomeworkAssignment(**data.model_dump(),study_group_id=group_id); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_homework(db: Session, teacher_id, group_id=None):
    q=db.query(HomeworkAssignment).join(StudyGroup).filter(StudyGroup.teacher_id==teacher_id)
    if group_id: q=q.filter(HomeworkAssignment.study_group_id==group_id)
    return q.all()
def update_homework(db: Session, teacher_id, homework_id, data: HomeworkUpdate):
    obj=db.query(HomeworkAssignment).join(StudyGroup).filter(HomeworkAssignment.id==homework_id,StudyGroup.teacher_id==teacher_id).first()
    if not obj: raise HTTPException(404,"Homework not found")
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
