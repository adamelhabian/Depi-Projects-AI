"""Importable FastAPI service boundary for monthly revenue forecasting and what-if simulation."""

import sys
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parents[3]
if str(SRC_DIR) not in sys.path:  # the saved model is pickled under the `machine_learning` package
    sys.path.insert(0, str(SRC_DIR))

import pandas as pd  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from machine_learning.models.revenue_forecast_model import (  # noqa: E402
    DEFAULT_HORIZON_MONTHS, MAX_HORIZON_MONTHS, MODEL_PATH, RevenueForecastModel,
)
from machine_learning.preprocessing.revenue_forecast_preprocessor import RAW_DATA  # noqa: E402


class InvalidForecastRequest(ValueError):
    """The caller supplied an invalid horizon, history or what-if scenario."""


class RevenueForecastService:
    """Load a trusted artifact once per application worker."""

    def __init__(self, model_path: Path = MODEL_PATH, history_path: Path = RAW_DATA) -> None:
        self.model = RevenueForecastModel.load(model_path)
        self.history_path = Path(history_path)

    def _history(self, history: pd.DataFrame | list[dict] | None) -> pd.DataFrame:
        """Monthly rows (month, revenue_egp, ...). Defaults to the CSV; production should pass DB rows."""
        if history is None:
            return pd.read_csv(self.history_path)
        return history if isinstance(history, pd.DataFrame) else pd.DataFrame(list(history))

    def forecast(self, horizon_months: int = DEFAULT_HORIZON_MONTHS,
                 history: pd.DataFrame | list[dict] | None = None,
                 active_students_change_pct: float = 0.0,
                 collection_rate: float | None = None) -> dict:
        """Cards, chart rows and accuracy, plus a `simulation` block when a what-if is requested."""
        try:
            return self.model.forecast_report(
                horizon_months=horizon_months, history=self._history(history),
                active_students_change_pct=active_students_change_pct, collection_rate=collection_rate)
        except ValidationError as exc:
            raise InvalidForecastRequest(str(exc.errors(include_input=False, include_context=False))) from exc
        except ValueError as exc:
            raise InvalidForecastRequest(str(exc)) from exc

    def forecast_year(self, history: pd.DataFrame | list[dict] | None = None,
                      active_students_change_pct: float = 0.0,
                      collection_rate: float | None = None) -> dict:
        """Twelve-month forecast; `cards.horizon_total_egp` is the yearly total."""
        return self.forecast(MAX_HORIZON_MONTHS, history, active_students_change_pct, collection_rate)

    def simulate_what_if(self, horizon_months: int = DEFAULT_HORIZON_MONTHS,
                         active_students_change_pct: float = 0.0,
                         collection_rate: float | None = None,
                         history: pd.DataFrame | list[dict] | None = None) -> dict:
        """Return only the what-if block: scenario revenue next to the baseline forecast."""
        report = self.forecast(horizon_months, history, active_students_change_pct, collection_rate)
        if "simulation" not in report:
            raise InvalidForecastRequest("change active_students_change_pct or collection_rate to simulate")
        return {"model_version": report["model_version"], "horizon_months": horizon_months,
                **report["simulation"]}
