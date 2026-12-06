from fastapi import APIRouter, Depends, Form, HTTPException, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.dependencies.auth import get_current_user
from app.models.enums import UserRole
from app.models.user import User
from app.schemas.auth import TokenResponse, UserResponse
from app.services.auth_service import login_user

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post("/login", response_model=TokenResponse)
def login(
    username: str = Form(..., description="Your account email"),
    password: str = Form(...),
    db: Session = Depends(get_db),
):
    # The username field contains the user's email address.
    token = login_user(db, username, password)
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return TokenResponse(access_token=token)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(current_user: User = Depends(get_current_user)):
    # JWT access tokens are stateless; the client must discard its bearer token.
    return None


@router.get("/me", response_model=UserResponse)
def get_my_profile(current_user: User = Depends(get_current_user)):
    permissions = None
    specialization = None
    if current_user.role == UserRole.SECRETARY and current_user.secretary_profile is not None:
        permissions = dict(current_user.secretary_profile.permissions or {})
    elif current_user.role == UserRole.TEACHER and current_user.teacher_profile is not None:
        specialization = current_user.teacher_profile.specialization
    return UserResponse(
        id=current_user.id,
        full_name=current_user.full_name,
        email=current_user.email,
        role=current_user.role.value,
        is_active=current_user.is_active,
        specialization=specialization,
        permissions=permissions,
    )
