"""Service boundary for AI automation HTTP routes.

The domain package owns workflow logic and persistence; this module exposes the
application service surface consumed by FastAPI routers.
"""
from functools import lru_cache
import logging
from pydantic import ValidationError
from fastapi import HTTPException

from src.ai_automation.automation_config import (
    AutomationConfig, Contract, Identifier, ShortText, TelegramID, load_automation_config,
)
from src.ai_automation.integrations.n8n_client import N8nDispatchError
from src.ai_automation.storage import (
    AutomationConflict, claim_alert, finish_alert, finish_homework_feedback,
    get_alert, get_homework, list_student_homework, normalize_phone,
    reserve_alert, resolve_telegram_chat_id, save_homework, upsert_telegram_link,
)
from src.ai_automation.workflows.alert_dispatcher import dispatch_student_alert, format_parent_alert
from src.ai_automation.workflows.homework_grader import (
    HomeworkSource, HomeworkSubmission, format_telegram_feedback, validate_homework_payload,
)
from .academic_risk_service import AcademicRiskService, InvalidStudentData

logger = logging.getLogger(__name__)

def get_config() -> AutomationConfig:
    try:
        return load_automation_config()
    except (OSError, ValidationError, UnicodeError):
        logger.error("Automation roster or rubrics could not be loaded")
        raise HTTPException(503, "Automation roster or rubrics are unavailable") from None

@lru_cache(maxsize=1)
def get_risk_service() -> AcademicRiskService:
    return AcademicRiskService()

def homework_context(source: HomeworkSource):
    config = get_config()
    for student_id, student in config.students.items():
        if student.student_telegram_id == source.telegram_user_id and source.assignment_code in student.assignments:
            return student_id, config.assignments[source.assignment_code]
    raise HTTPException(403, "Student account or assignment is not authorized")
