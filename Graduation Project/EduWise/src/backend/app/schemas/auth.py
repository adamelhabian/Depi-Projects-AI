from pydantic import BaseModel, EmailStr, Field, ConfigDict
from uuid import UUID


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    full_name: str
    email: EmailStr
    role: str
    is_active: bool
    specialization: str | None = None
    permissions: dict[str, bool] | None = None


class SecretaryCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class SecretaryResponse(BaseModel):
    id: UUID
    full_name: str
    email: EmailStr
    role: str
    teacher_id: UUID
    is_active: bool
    permissions: dict[str, bool] = Field(default_factory=dict)
