from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import HomeworkCreate,HomeworkUpdate,HomeworkOut
from app.services.homework_service import create_homework,list_homework,update_homework
router=APIRouter(prefix="/homework",tags=["Homework"])
@router.post("/groups/{group_id}",response_model=HomeworkOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("homework"))])
def create(group_id:UUID,payload:HomeworkCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_homework(db,tid,group_id,payload)
@router.get("/",response_model=list[HomeworkOut],dependencies=[Depends(require_secretary_permission("homework"))])
def listing(group_id:UUID|None=None,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_homework(db,tid,group_id)
@router.put("/{homework_id}",response_model=HomeworkOut,dependencies=[Depends(require_secretary_permission("homework"))])
def update(homework_id:UUID,payload:HomeworkUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_homework(db,tid,homework_id,payload)
