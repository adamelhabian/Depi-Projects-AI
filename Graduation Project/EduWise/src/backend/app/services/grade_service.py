from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.grade_record import GradeRecord
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.exam import Exam
from app.models.homework_assignment import HomeworkAssignment
from app.models.study_group import StudyGroup
from app.schemas.domain import GradeCreate, GradeUpdate

def _validate_assessment(db, teacher_id, data):
    if bool(data.exam_id) == bool(data.homework_id):
        raise HTTPException(422,"Provide exactly one of exam_id or homework_id")
    if data.exam_id:
        assessment=db.query(Exam).join(StudyGroup).filter(Exam.id==data.exam_id,StudyGroup.teacher_id==teacher_id).first()
    else:
        assessment=db.query(HomeworkAssignment).join(StudyGroup).filter(HomeworkAssignment.id==data.homework_id,StudyGroup.teacher_id==teacher_id).first()
    if not assessment: raise HTTPException(404,"Assessment not found")
    return assessment

def create_grade(db: Session, teacher_id, data: GradeCreate):
    student=db.query(Student).join(Student.teachers).filter(Student.id==data.student_id,Teacher.id==teacher_id).first()
    if not student: raise HTTPException(404,"Student not found under this teacher")
    assessment=_validate_assessment(db,teacher_id,data)
    if data.exam_id and data.homework_status is not None:
        raise HTTPException(422,"homework_status can only be used with a homework grade")
    if student not in assessment.study_group.students: raise HTTPException(422,"Student is not assigned to the assessment's study group")
    max_marks=assessment.total_marks if data.exam_id else assessment.max_marks
    if max_marks is not None and data.marks_obtained>max_marks: raise HTTPException(422,"Obtained marks cannot exceed maximum marks")
    obj=GradeRecord(**data.model_dump()); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception as exc:
        db.rollback()
        # Unique constraints prevent duplicate marks per student/assessment.
        from sqlalchemy.exc import IntegrityError
        if isinstance(exc,IntegrityError): raise HTTPException(409,"A grade already exists for this student and assessment")
        raise

def list_grades(db: Session, teacher_id, student_id=None):
    q=db.query(GradeRecord).join(Student).join(Student.teachers).filter(Teacher.id==teacher_id)
    if student_id: q=q.filter(GradeRecord.student_id==student_id)
    return q.all()

def update_grade(db: Session, teacher_id, grade_id, data: GradeUpdate):
    obj=db.query(GradeRecord).join(Student).join(Student.teachers).filter(GradeRecord.id==grade_id,Teacher.id==teacher_id).first()
    if not obj: raise HTTPException(404,"Grade record not found")
    values=data.model_dump(exclude_unset=True)
    if "marks_obtained" in values:
        assessment=obj.exam or obj.homework
        maximum=assessment.total_marks if obj.exam else assessment.max_marks
        if maximum is not None and values["marks_obtained"]>maximum: raise HTTPException(422,"Obtained marks cannot exceed maximum marks")
    for k,v in values.items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
