from uuid import UUID

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError
from sqlalchemy.orm import Session

from app.core.security import decode_access_token
from app.database.session import get_db
from app.models.enums import UserRole
from app.models.user import User

bearer_scheme = HTTPBearer()


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    token = credentials.credentials
    credentials_error = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired authentication token",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = decode_access_token(token)
        if payload.get("type") != "access":
            raise credentials_error
        user_id = UUID(payload.get("sub", ""))
        token_role = payload.get("role")
    except (InvalidTokenError, ValueError, TypeError):
        raise credentials_error

    user = db.query(User).filter(User.id == user_id).first()
    if user is None or not user.is_active or user.role.value != token_role:
        raise credentials_error
    return user


def require_roles(*allowed_roles: UserRole):
    def role_checker(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to perform this action",
            )
        return current_user
    return role_checker


def require_secretary_permission(permission_key: str):
    """Dependency for secretary-only module permissions stored in permissions JSON.

    Admins and teachers are not restricted by a secretary permission flag;
    secretary users must have the requested key set to True.
    """
    def permission_checker(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role == UserRole.SECRETARY:
            profile = current_user.secretary_profile
            permissions = profile.permissions if profile else {}
            if permissions.get(permission_key) is not True:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Secretary permission required: {permission_key}",
                )
        return current_user
    return permission_checker
