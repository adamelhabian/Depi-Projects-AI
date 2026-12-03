from uuid import UUID
from fastapi import APIRouter,Depends,status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import SessionCreate,SessionUpdate,SessionOut
from app.services.lesson_session_service import create_session,list_sessions,get_session,update_session,delete_session
router=APIRouter(prefix="/lesson-sessions",tags=["Lesson Sessions"])
@router.post("/groups/{group_id}",response_model=SessionOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("attendance"))])
def create(group_id:UUID,payload:SessionCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_session(db,tid,group_id,payload)
@router.get("/groups/{group_id}",response_model=list[SessionOut],dependencies=[Depends(require_secretary_permission("attendance"))])
def listing(group_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_sessions(db,tid,group_id)
@router.put("/{session_id}",response_model=SessionOut,dependencies=[Depends(require_secretary_permission("attendance"))])
def update(session_id:UUID,payload:SessionUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_session(db,tid,session_id,payload)


@router.delete("/{session_id}",status_code=status.HTTP_200_OK,dependencies=[Depends(require_secretary_permission("attendance"))])
def delete(session_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)):
    return delete_session(db,tid,session_id)
