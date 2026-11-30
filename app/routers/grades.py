from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import GradeCreate,GradeUpdate,GradeOut
from app.services.grade_service import create_grade,list_grades,update_grade
router=APIRouter(prefix="/grades",tags=["Grades"])
@router.post("/",response_model=GradeOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("grades"))])
def create(payload:GradeCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_grade(db,tid,payload)
@router.get("/",response_model=list[GradeOut],dependencies=[Depends(require_secretary_permission("grades"))])
def listing(student_id:UUID|None=None,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_grades(db,tid,student_id)
@router.put("/{grade_id}",response_model=GradeOut,dependencies=[Depends(require_secretary_permission("grades"))])
def update(grade_id:UUID,payload:GradeUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_grade(db,tid,grade_id,payload)
