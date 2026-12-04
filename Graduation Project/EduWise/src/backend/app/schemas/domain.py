from datetime import datetime
from decimal import Decimal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field
from app.models.enums import AttendanceStatus, SessionStatus, PaymentMethod, PaymentStatus, FeePolicyType, ExamType, HomeworkStatus

class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

class StudentCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    phone: str | None = Field(default=None, max_length=20)
    school_grade: str | None = Field(default=None, max_length=150)
    parent_name: str | None = Field(default=None, max_length=150)
    parent_phone: str | None = Field(default=None, max_length=20)
class StudentUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=150)
    phone: str | None = None
    school_grade: str | None = None
    parent_name: str | None = None
    parent_phone: str | None = None
    is_active: bool | None = None
class StudentOut(ORMModel):
    id: UUID; full_name: str; phone: str | None; school_grade: str | None; parent_name: str | None; parent_phone: str | None; is_active: bool

class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = None
    grade_level: str = Field(max_length=100)
    subject: str = Field(max_length=100)
    max_students: int = Field(gt=0)
class GroupUpdate(BaseModel):
    name: str | None = None; description: str | None = None; grade_level: str | None = None; subject: str | None = None; max_students: int | None = Field(default=None, gt=0); is_active: bool | None = None
class GroupOut(ORMModel):
    id: UUID; name: str; description: str | None; grade_level: str; subject: str; max_students: int; is_active: bool; teacher_id: UUID

class SessionCreate(BaseModel):
    title: str; start_time: datetime; end_time: datetime; topic: str | None = None; notes: str | None = None
class SessionUpdate(BaseModel):
    title: str | None = None; start_time: datetime | None = None; end_time: datetime | None = None; topic: str | None = None; notes: str | None = None; status: SessionStatus | None = None
class SessionOut(ORMModel):
    id: UUID; title: str; start_time: datetime; end_time: datetime; topic: str | None; notes: str | None; status: SessionStatus; study_group_id: UUID

class AttendanceCreate(BaseModel):
    student_id: UUID; status: AttendanceStatus = AttendanceStatus.PRESENT; behavior_note: str | None = None
class AttendanceUpdate(BaseModel):
    status: AttendanceStatus | None = None; behavior_note: str | None = None
class AttendanceOut(ORMModel):
    id: UUID; student_id: UUID; lesson_session_id: UUID; status: AttendanceStatus; behavior_note: str | None; recorded_at: datetime

class FeePolicyCreate(BaseModel):
    name: str; policy_type: FeePolicyType; amount: Decimal = Field(gt=0); description: str | None = None
class FeePolicyUpdate(BaseModel):
    name: str | None = None; policy_type: FeePolicyType | None = None; amount: Decimal | None = Field(default=None, gt=0); description: str | None = None
class FeePolicyOut(ORMModel):
    id: UUID; name: str; policy_type: FeePolicyType; amount: Decimal; description: str | None; teacher_id: UUID
class FeeAssignmentCreate(BaseModel):
    custom_amount: Decimal | None = Field(default=None, gt=0)

class PaymentCreate(BaseModel):
    student_id: UUID; amount: Decimal = Field(gt=0); payment_method: PaymentMethod; status: PaymentStatus = PaymentStatus.PAID; reference: str | None = None
class PaymentOut(ORMModel):
    id: UUID; student_id: UUID; amount: Decimal; payment_method: PaymentMethod; status: PaymentStatus; reference: str | None; recorded_at: datetime; paid_at: datetime | None; recorded_by: UUID | None

class HomeworkCreate(BaseModel):
    title: str; description: str | None = None; due_date: datetime | None = None; max_marks: Decimal | None = Field(default=None, gt=0)
class HomeworkUpdate(BaseModel):
    title: str | None = None; description: str | None = None; due_date: datetime | None = None; max_marks: Decimal | None = None; is_active: bool | None = None
class HomeworkOut(ORMModel):
    id: UUID; title: str; description: str | None; due_date: datetime | None; assigned_at: datetime; max_marks: Decimal | None; is_active: bool; study_group_id: UUID

class ExamCreate(BaseModel):
    title: str; exam_type: ExamType; exam_date: datetime; total_marks: Decimal = Field(gt=0)
class ExamUpdate(BaseModel):
    title: str | None = None; exam_type: ExamType | None = None; exam_date: datetime | None = None; total_marks: Decimal | None = Field(default=None, gt=0)
class ExamOut(ORMModel):
    id: UUID; title: str; exam_type: ExamType; exam_date: datetime; total_marks: Decimal; study_group_id: UUID

class GradeCreate(BaseModel):
    student_id: UUID; exam_id: UUID | None = None; homework_id: UUID | None = None; marks_obtained: Decimal = Field(ge=0); homework_status: HomeworkStatus | None = None; note: str | None = None
class GradeUpdate(BaseModel):
    marks_obtained: Decimal | None = Field(default=None, ge=0); homework_status: HomeworkStatus | None = None; note: str | None = None
class GradeOut(ORMModel):
    id: UUID; student_id: UUID; exam_id: UUID | None; homework_id: UUID | None; marks_obtained: Decimal; homework_status: HomeworkStatus | None; note: str | None
