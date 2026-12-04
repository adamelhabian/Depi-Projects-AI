"""Read-only academic risk routes for the website: evaluate a student and simulate What-If changes.

The website's server (``frontend/server/routes/risk.mjs``) calls these with the bearer token in
``EDUWISE_RISK_TOKEN`` and a feature snapshot it built from saved workspace records. A request only
runs the trained model: nothing is stored and no n8n workflow or Telegram message is triggered
(``/api/v1/alerts/trigger-risk-eval`` is the route with those side effects).

Failures name themselves in ``detail.code``:

* 401, or 503 without a code: the token is missing or wrong, or ``EDUWISE_RISK_TOKEN`` is unset.
* 422 ``INSUFFICIENT_DATA``: the snapshot holds no attendance or academic measurement.
* 422 ``INVALID_STUDENT_DATA``: a snapshot value has the wrong type or is out of range.
* 422 ``INVALID_IMPROVEMENTS``: What-If changes are empty, unknown, null or out of range.
* 422 ``INVALID_REQUEST``: the body is not JSON, misses an object, or has keys that are not documented.
* 503 ``MODEL_UNAVAILABLE``: the trained pipeline cannot be loaded or used.
"""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any, Literal, Self

import pandas as pd
import xgboost as xgb
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.backend.api.v1.automation_endpoints import _require_token, bearer, get_risk_service
from src.backend.services.academic_risk_service import (
    FACTOR_DESCRIPTIONS,
    AcademicRiskService,
    InvalidStudentData,
)
from src.machine_learning.preprocessing.academic_risk_preprocessor import (
    EVIDENCE,
    QUIZZES,
    AbsenceCount,
    Rate,
    Score,
    StudentSnapshot,
)

logger = logging.getLogger(__name__)

# The bands, cut-off and default advice AcademicRiskService.explain() uses.
WATCHLIST_FROM = 0.30
MIN_IMPACT = 0.02
TOP_FACTORS = 3
TOP_ACTIONS = 2
DEFAULT_ACTION = {"en": "Continue regular periodic student tracking.", "ar": "الاستمرار في المتابعة الدورية للطالب."}
LANGUAGES = ("en", "ar")

ERROR_MESSAGES = {  # most fundamental first: a request reports the first code that applies
    "INVALID_REQUEST": "Send a JSON object with only the documented fields.",
    "INVALID_STUDENT_DATA": "Student measurements must use the documented types and ranges.",
    "INSUFFICIENT_DATA": "Provide at least one recorded attendance or academic measurement.",
    "INVALID_IMPROVEMENTS": "What-If changes must set at least one known measurement within its range.",
}


class StudentFeatures(StudentSnapshot):
    """One student's measurements, as ``StudentSnapshot`` defines them.

    Rates are 0-1, scores 0-100 and ``missed_sessions_count`` 0-8; omit what was not recorded.
    Unknown keys are rejected so a misspelt measurement cannot be dropped silently.
    """

    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [
        {"student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.75, "missed_sessions_count": 2},
    ]})


class Improvements(BaseModel):
    """Hypothetical measurements to try. Identity fields cannot change."""

    model_config = ConfigDict(extra="forbid")
    attendance_rate: Rate | None = None
    homework_completion_rate: Rate | None = None
    average_quiz_score: Score | None = None
    midterm_score: Score | None = None
    participation_score: Score | None = None
    missed_sessions_count: AbsenceCount | None = None
    quiz_oldest: Score | None = None
    quiz_middle: Score | None = None
    quiz_latest: Score | None = None

    @model_validator(mode="after")
    def require_values(self) -> Self:
        changes = self.model_dump(exclude_unset=True)
        if not changes or None in changes.values():
            raise ValueError("set at least one measurement, and no measurement to null")
        return self


class SimulateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [{
        "student": {"student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.5, "missed_sessions_count": 4},
        "improvements": {"attendance_rate": 0.95, "missed_sessions_count": 0},
    }]})
    student: StudentFeatures
    improvements: Improvements


class Localized(BaseModel):
    en: str
    ar: str


class LocalizedList(BaseModel):
    en: list[str]
    ar: list[str]


class Factor(BaseModel):
    feature: str = Field(description="A recorded measurement, or quiz_trend when two or more quizzes are recorded.")
    label: Localized
    impact: float = Field(description="TreeSHAP contribution in log-odds; positive values raise the risk.")


class Inputs(BaseModel):
    used: dict[str, float | int] = Field(description="The recorded measurements the model received.")
    not_recorded: list[str] = Field(description="Measurements the snapshot lacked; the model imputes typical values.")
    not_recorded_impact: float = Field(
        description="Combined TreeSHAP contribution (log-odds) of those imputed values; negative lowers the risk.")


RiskLevel = Literal["low", "moderate", "high"]


