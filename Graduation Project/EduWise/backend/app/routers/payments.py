from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import get_current_user,require_secretary_permission
from app.models.user import User
from app.schemas.domain import PaymentConfirmation, PaymentCreate, PaymentOut
from app.services.payment_service import confirm_payment, create_payment, get_payment, list_payments
router=APIRouter(prefix="/payments",tags=["Payments"])
@router.post("/",response_model=PaymentOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("payments"))])
def create(payload:PaymentCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope),user:User=Depends(get_current_user)): return create_payment(db,tid,user,payload)
@router.get("/",response_model=list[PaymentOut],dependencies=[Depends(require_secretary_permission("payments"))])
def listing(student_id:UUID|None=None,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_payments(db,tid,student_id)
@router.get("/{payment_id}",response_model=PaymentOut,dependencies=[Depends(require_secretary_permission("payments"))])
def get_one(payment_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return get_payment(db,tid,payment_id)


@router.patch(
    "/{payment_id}",
    response_model=PaymentOut,
    dependencies=[Depends(require_secretary_permission("payments"))],
)
def confirm(
    payment_id: UUID,
    payload: PaymentConfirmation | None = None,
    db: Session = Depends(get_db),
    tid=Depends(get_teacher_scope),
):
    """Confirm a pending payment and return the original confirmation on retry."""
    return confirm_payment(db, tid, payment_id)
