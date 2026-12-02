from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.dependencies.auth import require_roles
from app.dependencies.ownership import get_teacher_scope
from app.models.enums import UserRole
from app.services.dashboard_service import teacher_dashboard

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])

@router.get("/teacher", dependencies=[Depends(require_roles(UserRole.TEACHER))])
def get_teacher_dashboard(db: Session = Depends(get_db), teacher_id=Depends(get_teacher_scope)):
    return teacher_dashboard(db, teacher_id)
