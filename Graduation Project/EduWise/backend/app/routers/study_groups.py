from uuid import UUID
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.ownership import get_teacher_scope
from app.dependencies.auth import require_secretary_permission
from app.schemas.domain import GroupCreate,GroupUpdate,GroupOut,StudentOut
from app.services.study_group_service import create_group,list_groups,get_group,update_group,add_student,remove_student
router=APIRouter(prefix="/study-groups",tags=["Study Groups"])
@router.post("/",response_model=GroupOut,status_code=status.HTTP_201_CREATED,dependencies=[Depends(require_secretary_permission("study_groups"))])
def create(payload:GroupCreate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return create_group(db,tid,payload)
@router.get("/",response_model=list[GroupOut],dependencies=[Depends(require_secretary_permission("study_groups"))])
def listing(db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return list_groups(db,tid)
@router.get("/{group_id}/students",response_model=list[StudentOut],dependencies=[Depends(require_secretary_permission("study_groups"))])
def get_group_students(group_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)):
    group=get_group(db,tid,group_id)
    return group.students
@router.get("/{group_id}",response_model=GroupOut,dependencies=[Depends(require_secretary_permission("study_groups"))])
def get_one(group_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return get_group(db,tid,group_id)
@router.put("/{group_id}",response_model=GroupOut,dependencies=[Depends(require_secretary_permission("study_groups"))])
def update(group_id:UUID,payload:GroupUpdate,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return update_group(db,tid,group_id,payload)
@router.post("/{group_id}/students/{student_id}",response_model=GroupOut,dependencies=[Depends(require_secretary_permission("study_groups"))])
def add(group_id:UUID,student_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return add_student(db,tid,group_id,student_id)
@router.delete("/{group_id}/students/{student_id}",dependencies=[Depends(require_secretary_permission("study_groups"))])
def remove(group_id:UUID,student_id:UUID,db:Session=Depends(get_db),tid=Depends(get_teacher_scope)): return remove_student(db,tid,group_id,student_id)
