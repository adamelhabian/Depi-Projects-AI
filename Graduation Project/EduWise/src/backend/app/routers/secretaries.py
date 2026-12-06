from uuid import UUID
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session, joinedload
from app.database.session import get_db
from app.dependencies.auth import require_roles
from app.dependencies.ownership import get_teacher_scope
from app.models.enums import UserRole
from app.models.user import User
from app.models.secretary import Secretary
from app.schemas.auth import SecretaryCreate, SecretaryResponse
from app.services.secretary_service import (
    create_secretary,
    get_secretary,
    get_secretary_for_user,
    list_secretaries,
    set_secretary_status,
    update_secretary_permissions,
)
from pydantic import BaseModel

router=APIRouter(prefix="/secretaries",tags=["Secretaries"])
class PermissionsUpdate(BaseModel): permissions: dict[str,bool]
class StatusUpdate(BaseModel): is_active: bool

def _out(s):
    return SecretaryResponse(
        id=s.id,
        full_name=s.user.full_name,
        email=s.user.email,
        role=s.user.role.value,
        teacher_id=s.teacher_id,
        is_active=s.user.is_active,
        permissions=dict(s.permissions or {}),
    )

@router.post("/",response_model=SecretaryResponse,status_code=status.HTTP_201_CREATED)
def add_secretary(payload:SecretaryCreate,db:Session=Depends(get_db),teacher:User=Depends(require_roles(UserRole.TEACHER))):
    return _out(create_secretary(db,teacher,payload))

@router.get("/",response_model=list[SecretaryResponse],dependencies=[Depends(require_roles(UserRole.TEACHER))])
def get_secretaries(db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)):
    return [_out(s) for s in list_secretaries(db,teacher_id)]

@router.get("/me", response_model=SecretaryResponse)
def get_my_secretary_profile(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.SECRETARY)),
):
    return _out(get_secretary_for_user(db, current_user.id))

@router.get("/{secretary_id}", response_model=SecretaryResponse, dependencies=[Depends(require_roles(UserRole.TEACHER))])
def get_secretary_detail(
    secretary_id: UUID,
    db: Session = Depends(get_db),
    teacher_id=Depends(get_teacher_scope),
):
    return _out(get_secretary(db, teacher_id, secretary_id))

@router.patch("/{secretary_id}/permissions",response_model=SecretaryResponse)
def update_permissions(secretary_id: UUID, payload:PermissionsUpdate, db:Session=Depends(get_db), teacher_id=Depends(get_teacher_scope), _=Depends(require_roles(UserRole.TEACHER))):
    s=update_secretary_permissions(db,teacher_id,secretary_id,payload.permissions)
    s=db.query(Secretary).options(joinedload(Secretary.user)).filter_by(id=s.id).one(); return _out(s)

@router.patch("/{secretary_id}/status",response_model=SecretaryResponse)
def update_status(secretary_id: UUID,payload:StatusUpdate,db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope),_ = Depends(require_roles(UserRole.TEACHER))):
    s=set_secretary_status(db,teacher_id,secretary_id,payload.is_active)
    s=db.query(Secretary).options(joinedload(Secretary.user)).filter_by(id=s.id).one(); return _out(s)
