from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.dependencies.auth import require_roles
from app.models.enums import UserRole
from app.schemas.auth import UserResponse
from app.services.admin_service import all_teacher_dashboards, list_users, set_teacher_account_status

router = APIRouter(prefix="/admin", tags=["Admin"])


@router.patch(
    "/teachers/{teacher_id}/activate",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def activate_teacher(teacher_id: UUID, db: Session = Depends(get_db)):
    return set_teacher_account_status(db, teacher_id, is_active=True)


@router.patch(
    "/teachers/{teacher_id}/deactivate",
    response_model=UserResponse,
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def deactivate_teacher(teacher_id: UUID, db: Session = Depends(get_db)):
    return set_teacher_account_status(db, teacher_id, is_active=False)


@router.get(
    "/users",
    response_model=list[UserResponse],
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def get_users(db: Session = Depends(get_db)):
    return list_users(db)


@router.get(
    "/teachers/dashboards",
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)
def get_all_teacher_dashboards(db: Session = Depends(get_db)):
    return all_teacher_dashboards(db)
