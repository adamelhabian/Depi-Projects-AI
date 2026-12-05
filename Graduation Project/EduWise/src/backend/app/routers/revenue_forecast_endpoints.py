"""Read-only revenue-forecast routes for the website: forecast the next months and simulate a What-If.

Same contract as ``risk_endpoints.py``: a bearer token in ``EDUWISE_REVENUE_TOKEN``, nothing is stored,
and failures name themselves in ``detail.code``:

* 401, or 503 without a code: the token is missing or wrong, or ``EDUWISE_REVENUE_TOKEN`` is unset.
* 422 ``INVALID_REQUEST``: the body is not JSON, a value is out of range, or keys are not documented.
* 422 ``INVALID_HISTORY``: a history row is malformed or there are fewer than 13 months.
* 422 ``INVALID_FORECAST_REQUEST``: the service rejected the request: months with a gap or out of order,
  a collection-rate scenario without a ``collection_rate`` column in the history, or no What-If change
  on ``/simulate``. ``detail.message`` says which.
* 503 ``MODEL_UNAVAILABLE``: the trained pipeline cannot be loaded or used.

Without ``history`` the forecast starts after the last month of ``data/processed/monthly_revenue.csv``;
the website should send the latest monthly rows so the forecast starts from the real last month.
"""

import logging
from datetime import date
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from src.backend.services.revenue_forecast_service import InvalidForecastRequest, RevenueForecastService

from .ml_common import ErrorBody, coded_route, model_unavailable, require_token

logger = logging.getLogger(__name__)

TOKEN_ENV = "EDUWISE_REVENUE_TOKEN"
MESSAGES = {
    "INVALID_REQUEST": "Send a JSON object with only the documented fields, within their ranges.",
    "INVALID_HISTORY": "History rows need a first-of-month date and positive revenue_egp, 13 months at least.",
}


def revenue_error_code(error: dict) -> str:
    loc = tuple(error.get("loc", ()))[1:]  # drop the leading "body"
    return "INVALID_HISTORY" if loc[:1] == ("history",) and error.get("type") != "extra_forbidden" else "INVALID_REQUEST"


class HistoryRow(BaseModel):
    """One month of observed revenue, as in ``monthly_revenue.csv``; other columns are ignored."""

    model_config = ConfigDict(extra="ignore")
    month: date = Field(description="First day of the month, e.g. 2026-11-01.")
    revenue_egp: float = Field(gt=0, allow_inf_nan=False)
    active_students: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    collection_rate: float | None = Field(default=None, gt=0, le=1, allow_inf_nan=False)
    monthly_fee_egp: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class ForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra={"examples": [
        {"horizon_months": 6, "active_students_change_pct": 10, "collection_rate": 0.97}]})
    horizon_months: int = Field(6, ge=1, le=12, description="1-12 months; 12 gives a full-year total.")
    active_students_change_pct: float = Field(
        0.0, gt=-100, le=200, description="What-If: % more (or fewer) active students than forecast.")
    collection_rate: float | None = Field(
        None, gt=0, le=1, description="What-If: collection rate as a fraction; needs collection_rate in history.")
    history: Annotated[list[HistoryRow], Field(min_length=13, max_length=240)] | None = Field(
        None, description="Latest monthly rows, oldest first, at least 13 months.")


class Cards(BaseModel):
    next_month_revenue_egp: float
    horizon_total_egp: float = Field(description="Sum of the forecast months; a full year when horizon_months is 12.")
    mom_change_pct: float = Field(description="Next month versus the last actual month.")


class ChartPoint(BaseModel):
    month: str = Field(description="YYYY-MM")
    season: Literal["study", "summer"] = Field(description="summer = June to August.")
    predicted_revenue_egp: float
    lower_egp: float = Field(description="Lower end of an approximate 80% range.")
    upper_egp: float = Field(description="Upper end; the range widens with forecast distance.")


class Accuracy(BaseModel):
    mae_egp: float
    mape_pct: float
    source: str


class ScenarioPoint(BaseModel):
    month: str
    scenario_revenue_egp: float


class Scenario(BaseModel):
    assumptions: dict[str, float]
    method: str
    revenue_factor: float
    base_horizon_total_egp: float
    scenario_horizon_total_egp: float
    difference_egp: float
    difference_pct: float
    chart: list[ScenarioPoint]


class Forecast(BaseModel):
    model_version: str
    currency: str
    last_actual_month: str
    last_actual_revenue_egp: float
    horizon_months: int
    is_full_year: bool
    cards: Cards
    chart: list[ChartPoint]
    accuracy: Accuracy
    notes: list[str]
    simulation: Scenario | None = Field(None, description="Present only when a What-If change was requested.")


class SimulationResult(Scenario):
    model_version: str
    horizon_months: int


router = APIRouter(
    prefix="/api/v1/revenue",
    tags=["revenue"],
    route_class=coded_route(revenue_error_code, MESSAGES),
    dependencies=[Depends(require_token(TOKEN_ENV))],
    responses={
        401: {"description": "Missing or wrong bearer token."},
        422: {"model": ErrorBody, "description": "INVALID_REQUEST, INVALID_HISTORY or INVALID_FORECAST_REQUEST."},
        503: {"model": ErrorBody, "description": f"MODEL_UNAVAILABLE, or {TOKEN_ENV} is not configured."},
    },
)


@lru_cache(maxsize=1)
def get_revenue_service() -> RevenueForecastService:
    """One loaded model per worker; a failed load is not cached, so a later request can retry."""
    return RevenueForecastService()


def _service() -> RevenueForecastService:
    try:
        return get_revenue_service()
    except Exception:
        logger.exception("Revenue forecast model could not be loaded")
        raise model_unavailable("revenue forecast") from None


def _history(request: ForecastRequest) -> list[dict] | None:
    if request.history is None:
        return None
    return [row.model_dump(mode="json", exclude_none=True) for row in request.history]


def _call(function, *args, **kwargs):
    try:
        return function(*args, **kwargs)
    except InvalidForecastRequest as error:
        raise HTTPException(422, {"code": "INVALID_FORECAST_REQUEST", "message": str(error), "fields": []}) from None
    except Exception:
        logger.exception("Revenue forecast failed")
        raise model_unavailable("revenue forecast") from None


@router.post("/forecast", response_model=Forecast, response_model_exclude_none=True,
             summary="Forecast monthly revenue (EGP)")
def forecast(request: ForecastRequest) -> dict:
    """Cards, a month-by-month chart with a range, accuracy, and an optional What-If block."""
    service = _service()
    return _call(service.forecast, request.horizon_months, _history(request),
                 request.active_students_change_pct, request.collection_rate)


@router.post("/simulate", response_model=SimulationResult, summary="Simulate a revenue What-If")
def simulate(request: ForecastRequest) -> dict:
    """Only the What-If block: scenario revenue next to the baseline. Change students or collection rate."""
    service = _service()
    return _call(service.simulate_what_if, request.horizon_months, request.active_students_change_pct,
                 request.collection_rate, _history(request))
