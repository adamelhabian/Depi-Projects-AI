from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import ExamCreate,ExamUpdate,ExamOut
from app.services.exam_service import create_exam,list_exams,update_exam
router=APIRouter(prefix="/exams",tags=["Exams"])
@router.post("/groups/{group_id}",response_model=ExamOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("exams"))])
def create(group_id:UUID,payload:ExamCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_exam(db,tid,group_id,payload)
@router.get("/",response_model=list[ExamOut],dependencies=[Depends(require_secretary_permission("exams"))])
def listing(group_id:UUID|None=None,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_exams(db,tid,group_id)
@router.put("/{exam_id}",response_model=ExamOut,dependencies=[Depends(require_secretary_permission("exams"))])
def update(exam_id:UUID,payload:ExamUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_exam(db,tid,exam_id,payload)
