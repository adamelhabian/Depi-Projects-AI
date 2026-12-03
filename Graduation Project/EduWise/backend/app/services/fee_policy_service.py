from fastapi import HTTPException
from sqlalchemy.orm import Session
from app.models.fee_policy import FeePolicy
from app.models.student import Student
from app.models.teacher import Teacher
from app.models.associations.student_fee_policy import StudentFeePolicy
from app.schemas.domain import FeePolicyCreate, FeePolicyUpdate, FeeAssignmentCreate

def create_policy(db: Session, teacher_id, data: FeePolicyCreate):
    obj=FeePolicy(**data.model_dump(),teacher_id=teacher_id); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def list_policies(db: Session, teacher_id): return db.query(FeePolicy).filter_by(teacher_id=teacher_id).all()
def get_policy(db: Session, teacher_id, policy_id):
    obj=db.query(FeePolicy).filter_by(id=policy_id,teacher_id=teacher_id).first()
    if not obj: raise HTTPException(404,"Fee policy not found")
    return obj
def update_policy(db: Session, teacher_id, policy_id, data: FeePolicyUpdate):
    obj=get_policy(db,teacher_id,policy_id)
    for k,v in data.model_dump(exclude_unset=True).items(): setattr(obj,k,v)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
def assign_policy(db: Session, teacher_id, policy_id, student_id, data: FeeAssignmentCreate):
    policy=get_policy(db,teacher_id,policy_id)
    student=db.query(Student).join(Student.teachers).filter(Student.id==student_id,Teacher.id==teacher_id).first()
    if not student: raise HTTPException(404,"Student not found under this teacher")
    active=db.query(StudentFeePolicy).filter_by(student_id=student_id,fee_policy_id=policy_id,is_active=True).first()
    if active: raise HTTPException(409,"This fee policy is already active for this student")
    obj=StudentFeePolicy(student_id=student_id,fee_policy_id=policy_id,custom_amount=data.custom_amount); db.add(obj)
    try: db.commit(); db.refresh(obj); return obj
    except Exception: db.rollback(); raise
