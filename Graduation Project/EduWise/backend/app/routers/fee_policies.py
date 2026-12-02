from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import FeePolicyCreate,FeePolicyUpdate,FeePolicyOut,FeeAssignmentCreate,FeeAssignmentOut
from app.services.fee_policy_service import create_policy,list_policies,get_policy,update_policy,assign_policy
router=APIRouter(prefix="/fee-policies",tags=["Fee Policies"])
@router.post("/",response_model=FeePolicyOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("payments"))])
def create(payload:FeePolicyCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_policy(db,tid,payload)
@router.get("/",response_model=list[FeePolicyOut],dependencies=[Depends(require_secretary_permission("payments"))])
def listing(db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_policies(db,tid)
@router.put("/{policy_id}",response_model=FeePolicyOut,dependencies=[Depends(require_secretary_permission("payments"))])
def update(policy_id:UUID,payload:FeePolicyUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_policy(db,tid,policy_id,payload)
@router.post("/{policy_id}/students/{student_id}",response_model=FeeAssignmentOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("payments"))])
def assign(policy_id:UUID,student_id:UUID,payload:FeeAssignmentCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return assign_policy(db,tid,policy_id,student_id,payload)
