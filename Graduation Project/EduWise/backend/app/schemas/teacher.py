from pydantic import BaseModel, EmailStr, Field, ConfigDict
from uuid import UUID


class TeacherRegister(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    specialization: str | None = Field(default=None, max_length=100)


class TeacherResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    full_name: str
    email: EmailStr
    role: str
    specialization: str | None
    is_active: bool
