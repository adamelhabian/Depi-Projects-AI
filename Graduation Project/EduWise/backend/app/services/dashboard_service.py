from datetime import datetime, timezone
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.study_group import StudyGroup
from app.models.payment_transaction import PaymentTransaction
from app.models.attendance_record import AttendanceRecord
from app.models.lesson_session import LessonSession
from app.models.enums import PaymentStatus, AttendanceStatus


def teacher_dashboard(db: Session, teacher_id):
    student_count = (db.query(func.count(Student.id)).join(Student.teachers)
                     .filter(Teacher.id == teacher_id, Student.is_active.is_(True)).scalar() or 0)
    group_count = db.query(func.count(StudyGroup.id)).filter(
        StudyGroup.teacher_id == teacher_id, StudyGroup.is_active.is_(True)
    ).scalar() or 0
    paid_total = (db.query(func.coalesce(func.sum(PaymentTransaction.amount), 0))
                  .join(PaymentTransaction.student).join(Student.teachers)
                  .filter(Teacher.id == teacher_id, PaymentTransaction.status == PaymentStatus.PAID)
                  .scalar())
    attendance_counts = (db.query(AttendanceRecord.status, func.count(AttendanceRecord.id))
                         .join(LessonSession).join(StudyGroup)
                         .filter(StudyGroup.teacher_id == teacher_id)
                         .group_by(AttendanceRecord.status).all())
    attendance = {status.value: count for status, count in attendance_counts}
    return {
        "active_students": student_count,
        "active_study_groups": group_count,
        "total_paid_amount": str(paid_total),
        "attendance_records": attendance,
    }
