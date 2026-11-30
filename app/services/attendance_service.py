from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.attendance_record import AttendanceRecord
from app.models.lesson_session import LessonSession
from app.models.study_group import StudyGroup
from app.models.student import Student
from app.models.teacher import Teacher
from app.schemas.domain import AttendanceCreate, AttendanceUpdate

def record_attendance(db: Session, teacher_id, session_id, data: AttendanceCreate):
    session=db.query(LessonSession).join(StudyGroup).filter(LessonSession.id==session_id,StudyGroup.teacher_id==teacher_id).first()
    if not session: raise HTTPException(404,"Lesson session not found")
    student=db.query(Student).join(Student.teachers).filter(Student.id==data.student_id,Teacher.id==teacher_id).first()
    if not student or student not in session.study_group.students: raise HTTPException(404,"Student is not in this teacher's study group")
    existing=db.query(AttendanceRecord).filter_by(student_id=student.id,lesson_session_id=session_id).first()
    if existing: raise HTTPException(409,"Attendance has already been recorded for this student and session")
    obj=AttendanceRecord(student_id=student.id,lesson_session_id=session_id,status=data.status,behavior_note=data.behavior_note); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_attendance(db: Session, teacher_id, session_id=None, student_id=None):
    q=db.query(AttendanceRecord).join(LessonSession).join(StudyGroup).filter(StudyGroup.teacher_id==teacher_id)
    if session_id: q=q.filter(AttendanceRecord.lesson_session_id==session_id)
    if student_id: q=q.filter(AttendanceRecord.student_id==student_id)
    return q.order_by(AttendanceRecord.recorded_at.desc()).all()
def update_attendance(db: Session, teacher_id, record_id, data: AttendanceUpdate):
    obj=db.query(AttendanceRecord).join(LessonSession).join(StudyGroup).filter(AttendanceRecord.id==record_id,StudyGroup.teacher_id==teacher_id).first()
    if not obj: raise HTTPException(404,"Attendance record not found")
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
