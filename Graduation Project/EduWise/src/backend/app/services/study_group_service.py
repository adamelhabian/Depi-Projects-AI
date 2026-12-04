from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.study_group import StudyGroup
from app.models.student import Student
from app.models.teacher import Teacher
from app.schemas.domain import GroupCreate, GroupUpdate

def create_group(db: Session, teacher_id, data: GroupCreate):
    obj=StudyGroup(**data.model_dump(), teacher_id=teacher_id); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise

def list_groups(db: Session, teacher_id): return db.query(StudyGroup).filter_by(teacher_id=teacher_id).all()
def get_group(db: Session, teacher_id, group_id):
    obj=db.query(StudyGroup).filter_by(id=group_id, teacher_id=teacher_id).first()
    if not obj: raise HTTPException(404,"Study group not found")
    return obj
def update_group(db: Session, teacher_id, group_id, data: GroupUpdate):
    obj=get_group(db,teacher_id,group_id)
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def add_student(db: Session, teacher_id, group_id, student_id):
    group=get_group(db,teacher_id,group_id)
    student=db.query(Student).join(Student.teachers).filter(Student.id==student_id, Teacher.id==teacher_id).first()
    if not student: raise HTTPException(404,"Student not found under this teacher")
    if student in group.students: raise HTTPException(409,"Student is already in this group")
    if len(group.students)>=group.max_students: raise HTTPException(409,"Study group is full")
    group.students.append(student)
    try: db.commit(); db.refresh(group); return group
    except Exception: db.rollback(); raise
def remove_student(db: Session, teacher_id, group_id, student_id):
    group=get_group(db,teacher_id,group_id)
    student=next((s for s in group.students if s.id==student_id),None)
    if not student: raise HTTPException(404,"Student is not in this group")
    group.students.remove(student)
    try: db.commit(); return {"message":"Student removed from group"}
    except Exception: db.rollback(); raise
