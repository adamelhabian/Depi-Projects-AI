from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from app.core.timezones import as_utc
from app.models.enums import AttendanceStatus, SessionStatus, PaymentMethod, PaymentStatus, FeePolicyType, ExamType, HomeworkStatus

# Money and marks are Numeric(10, 2) columns: at most 8 digits before the point and 2 after.
PositiveDecimal = Annotated[Decimal, Field(gt=0, max_digits=10, decimal_places=2)]
NonNegativeDecimal = Annotated[Decimal, Field(ge=0, max_digits=10, decimal_places=2)]
# Every datetime is UTC: input offsets are converted (no offset means UTC) and
# output is ISO 8601 ending in "Z", e.g. 2026-12-10T08:00:00Z.
UTCTimestamp = Annotated[datetime, AfterValidator(as_utc)]

# Update (PUT) schemas are partial: omitted fields keep their stored value.
# Fields backed by NOT NULL columns are typed without "| None", so an explicit
# null is rejected with 422 instead of failing in the database; their None
# default only means "not sent". String limits mirror the Create schemas.

class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

class StudentCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    phone: str | None = Field(default=None, max_length=20)
    school_grade: str | None = Field(default=None, max_length=150)
    parent_name: str | None = Field(default=None, max_length=150)
    parent_phone: str | None = Field(default=None, max_length=20)
class StudentUpdate(BaseModel):
    full_name: str = Field(default=None, min_length=2, max_length=150)
    phone: str | None = Field(default=None, max_length=20)
    school_grade: str | None = Field(default=None, max_length=150)
    parent_name: str | None = Field(default=None, max_length=150)
    parent_phone: str | None = Field(default=None, max_length=20)
    is_active: bool = None
class StudentOut(ORMModel):
    id: UUID; full_name: str; phone: str | None; school_grade: str | None; parent_name: str | None; parent_phone: str | None; is_active: bool

class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    grade_level: str = Field(max_length=100)
    subject: str = Field(max_length=100)
    max_students: int = Field(gt=0)
class GroupUpdate(BaseModel):
    name: str = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    grade_level: str = Field(default=None, max_length=100)
    subject: str = Field(default=None, max_length=100)
    max_students: int = Field(default=None, gt=0)
    is_active: bool = None
class GroupOut(ORMModel):
    id: UUID; name: str; description: str | None; grade_level: str; subject: str; max_students: int; is_active: bool; teacher_id: UUID

class SessionCreate(BaseModel):
    title: str = Field(max_length=150); start_time: UTCTimestamp; end_time: UTCTimestamp; topic: str | None = None; notes: str | None = None
class SessionUpdate(BaseModel):
    title: str = Field(default=None, max_length=150)
    start_time: UTCTimestamp = None
    end_time: UTCTimestamp = None
    topic: str | None = None
    notes: str | None = None
    status: SessionStatus = None
class SessionOut(ORMModel):
    id: UUID; title: str; start_time: UTCTimestamp; end_time: UTCTimestamp; topic: str | None; notes: str | None; status: SessionStatus; study_group_id: UUID

class AttendanceCreate(BaseModel):
    student_id: UUID; status: AttendanceStatus = AttendanceStatus.PRESENT; behavior_note: str | None = None
class AttendanceUpdate(BaseModel):
    status: AttendanceStatus = None
    behavior_note: str | None = None
class AttendanceOut(ORMModel):
    id: UUID; student_id: UUID; lesson_session_id: UUID; status: AttendanceStatus; behavior_note: str | None; recorded_at: UTCTimestamp

class FeePolicyCreate(BaseModel):
    name: str = Field(max_length=100); policy_type: FeePolicyType; amount: PositiveDecimal; description: str | None = Field(default=None, max_length=500)
class FeePolicyUpdate(BaseModel):
    name: str = Field(default=None, max_length=100)
    policy_type: FeePolicyType = None
    amount: PositiveDecimal = None
    description: str | None = Field(default=None, max_length=500)
class FeePolicyOut(ORMModel):
    id: UUID; name: str; policy_type: FeePolicyType; amount: Decimal; description: str | None; teacher_id: UUID
class FeeAssignmentCreate(BaseModel):
    custom_amount: PositiveDecimal | None = None
class FeeAssignmentOut(ORMModel):
    id: UUID; student_id: UUID; fee_policy_id: UUID; assigned_at: UTCTimestamp; custom_amount: Decimal | None; is_active: bool

class PaymentCreate(BaseModel):
    student_id: UUID; amount: PositiveDecimal; payment_method: PaymentMethod; status: PaymentStatus = PaymentStatus.PAID; reference: str | None = Field(default=None, max_length=100)
class PaymentConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal[PaymentStatus.PAID] = PaymentStatus.PAID
class PaymentOut(ORMModel):
    id: UUID; student_id: UUID; amount: Decimal; payment_method: PaymentMethod; status: PaymentStatus; reference: str | None; recorded_at: UTCTimestamp; paid_at: UTCTimestamp | None; recorded_by: UUID | None

class HomeworkCreate(BaseModel):
    title: str = Field(max_length=150); description: str | None = None; due_date: UTCTimestamp | None = None; max_marks: PositiveDecimal | None = None
class HomeworkUpdate(BaseModel):
    title: str = Field(default=None, max_length=150)
    description: str | None = None
    due_date: UTCTimestamp | None = None
    max_marks: PositiveDecimal | None = None
    is_active: bool = None
class HomeworkOut(ORMModel):
    id: UUID; title: str; description: str | None; due_date: UTCTimestamp | None; assigned_at: UTCTimestamp; max_marks: Decimal | None; is_active: bool; study_group_id: UUID

class ExamCreate(BaseModel):
    title: str = Field(max_length=150); exam_type: ExamType; exam_date: UTCTimestamp; total_marks: PositiveDecimal
class ExamUpdate(BaseModel):
    title: str = Field(default=None, max_length=150)
    exam_type: ExamType = None
    exam_date: UTCTimestamp = None
    total_marks: PositiveDecimal = None
class ExamOut(ORMModel):
    id: UUID; title: str; exam_type: ExamType; exam_date: UTCTimestamp; total_marks: Decimal; study_group_id: UUID

class GradeCreate(BaseModel):
    student_id: UUID; exam_id: UUID | None = None; homework_id: UUID | None = None; marks_obtained: NonNegativeDecimal; homework_status: HomeworkStatus | None = None; note: str | None = Field(default=None, max_length=500)
class GradeUpdate(BaseModel):
    marks_obtained: NonNegativeDecimal = None
    homework_status: HomeworkStatus | None = None
    note: str | None = Field(default=None, max_length=500)
class GradeOut(ORMModel):
    id: UUID; student_id: UUID; exam_id: UUID | None; homework_id: UUID | None; marks_obtained: Decimal; homework_status: HomeworkStatus | None; note: str | None
