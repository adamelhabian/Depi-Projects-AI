from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.dependencies.auth import require_roles
from app.models.enums import UserRole
from app.schemas.auth import UserResponse
from app.services.admin_service import activate_teacher_account, all_teacher_dashboards

router = APIRouter(prefix="/admin", tags=["Admin"])


@router.patch(
    "/teachers/{teacher_id}/activate",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def activate_teacher(teacher_id: UUID, db: Session = Depends(get_db)):
    return activate_teacher_account(db, teacher_id)


@router.get(
    "/teachers/dashboards",
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def get_all_teacher_dashboards(db: Session = Depends(get_db)):
    return all_teacher_dashboards(db)