class Evaluation(BaseModel):
    student_id: str
    group_id: str
    model_version: str
    risk_probability: float = Field(ge=0, le=1)
    risk_threshold: float = Field(ge=0, le=1)
    is_at_risk: bool
    risk_level: RiskLevel = Field(description="low below 0.30, high from the threshold, moderate in between.")
    risk_category: Localized
    top_risk_factors: list[Factor] = Field(description="Up to three recorded inputs that raise the risk, largest first.")
    top_protective_factors: list[Factor] = Field(description="Up to three recorded inputs that lower it, largest first.")
    recommended_actions: LocalizedList
    inputs: Inputs


class Outcome(BaseModel):
    risk_probability: float = Field(ge=0, le=1)
    is_at_risk: bool
    risk_level: RiskLevel


class Simulation(BaseModel):
    student_id: str
    model_version: str
    risk_threshold: float = Field(ge=0, le=1)
    baseline: Outcome
    simulated: Outcome
    probability_change: float = Field(description="Simulated minus baseline probability; negative lowers the risk.")
    risk_reduction: float = Field(ge=0, description="max(0, baseline - simulated), as the service reports it.")
    rescued_from_risk: bool
    improvements: dict[str, float | int] = Field(description="The changes that were applied.")


class ErrorDetail(BaseModel):
    code: str
    message: str
    fields: list[str] = Field(default_factory=list)


class ErrorBody(BaseModel):
    detail: ErrorDetail


def _error_code(error: dict) -> str:
    loc, kind = tuple(error.get("loc", ()))[1:], error.get("type")  # drop the leading "body"
    if loc[:1] == ("improvements",):
        return "INVALID_IMPROVEMENTS"
    if kind in ("extra_forbidden", "json_invalid"):
        return "INVALID_REQUEST"
    if loc in ((), ("student",)):  # the snapshot object itself: evaluate's body, or simulate's "student"
        # A value error there is StudentSnapshot's at-least-one-measurement rule.
        return "INSUFFICIENT_DATA" if kind == "value_error" else "INVALID_REQUEST"
    return "INVALID_STUDENT_DATA"


def validation_detail(errors: list[dict]) -> dict:
    """Name a validation failure without echoing the submitted values."""
    codes = [_error_code(error) for error in errors]
    code = next((code for code in ERROR_MESSAGES if code in codes), "INVALID_REQUEST")
    fields = {
        ".".join(part for part in error.get("loc", ())[1:] if isinstance(part, str))
        for error, error_code in zip(errors, codes, strict=True) if error_code == code
    }
    return {"code": code, "message": ERROR_MESSAGES[code], "fields": sorted(fields - {""})}


