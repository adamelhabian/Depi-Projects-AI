"""Read-only student-segmentation routes for the website: segment one student or a list.

Same contract as ``risk_endpoints.py``: a bearer token in ``EDUWISE_SEGMENTATION_TOKEN``, nothing is
stored, and failures name themselves in ``detail.code``:

* 401, or 503 without a code: the token is missing or wrong, or ``EDUWISE_SEGMENTATION_TOKEN`` is unset.
* 422 ``INSUFFICIENT_DATA``: the snapshot holds no attendance or academic measurement.
* 422 ``INVALID_STUDENT_DATA``: a snapshot value has the wrong type or is out of range.
* 422 ``INVALID_REQUEST``: the body is not JSON, misses an object, or has keys that are not documented.
* 503 ``MODEL_UNAVAILABLE``: the trained pipeline cannot be loaded or used.

Segment ids are arbitrary and change when the model is retrained; use ``segment.key`` (high_performers,
average, struggling) and ``segment.rank`` (1 = best) in the interface, never the id.
"""

import logging
from collections.abc import Callable
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from src.backend.services.academic_risk_service import InvalidStudentData
from src.backend.services.student_segmentation_service import StudentSegmentationService
from src.machine_learning.preprocessing.student_segmentation_preprocessor import StudentSegmentSnapshot

from .ml_common import (
    STUDENT_MESSAGES, ErrorBody, Localized, coded_route, model_unavailable, require_token,
    student_error_code,
)

logger = logging.getLogger(__name__)

TOKEN_ENV = "EDUWISE_SEGMENTATION_TOKEN"
MAX_BATCH = 5000
MESSAGES = {code: message for code, message in STUDENT_MESSAGES.items() if code != "INVALID_IMPROVEMENTS"}


class SegmentationStudent(StudentSegmentSnapshot):
    """One student's measurements, as ``StudentSegmentSnapshot`` defines them.

    Rates are 0-1, scores 0-100, ``missed_sessions_count`` 0-8; omit what was not recorded.
    Unknown keys are rejected so a misspelt measurement cannot be dropped silently.
    """

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [{
        "student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.62,
        "homework_completion_rate": 0.55, "average_quiz_score": 58, "midterm_score": 54}]})


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    students: Annotated[list[SegmentationStudent], Field(min_length=1, max_length=MAX_BATCH)]


class Segment(BaseModel):
    id: int = Field(description="Arbitrary cluster number; changes when the model is retrained.")
    key: str = Field(description="Stable name: high_performers, average or struggling (generic keys if k != 3).")
    label: Localized
    rank: int = Field(ge=1, description="1 = highest engagement and academic level.")


class StudentSegment(BaseModel):
    student_id: str
    group_id: str
    model_version: str
    segment: Segment


class BatchItem(BaseModel):
    student_id: str
    group_id: str
    segment: Segment


class BatchResult(BaseModel):
    model_version: str
    count: int
    segment_counts: dict[str, int]
    results: list[BatchItem]


class Legend(BaseModel):
    model_version: str
    segments: list[Segment] = Field(description="Best segment first.")


router = APIRouter(
    prefix="/api/v1/segmentation",
    tags=["segmentation"],
    route_class=coded_route(student_error_code, MESSAGES),
    dependencies=[Depends(require_token(TOKEN_ENV))],
    responses={
        401: {"description": "Missing or wrong bearer token."},
        422: {"model": ErrorBody, "description": "INSUFFICIENT_DATA, INVALID_STUDENT_DATA or INVALID_REQUEST."},
        503: {"model": ErrorBody, "description": f"MODEL_UNAVAILABLE, or {TOKEN_ENV} is not configured."},
    },
)


@lru_cache(maxsize=1)
def get_segmentation_service() -> StudentSegmentationService:
    """One loaded model per worker; a failed load is not cached, so a later request can retry."""
    return StudentSegmentationService()


def _service() -> StudentSegmentationService:
    try:
        return get_segmentation_service()
    except Exception:
        logger.exception("Student segmentation model could not be loaded")
        raise model_unavailable("student segmentation") from None


def _run[T](inference: Callable[[], T]) -> T:
    try:
        return inference()
    except InvalidStudentData:
        raise HTTPException(422, {"code": "INSUFFICIENT_DATA", "message": MESSAGES["INSUFFICIENT_DATA"]}) from None
    except Exception:
        logger.exception("Student segmentation inference failed")
        raise model_unavailable("student segmentation") from None


def _segment(item: dict) -> dict:
    return {"id": item["segment_id"], "key": item["segment_key"], "rank": item["segment_rank"],
            "label": {"en": item["segment_label_en"], "ar": item["segment_label_ar"]}}


@router.post("/predict", response_model=StudentSegment, summary="Segment one student")
def predict(student: SegmentationStudent) -> dict:
    """Return the student's behavioural segment (high performers, average or struggling)."""
    service = _service()
    result = _run(lambda: service.predict(student.model_dump()))
    return {"student_id": result["student_id"], "group_id": result["group_id"],
            "model_version": result["model_version"], "segment": _segment(result)}


@router.post("/predict-batch", response_model=BatchResult, summary="Segment many students at once")
def predict_batch(request: BatchRequest) -> dict:
    """Segment a list of students; ``segment_counts`` is ready for a distribution chart."""
    service = _service()
    batch = _run(lambda: service.predict_batch([student.model_dump() for student in request.students]))
    return {
        "model_version": batch["model_version"], "count": batch["count"],
        "segment_counts": batch["segment_counts"],
        "results": [{"student_id": item["student_id"], "group_id": item["group_id"],
                     "segment": _segment(item)} for item in batch["results"]],
    }


@router.get("/segments", response_model=Legend, summary="List the segments of the current model")
def segments() -> dict:
    """The legend for charts: every segment with its stable key, labels and rank, best first."""
    legend = _service().list_segments()
    return {"model_version": legend["model_version"], "segments": [_segment(item) for item in legend["segments"]]}
