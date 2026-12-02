from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.grade_record import GradeRecord
from app.models.homework_assignment import HomeworkAssignment
from app.models.study_group import StudyGroup
from app.schemas.domain import HomeworkCreate, HomeworkUpdate
from app.services.common import commit_or_rollback, get_owned_assessment_for_update, require_marks_cover_grades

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
    homework = get_owned_assessment_for_update(
        db, HomeworkAssignment, homework_id, teacher_id, missing_detail="Homework not found",
    )
    values = data.model_dump(exclude_unset=True)
    maximum = values.get("max_marks")
    if maximum is not None:
        require_marks_cover_grades(db, GradeRecord.homework_id, homework.id, maximum)
    for field, value in values.items():
        setattr(homework, field, value)
    commit_or_rollback(db)
    db.refresh(homework)
    return homework
