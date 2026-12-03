from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.attendance_record import AttendanceRecord
from app.models.lesson_session import LessonSession
from app.models.study_group import StudyGroup
from app.schemas.domain import AttendanceCreate, AttendanceUpdate
from app.services.student_service import require_active_student

def record_attendance(db: Session, teacher_id, session_id, data: AttendanceCreate):
    session=db.query(LessonSession).join(StudyGroup).filter(LessonSession.id==session_id,StudyGroup.teacher_id==teacher_id).first()
    if not session: raise HTTPException(404,"Lesson session not found")
    missing_detail = "Student is not in this teacher's study group"
    student = require_active_student(db, teacher_id, data.student_id, missing_detail=missing_detail)
    if student not in session.study_group.students:
        raise HTTPException(404, missing_detail)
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
    require_active_student(db, teacher_id, obj.student_id)
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
