from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.models.grade_record import GradeRecord
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.exam import Exam
from app.models.homework_assignment import HomeworkAssignment
from app.schemas.domain import GradeCreate, GradeUpdate
from app.services.common import commit_or_rollback, get_owned_assessment_for_update


def _assessment_for_grade(db, teacher_id, exam_id, homework_id):
    model, assessment_id = (Exam, exam_id) if exam_id is not None else (HomeworkAssignment, homework_id)
    return get_owned_assessment_for_update(db, model, assessment_id, teacher_id, missing_detail="Assessment not found")


def _validate_earned_marks(assessment, marks):
    maximum = assessment.total_marks if isinstance(assessment, Exam) else assessment.max_marks
    if maximum is not None and marks > maximum:
        raise HTTPException(422, "Obtained marks cannot exceed maximum marks")


def _validate_homework_status(exam_id, homework_status):
    if exam_id is not None and homework_status is not None:
        raise HTTPException(422, "homework_status can only be used with a homework grade")


def create_grade(db: Session, teacher_id, data: GradeCreate):
    student = db.query(Student).join(Student.teachers).filter(
        Student.id == data.student_id, Teacher.id == teacher_id,
    ).first()
    if student is None:
        raise HTTPException(404, "Student not found under this teacher")
    if (data.exam_id is None) == (data.homework_id is None):
        raise HTTPException(422, "Provide exactly one of exam_id or homework_id")
    assessment = _assessment_for_grade(db, teacher_id, data.exam_id, data.homework_id)
    _validate_homework_status(data.exam_id, data.homework_status)
    if student not in assessment.study_group.students:
        raise HTTPException(422, "Student is not assigned to the assessment's study group")
    _validate_earned_marks(assessment, data.marks_obtained)
    grade = GradeRecord(**data.model_dump())
    db.add(grade)
    try:
        commit_or_rollback(db)
    except IntegrityError as exc:
        raise HTTPException(409, "A grade already exists for this student and assessment") from exc
    db.refresh(grade)
    return grade

def list_grades(db: Session, teacher_id, student_id=None):
    q=db.query(GradeRecord).join(Student).join(Student.teachers).filter(Teacher.id==teacher_id)
    if student_id: q=q.filter(GradeRecord.student_id==student_id)
    return q.all()

def update_grade(db: Session, teacher_id, grade_id, data: GradeUpdate):
    grade = db.query(GradeRecord).join(Student).join(Student.teachers).filter(
        GradeRecord.id == grade_id, Teacher.id == teacher_id,
    ).first()
    if grade is None:
        raise HTTPException(404, "Grade record not found")
    values = data.model_dump(exclude_unset=True)
    _validate_homework_status(grade.exam_id, values.get("homework_status"))
    if "marks_obtained" in values:
        assessment = _assessment_for_grade(db, teacher_id, grade.exam_id, grade.homework_id)
        _validate_earned_marks(assessment, values["marks_obtained"])
        # The grade may have changed while we waited for the assessment lock.
        db.refresh(grade, with_for_update=True)
    for field, value in values.items():
        setattr(grade, field, value)
    commit_or_rollback(db)
    db.refresh(grade)
    return grade
