from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.student import Student
from app.models.teacher import Teacher
from app.schemas.domain import StudentCreate, StudentUpdate

def create_student(db: Session, teacher_id, data: StudentCreate):
    teacher = db.query(Teacher).filter(Teacher.id == teacher_id).first()
    if not teacher: raise HTTPException(404, "Teacher not found")
    obj = Student(**data.model_dump()); obj.teachers.append(teacher)
    db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise

def list_students(db: Session, teacher_id):
    return db.query(Student).join(Student.teachers).filter(Teacher.id == teacher_id).all()

def get_student(db: Session, teacher_id, student_id):
    obj = db.query(Student).join(Student.teachers).filter(Teacher.id == teacher_id, Student.id == student_id).first()
    if not obj: raise HTTPException(404, "Student not found")
    return obj


def require_active_student(db: Session, teacher_id, student_id, *,
                           missing_detail="Student not found under this teacher"):
    # Hold the student row until the dependent write commits, so archiving and
    # work that requires an active student cannot pass each other.
    student = (
        db.query(Student)
        .filter(Student.id == student_id, Student.teachers.any(Teacher.id == teacher_id))
        .populate_existing()
        .with_for_update()
        .first()
    )
    if student is None:
        raise HTTPException(404, missing_detail)
    if not student.is_active:
        raise HTTPException(409, "Student is archived")
    return student


def update_student(db: Session, teacher_id, student_id, data: StudentUpdate):
    obj = get_student(db, teacher_id, student_id)
    for key, value in data.model_dump(exclude_unset=True).items(): setattr(obj, key, value)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise

def archive_student(db: Session, teacher_id, student_id):
    obj = get_student(db, teacher_id, student_id); obj.is_active = False
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
