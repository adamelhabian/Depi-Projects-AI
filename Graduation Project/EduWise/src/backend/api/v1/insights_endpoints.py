"""Dropout risk and student segmentation routes, beside the academic risk routes.

Same bearer token (``EDUWISE_RISK_TOKEN``) and the same coded 422 bodies as ``/api/v1/risk``:

* ``POST /api/v1/insights/dropout``: probability that a student drops out, with the top factors.
* ``POST /api/v1/insights/segment``: which learner profile the student belongs to.
* 503 ``MODEL_UNAVAILABLE`` when a trained pipeline cannot be loaded or used.
"""

import logging
from collections.abc import Callable

from fastapi import APIRouter, Depends, HTTPException
from pydantic import ConfigDict

from src.backend.api.v1.risk_endpoints import CodedValidationRoute, ErrorBody, require_risk_client
from src.machine_learning.preprocessing.dropout_risk_preprocessor import DropoutSnapshot, DayCount
from src.machine_learning.preprocessing.student_segmentation_preprocessor import StudentSegmentSnapshot

logger = logging.getLogger(__name__)


class DropoutFeatures(DropoutSnapshot):
    """Measurements for the dropout model. Omit what was not recorded; unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [
        {"student_id": "EF-1001", "attendance_rate": 0.5, "missed_sessions_count": 4, "fee_delayed_days": 20},
    ]})


class SegmentFeatures(StudentSegmentSnapshot):
    """Measurements for the segmentation model. Omit what was not recorded; unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [
        {"student_id": "EF-1001", "group_id": "group-1", "attendance_rate": 0.5, "missed_sessions_count": 4},
    ]})
    fee_delayed_days: DayCount | None = None  # unrecorded, not "paid on time"


router = APIRouter(
    prefix="/api/v1/insights",
    tags=["insights"],
    route_class=CodedValidationRoute,
    dependencies=[Depends(require_risk_client)],
    responses={
        401: {"description": "Missing or wrong bearer token."},
        422: {"model": ErrorBody, "description": "INSUFFICIENT_DATA, INVALID_STUDENT_DATA or INVALID_REQUEST."},
        503: {"model": ErrorBody, "description": "MODEL_UNAVAILABLE, or EDUWISE_RISK_TOKEN is not configured."},
    },
)


def _run(name: str, inference: Callable[[], dict]) -> dict:
    try:
        return inference()
    except Exception:
        logger.exception("%s model could not be loaded or used", name)
        raise HTTPException(503, {"code": "MODEL_UNAVAILABLE",
                                  "message": f"The {name} model is unavailable."}) from None


@router.post("/dropout")
def dropout(student: DropoutFeatures) -> dict:
    def infer() -> dict:
        from src.backend.services.student_insights_service import predict_dropout
        return predict_dropout(student.model_dump())

    return _run("dropout risk", infer)


@router.post("/segment")
def segment(student: SegmentFeatures) -> dict:
    def infer() -> dict:
        from src.backend.services.student_insights_service import predict_segment
        return predict_segment(student.model_dump())

    return _run("student segmentation", infer)
