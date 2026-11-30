from uuid import UUID
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import StudentCreate, StudentUpdate, StudentOut
from app.services.student_service import create_student,list_students,get_student,update_student,archive_student
router=APIRouter(prefix="/students",tags=["Students"])
@router.post("/",response_model=StudentOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("students"))])
def create(payload:StudentCreate,db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)): return create_student(db,teacher_id,payload)
@router.get("/",response_model=list[StudentOut],dependencies=[Depends(require_secretary_permission("students"))])
def list_all(db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)): return list_students(db,teacher_id)
@router.get("/{student_id}",response_model=StudentOut,dependencies=[Depends(require_secretary_permission("students"))])
def get_one(student_id:UUID,db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)): return get_student(db,teacher_id,student_id)
@router.put("/{student_id}",response_model=StudentOut,dependencies=[Depends(require_secretary_permission("students"))])
def update(student_id:UUID,payload:StudentUpdate,db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)): return update_student(db,teacher_id,student_id,payload)
@router.patch("/{student_id}/archive",response_model=StudentOut,dependencies=[Depends(require_secretary_permission("students"))])
def archive(student_id:UUID,db:Session=Depends(get_db),teacher_id=Depends(get_teacher_scope)): return archive_student(db,teacher_id,student_id)
