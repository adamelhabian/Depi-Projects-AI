from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import AttendanceCreate,AttendanceUpdate,AttendanceOut
from app.services.attendance_service import record_attendance,list_attendance,update_attendance
router=APIRouter(prefix="/attendance",tags=["Attendance"])
@router.post("/sessions/{session_id}",response_model=AttendanceOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("attendance"))])
def create(session_id:UUID,payload:AttendanceCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return record_attendance(db,tid,session_id,payload)
@router.get("/",response_model=list[AttendanceOut],dependencies=[Depends(require_secretary_permission("attendance"))])
def listing(session_id:UUID|None=None,student_id:UUID|None=None,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_attendance(db,tid,session_id,student_id)
@router.put("/{record_id}",response_model=AttendanceOut,dependencies=[Depends(require_secretary_permission("attendance"))])
def update(record_id:UUID,payload:AttendanceUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_attendance(db,tid,record_id,payload)
