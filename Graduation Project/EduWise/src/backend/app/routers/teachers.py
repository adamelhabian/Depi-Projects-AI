from fastapi import APIRouter, Depends, status
from app.dependencies.auth import require_roles
from app.models.enums import UserRole
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.auth import get_current_user
from app.models.user import User
from app.schemas.teacher import TeacherRegister, TeacherResponse
from app.services.teacher_service import register_teacher, get_teacher_profile
from app.services.common import get_owner_teacher_id

router = APIRouter(prefix="/teachers", tags=["Teachers"])

@router.post("/register", response_model=TeacherResponse, status_code=status.HTTP_201_CREATED)
def register(payload: TeacherRegister, db: Session = Depends(get_db)):
    user, profile = register_teacher(db, payload)
    return TeacherResponse(id=user.id, full_name=user.full_name, email=user.email,
        role=user.role.value, specialization=profile.specialization, is_active=user.is_active)

@router.get("/me", response_model=TeacherResponse)
def my_teacher_profile(db: Session = Depends(get_db), current_user: User = Depends(require_roles(UserRole.TEACHER))):
    profile = get_teacher_profile(db, current_user.id)
    return TeacherResponse(id=current_user.id, full_name=current_user.full_name,
        email=current_user.email, role=current_user.role.value,
        specialization=profile.specialization, is_active=current_user.is_active)
