from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.payment_transaction import PaymentTransaction
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.enums import PaymentStatus
from app.schemas.domain import PaymentCreate

def create_payment(db: Session, teacher_id, recorded_by, data: PaymentCreate):
    student=db.query(Student).join(Student.teachers).filter(Student.id==data.student_id,Teacher.id==teacher_id).first()
    if not student: raise HTTPException(404,"Student not found under this teacher")
    paid_at=datetime.now(timezone.utc) if data.status==PaymentStatus.PAID else None
    obj=PaymentTransaction(**data.model_dump(),recorded_by=recorded_by.id,paid_at=paid_at); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_payments(db: Session, teacher_id, student_id=None):
    q=db.query(PaymentTransaction).join(PaymentTransaction.student).join(Student.teachers).filter(Teacher.id==teacher_id)
    if student_id: q=q.filter(PaymentTransaction.student_id==student_id)
    return q.order_by(PaymentTransaction.recorded_at.desc()).all()
def get_payment(db: Session, teacher_id, payment_id):
    obj=db.query(PaymentTransaction).join(PaymentTransaction.student).join(Student.teachers).filter(PaymentTransaction.id==payment_id,Teacher.id==teacher_id).first()
    if not obj: raise HTTPException(404,"Payment not found")
    return obj