class CodedValidationRoute(APIRoute):
    """Answer request validation failures with ``{"detail": {"code", "message", "fields"}}``.

    The app-wide handler in ``src/main.py`` returns an uncoded list, and the website's server only
    forwards ``detail.code``, so these routes name their failures themselves.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def coded(request: Request) -> Response:
            try:
                return await handle(request)
            except RequestValidationError as error:
                return JSONResponse(status_code=422, content={"detail": validation_detail(error.errors())})

        return coded


def require_risk_client(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> None:
    _require_token("EDUWISE_RISK_TOKEN", credentials)


router = APIRouter(
    prefix="/api/v1/risk",
    tags=["risk"],
    route_class=CodedValidationRoute,
    dependencies=[Depends(require_risk_client)],
    responses={
        401: {"description": "Missing or wrong bearer token."},
        422: {"model": ErrorBody, "description": "INSUFFICIENT_DATA, INVALID_STUDENT_DATA, INVALID_IMPROVEMENTS "
                                                  "or INVALID_REQUEST."},
        503: {"model": ErrorBody, "description": "MODEL_UNAVAILABLE, or EDUWISE_RISK_TOKEN is not configured."},
    },
)


def _model_unavailable() -> HTTPException:
    return HTTPException(503, {"code": "MODEL_UNAVAILABLE", "message": "The academic risk model is unavailable."})


def _service() -> AcademicRiskService:
    # Loaded after the request is validated, so a bad request is reported even while the model is down.
    try:
        return get_risk_service()
    except Exception:
        logger.exception("Academic risk model could not be loaded")
        raise _model_unavailable() from None


def _run[T](inference: Callable[[], T]) -> T:
    try:
        return inference()
    except InvalidStudentData:
        raise HTTPException(422, {"code": "INSUFFICIENT_DATA", "message": ERROR_MESSAGES["INSUFFICIENT_DATA"]}) from None
    except Exception:
        logger.exception("Academic risk inference failed")
        raise _model_unavailable() from None


def _level(probability: float, at_risk: bool) -> str:
    """The band explain() names: Safe / Stable, Moderate / Watchlist or High / Academic Risk."""
    if probability < WATCHLIST_FROM:
        return "low"
    return "high" if at_risk else "moderate"


def contributions(service: AcademicRiskService, features: dict) -> dict[str, float]:
    """TreeSHAP contribution of every model input, with missing-value indicators folded into their input.

    ``AcademicRiskService.explain`` ranks every input, including the ones a snapshot did not provide
    (the pipeline imputes typical values for those), and keeps only its top three. The website must
    not present an imputed homework or quiz value as a reason, so ``evaluate`` ranks recorded inputs
    from these full contributions instead. Group one-hot columns keep their ``group_id_*`` names.
    """
    pipeline = service.model.pipeline
    preprocess, classifier = pipeline.named_steps["preprocess"], pipeline.named_steps["classifier"]
    names = list(preprocess.named_steps["columns"].get_feature_names_out())
    frame = pd.DataFrame([features]).loc[:, list(service.model.features)]
    matrix = xgb.DMatrix(preprocess.transform(frame), feature_names=names)
    values = classifier.get_booster().predict(matrix, pred_contribs=True)[0, :-1]
    totals: dict[str, float] = {}
    for name, value in zip(names, values, strict=True):
        key = name.split("__", 1)[-1].removeprefix("missingindicator_")
        totals[key] = totals.get(key, 0.0) + float(value)
    return totals


def _factor(feature: str, impact: float) -> dict:
    meta = FACTOR_DESCRIPTIONS[feature]
    return {"feature": feature, "label": {lang: meta[f"label_{lang}"] for lang in LANGUAGES}, "impact": round(impact, 3)}


@router.post("/evaluate", response_model=Evaluation, summary="Evaluate one student's academic risk")
def evaluate(student: StudentFeatures) -> dict:
    """Return the risk probability and level, with TreeSHAP reasons drawn from recorded measurements only.

    Inputs the snapshot omits are listed in ``inputs.not_recorded``: the model imputes typical values
    for them, and their combined effect is reported in ``inputs.not_recorded_impact`` instead of as reasons.
    """
    service = _service()
    features = student.model_dump()
    prediction = _run(lambda: service.predict(features, include_explanation=True))
    shap = _run(lambda: contributions(service, features))

    used = {key: features[key] for key in EVIDENCE if features[key] is not None}
    not_recorded = [key for key in EVIDENCE if key not in used]
    observed = set(used) | ({"quiz_trend"} if sum(key in used for key in QUIZZES) >= 2 else set())
    ranked = sorted(
        ((key, value) for key, value in shap.items()
         if key in observed and key in FACTOR_DESCRIPTIONS and abs(value) >= MIN_IMPACT),
        key=lambda item: abs(item[1]), reverse=True,
    )
    raising = [key for key, value in ranked if value > 0]
    imputed = set(not_recorded) | ({"quiz_trend"} - observed)
    probability = prediction["risk_probability"]
    return {
        "student_id": prediction["student_id"],
        "group_id": prediction["group_id"],
        "model_version": prediction["model_version"],
        "risk_probability": round(probability, 4),
        "risk_threshold": round(prediction["risk_threshold"], 4),
        "is_at_risk": bool(prediction["is_at_risk"]),
        "risk_level": _level(probability, bool(prediction["is_at_risk"])),
        "risk_category": prediction["explanation"]["risk_category"],
        "top_risk_factors": [_factor(key, value) for key, value in ranked if value > 0][:TOP_FACTORS],
        "top_protective_factors": [_factor(key, value) for key, value in ranked if value < 0][:TOP_FACTORS],
        "recommended_actions": {
            lang: [FACTOR_DESCRIPTIONS[key][f"advice_{lang}"] for key in raising[:TOP_ACTIONS]] or [DEFAULT_ACTION[lang]]
            for lang in LANGUAGES
        },
        "inputs": {
            "used": used,
            "not_recorded": not_recorded,
            "not_recorded_impact": round(sum(shap.get(key, 0.0) for key in imputed), 3),
        },
    }


@router.post("/simulate", response_model=Simulation, summary="Simulate What-If changes for one student")
def simulate(request: SimulateRequest) -> dict:
    """Compare the current probability with the one after applying hypothetical measurements.

    Improvements may also set measurements the snapshot lacks (for example a homework rate).
    """
    service = _service()
    changes = request.improvements.model_dump(exclude_unset=True)
    result = _run(lambda: service.simulate_what_if(request.student.model_dump(), changes))
    baseline, simulated = result["baseline_probability"], result["simulated_probability"]
    return {
        "student_id": result["student_id"],
        "model_version": service.model.model_version,
        "risk_threshold": round(service.model.threshold, 4),
        "baseline": {"risk_probability": baseline, "is_at_risk": bool(result["baseline_is_at_risk"]),
                     "risk_level": _level(baseline, bool(result["baseline_is_at_risk"]))},
        "simulated": {"risk_probability": simulated, "is_at_risk": bool(result["simulated_is_at_risk"]),
                      "risk_level": _level(simulated, bool(result["simulated_is_at_risk"]))},
        "probability_change": round(simulated - baseline, 4),
        "risk_reduction": result["risk_reduction"],
        "rescued_from_risk": bool(result["rescued_from_risk"]),
        "improvements": changes,
    }
