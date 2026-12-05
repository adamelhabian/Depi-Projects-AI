"""Read-only dropout-risk routes for the website: evaluate a student, simulate What-If changes, score a list.

Same contract as ``risk_endpoints.py``: a bearer token in ``EDUWISE_DROPOUT_TOKEN``, nothing is stored,
and failures name themselves in ``detail.code``:

* 401, or 503 without a code: the token is missing or wrong, or ``EDUWISE_DROPOUT_TOKEN`` is unset.
* 422 ``INSUFFICIENT_DATA``: the snapshot holds no recorded measurement.
* 422 ``INVALID_STUDENT_DATA``: a snapshot value has the wrong type or is out of range.
* 422 ``INVALID_IMPROVEMENTS``: What-If changes are empty, unknown, null or out of range.
* 422 ``INVALID_REQUEST``: the body is not JSON, misses an object, or has keys that are not documented.
* 503 ``MODEL_UNAVAILABLE``: the trained pipeline cannot be loaded or used.

``risk_score`` is a ranking score from 0 to 1, NOT a calibrated probability: the model is trained
with class weights, so scores run far above the real dropout rate. Show the level, not "X% will drop out".
"""

import logging
from collections.abc import Callable
from functools import lru_cache
from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.backend.services.academic_risk_service import InvalidStudentData
from src.backend.services.dropout_risk_service import DropoutRiskService
from src.machine_learning.preprocessing.dropout_risk_preprocessor import (
    AbsenceCount, DayCount, DropoutSnapshot, Rate, Score, TicketCount,
)

from .ml_common import (
    STUDENT_MESSAGES, ErrorBody, Localized, LocalizedList, coded_route, model_unavailable,
    require_token, student_error_code,
)

logger = logging.getLogger(__name__)

TOKEN_ENV = "EDUWISE_DROPOUT_TOKEN"
MAX_BATCH = 5000
RiskLevel = Literal["low", "medium", "high"]


class DropoutStudent(DropoutSnapshot):
    """One student's measurements, as ``DropoutSnapshot`` defines them.

    Rates are 0-1, scores 0-100, ``missed_sessions_count`` 0-8; omit what was not recorded.
    Unknown keys are rejected so a misspelt measurement cannot be dropped silently.
    """

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [{
        "student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.6,
        "homework_completion_rate": 0.5, "days_since_last_login": 14, "enrollment_months": 3}]})


class Improvements(BaseModel):
    """Hypothetical measurements to try. Identity fields and enrollment length cannot change."""

    model_config = ConfigDict(extra="forbid")
    attendance_rate: Rate | None = None
    homework_completion_rate: Rate | None = None
    average_quiz_score: Score | None = None
    midterm_score: Score | None = None
    participation_score: Score | None = None
    quiz_oldest: Score | None = None
    quiz_middle: Score | None = None
    quiz_latest: Score | None = None
    missed_sessions_count: AbsenceCount | None = None
    fee_delayed_days: DayCount | None = None
    days_since_last_login: DayCount | None = None
    support_tickets_count: TicketCount | None = None

    @model_validator(mode="after")
    def require_values(self) -> Self:
        changes = self.model_dump(exclude_unset=True)
        if not changes or None in changes.values():
            raise ValueError("set at least one measurement, and no measurement to null")
        return self


class SimulateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [{
        "student": {"student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.4,
                    "days_since_last_login": 20},
        "improvements": {"attendance_rate": 0.9, "days_since_last_login": 2}}]})
    student: DropoutStudent
    improvements: Improvements


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    students: Annotated[list[DropoutStudent], Field(min_length=1, max_length=MAX_BATCH)]


class Factor(BaseModel):
    feature: str = Field(description="A recorded measurement, or an index built only from recorded ones.")
    label: Localized
    impact: float = Field(description="Contribution in log-odds; positive values raise the risk.")


class Inputs(BaseModel):
    used: dict[str, float | int] = Field(description="The recorded measurements the model received.")
    not_recorded: list[str] = Field(description="Measurements the snapshot lacked; the model imputes typical values.")
    not_recorded_impact: float = Field(description="Combined log-odds effect of those imputed values.")


class Evaluation(BaseModel):
    student_id: str
    group_id: str | None
    model_version: str
    risk_score: float = Field(ge=0, le=1, description="Ranking score, not a calibrated probability.")
    risk_threshold: float = Field(ge=0, le=1)
    is_dropout_risk: bool
    risk_level: RiskLevel = Field(description="high from the threshold, medium from 70% of it, otherwise low.")
    risk_category: Localized
    top_risk_factors: list[Factor] = Field(description="Up to three recorded inputs that raise the risk.")
    top_protective_factors: list[Factor] = Field(description="Up to three recorded inputs that lower it.")
    recommended_actions: LocalizedList
    inputs: Inputs


class Outcome(BaseModel):
    risk_score: float = Field(ge=0, le=1)
    is_dropout_risk: bool
    risk_level: RiskLevel


class Simulation(BaseModel):
    student_id: str
    model_version: str
    risk_threshold: float = Field(ge=0, le=1)
    baseline: Outcome
    simulated: Outcome
    score_change: float = Field(description="Simulated minus baseline score; negative lowers the risk.")
    risk_reduction: float = Field(ge=0, description="max(0, baseline - simulated).")
    rescued_from_risk: bool
    improvements: dict[str, float | int] = Field(description="The changes that were applied.")


