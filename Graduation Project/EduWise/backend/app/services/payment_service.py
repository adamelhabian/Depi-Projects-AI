from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.payment_transaction import PaymentTransaction
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.enums import PaymentStatus
from app.schemas.domain import PaymentCreate
from app.services.common import commit_or_rollback
from app.services.student_service import require_active_student

def create_payment(db: Session, teacher_id, recorded_by, data: PaymentCreate):
    require_active_student(db, teacher_id, data.student_id)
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


def confirm_payment(db: Session, teacher_id, payment_id):
    payment = get_payment(db, teacher_id, payment_id)
    require_active_student(db, teacher_id, payment.student_id)
    # Refresh with a locking read to see a confirmation committed while this
    # request was waiting for the student lock under MySQL REPEATABLE READ.
    db.refresh(payment, with_for_update=True)
    if payment.status == PaymentStatus.PENDING:
        payment.status = PaymentStatus.PAID
        payment.paid_at = datetime.now(timezone.utc)
        commit_or_rollback(db)
        db.refresh(payment)
    elif payment.status != PaymentStatus.PAID:
        raise HTTPException(409, "Only a pending payment can be confirmed")
    return payment