class StudentScore(BaseModel):
    student_id: str
    group_id: str | None
    risk_score: float = Field(ge=0, le=1)
    risk_level: RiskLevel
    is_dropout_risk: bool


class BatchResult(BaseModel):
    model_version: str
    risk_threshold: float = Field(ge=0, le=1)
    count: int
    risk_counts: dict[str, int]
    results: list[StudentScore]


router = APIRouter(
    prefix="/api/v1/dropout",
    tags=["dropout"],
    route_class=coded_route(student_error_code, STUDENT_MESSAGES),
    dependencies=[Depends(require_token(TOKEN_ENV))],
    responses={
        401: {"description": "Missing or wrong bearer token."},
        422: {"model": ErrorBody, "description": "INSUFFICIENT_DATA, INVALID_STUDENT_DATA, "
                                                  "INVALID_IMPROVEMENTS or INVALID_REQUEST."},
        503: {"model": ErrorBody, "description": f"MODEL_UNAVAILABLE, or {TOKEN_ENV} is not configured."},
    },
)


@lru_cache(maxsize=1)
def get_dropout_service() -> DropoutRiskService:
    """One loaded model per worker; a failed load is not cached, so a later request can retry."""
    return DropoutRiskService()


def _service() -> DropoutRiskService:
    # Loaded after the request is validated, so a bad request is reported even while the model is down.
    try:
        return get_dropout_service()
    except Exception:
        logger.exception("Dropout risk model could not be loaded")
        raise model_unavailable("dropout risk") from None


def _run[T](inference: Callable[[], T]) -> T:
    try:
        return inference()
    except InvalidStudentData:
        raise HTTPException(422, {"code": "INSUFFICIENT_DATA", "message": STUDENT_MESSAGES["INSUFFICIENT_DATA"]}) from None
    except Exception:
        logger.exception("Dropout risk inference failed")
        raise model_unavailable("dropout risk") from None


def _factor(item: dict) -> dict:
    return {"feature": item["feature"], "impact": item["impact"],
            "label": {"en": item["label_en"], "ar": item["label_ar"]}}


@router.post("/evaluate", response_model=Evaluation, summary="Evaluate one student's dropout risk")
def evaluate(student: DropoutStudent) -> dict:
    """Return the risk score and level, with reasons drawn from recorded measurements only.

    Inputs the snapshot omits are listed in ``inputs.not_recorded``: the model imputes typical values
    for them, and their combined effect is reported in ``inputs.not_recorded_impact``, not as reasons.
    """
    service = _service()
    prediction = _run(lambda: service.predict(student.model_dump(), include_explanation=True))
    explanation = prediction["explanation"]
    return {
        "student_id": prediction["student_id"], "group_id": prediction["group_id"],
        "model_version": prediction["model_version"], "risk_score": prediction["risk_score"],
        "risk_threshold": prediction["risk_threshold"], "is_dropout_risk": bool(prediction["is_dropout_risk"]),
        "risk_level": prediction["risk_level"], "risk_category": explanation["risk_category"],
        "top_risk_factors": [_factor(item) for item in explanation["top_risk_factors"]],
        "top_protective_factors": [_factor(item) for item in explanation["top_protective_factors"]],
        "recommended_actions": explanation["recommended_actions"], "inputs": explanation["inputs"],
    }


@router.post("/simulate", response_model=Simulation, summary="Simulate What-If changes for one student")
def simulate(request: SimulateRequest) -> dict:
    """Compare the current risk score with the one after applying hypothetical measurements."""
    service = _service()
    changes = request.improvements.model_dump(exclude_unset=True)
    result = _run(lambda: service.simulate_what_if(request.student.model_dump(), changes))
    baseline, simulated = result["baseline_risk_score"], result["simulated_risk_score"]
    return {
        "student_id": result["student_id"], "model_version": service.model.model_version,
        "risk_threshold": round(service.model.threshold, 4),
        "baseline": {"risk_score": baseline, "is_dropout_risk": bool(result["baseline_is_dropout_risk"]),
                     "risk_level": service.risk_level(baseline)},
        "simulated": {"risk_score": simulated, "is_dropout_risk": bool(result["simulated_is_dropout_risk"]),
                      "risk_level": service.risk_level(simulated)},
        "score_change": round(simulated - baseline, 4), "risk_reduction": result["risk_reduction"],
        "rescued_from_risk": bool(result["rescued_from_risk"]), "improvements": changes,
    }


@router.post("/evaluate-batch", response_model=BatchResult, summary="Score many students at once")
def evaluate_batch(request: BatchRequest) -> dict:
    """Score a list of students (no explanations), e.g. to fill a watch-list table."""
    service = _service()
    batch = _run(lambda: service.predict_batch([student.model_dump() for student in request.students]))
    return {
        "model_version": batch["model_version"], "risk_threshold": round(service.model.threshold, 4),
        "count": batch["count"], "risk_counts": batch["risk_counts"],
        "results": [{key: item[key] for key in ("student_id", "group_id", "risk_score", "risk_level")}
                    | {"is_dropout_risk": bool(item["is_dropout_risk"])} for item in batch["results"]],
    }
