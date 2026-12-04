"""Versioned, trusted on-disk revenue-forecast pipeline."""

import hashlib
import math
import os
import platform
from dataclasses import dataclass
from importlib.metadata import version
from pathlib import Path
from tempfile import NamedTemporaryFile

import joblib
import numpy as np
import pandas as pd
from sklearn.pipeline import Pipeline

from machine_learning.preprocessing.revenue_forecast_preprocessor import (
    EDUWISE_ROOT, FEATURES, MIN_HISTORY, TARGET, build_features, validate_series,
)

MODEL_PATH = EDUWISE_ROOT / "storage" / "models" / "revenue_forecast_pipeline.joblib"
MODEL_LIBRARIES = ("numpy", "pandas", "scikit-learn", "joblib", "scipy")
Z_80 = 1.2816  # two-sided 80% normal interval
MAX_HORIZON_MONTHS = 12
DEFAULT_HORIZON_MONTHS = 6
SUMMER_MONTHS = (6, 7, 8)  # labelled "summer" for the chart; every other month is "study"


class ModelUnavailableError(RuntimeError):
    """The requested trained pipeline cannot be loaded or used."""


def runtime_versions() -> dict[str, str]:
    """Serialization compatibility depends on these Python and library versions."""
    return {"python": ".".join(platform.python_version_tuple()[:2]),
            **{name: version(name) for name in MODEL_LIBRARIES}}


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_horizon(horizon_months: int) -> int:
    if (isinstance(horizon_months, bool) or not isinstance(horizon_months, int)
            or not 1 <= horizon_months <= MAX_HORIZON_MONTHS):
        raise ValueError(f"horizon_months must be an integer between 1 and {MAX_HORIZON_MONTHS}")
    return horizon_months


def recursive_forecast(pipeline: Pipeline, history: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """Forecast month by month, feeding each prediction back in as the next lag."""
    if horizon < 1:
        raise ValueError("horizon must be at least one month")
    frame = history.loc[:, ["month", TARGET]].reset_index(drop=True)
    for _ in range(horizon):
        next_month = frame["month"].iloc[-1] + pd.offsets.MonthBegin(1)
        frame = pd.concat([frame, pd.DataFrame({"month": [next_month], TARGET: [np.nan]})],
                          ignore_index=True)
        row = build_features(frame).iloc[[-1]]
        log_prediction = float(pipeline.predict(row.loc[:, list(FEATURES)])[0])
        if not math.isfinite(log_prediction):
            raise ModelUnavailableError("model returned an invalid forecast")
        frame.loc[frame.index[-1], TARGET] = math.exp(log_prediction)
    return frame.iloc[-horizon:].reset_index(drop=True)


def baseline_forecast(history: pd.DataFrame, horizon: int, growth: bool = False) -> np.ndarray:
    """Seasonal-naive reference: same month last year, optionally scaled by recent year-on-year growth."""
    values = history[TARGET].to_numpy(dtype=float)
    if len(values) < 12 + (3 if growth else 0):
        raise ValueError("not enough history for the seasonal baseline")
    ratio = float(np.mean(values[-3:] / values[-15:-12])) if growth else 1.0
    return np.array([values[-12 + (step % 12)] for step in range(horizon)]) * ratio


@dataclass
class RevenueForecastModel:
    """Keep forecast policy and training provenance with the fitted pipeline."""

    pipeline: Pipeline
    step_log_std: float  # log-error std one month ahead; the range widens with sqrt(months ahead)
    model_version: str
    features: tuple[str, ...]
    versions: dict[str, str]
    holdout_sha256: str
    selection: dict
    history: pd.DataFrame  # months seen in training; used when no newer history is supplied

    def _forecast_from(self, source: pd.DataFrame, horizon_months: int) -> pd.DataFrame:
        result = recursive_forecast(self.pipeline, source, horizon_months)
        predicted = result[TARGET].to_numpy(dtype=float)
        margin = Z_80 * self.step_log_std * np.sqrt(np.arange(1, horizon_months + 1))
        return pd.DataFrame({
            "month": result["month"],
            "predicted_revenue_egp": predicted,
            "lower_egp": predicted * np.exp(-margin),
            "upper_egp": predicted * np.exp(margin),
        })

    def forecast(self, horizon_months: int = DEFAULT_HORIZON_MONTHS,
                 history: pd.DataFrame | None = None) -> pd.DataFrame:
        """Forecast the next months of revenue (EGP) with an approximate 80% range."""
        check_horizon(horizon_months)
        source = self.history if history is None else validate_series(history, MIN_HISTORY)
        return self._forecast_from(source, horizon_months)

    def forecast_report(self, horizon_months: int = DEFAULT_HORIZON_MONTHS,
                        history: pd.DataFrame | None = None,
                        active_students_change_pct: float = 0.0,
                        collection_rate: float | None = None) -> dict:
        """Build the JSON payload for the dashboard: cards, chart rows, accuracy, optional what-if."""
        check_horizon(horizon_months)
        source = self.history if history is None else validate_series(history, MIN_HISTORY)
        table = self._forecast_from(source, horizon_months)
        predicted = table["predicted_revenue_egp"].to_numpy()
        last_actual = float(source[TARGET].iloc[-1])

        validation = self.selection["winner"]["validation"]
        report = {
            "model_version": self.model_version,
            "currency": "EGP",
            "last_actual_month": source["month"].iloc[-1].strftime("%Y-%m"),
            "last_actual_revenue_egp": round(last_actual, 2),
            "horizon_months": horizon_months,
            "is_full_year": horizon_months == MAX_HORIZON_MONTHS,
            "cards": {
                "next_month_revenue_egp": round(float(predicted[0]), 2),
                "horizon_total_egp": round(float(predicted.sum()), 2),
                "mom_change_pct": round((float(predicted[0]) / last_actual - 1) * 100, 2),
            },
            "chart": [
                {"month": row.month.strftime("%Y-%m"),
                 "season": "summer" if row.month.month in SUMMER_MONTHS else "study",
                 "predicted_revenue_egp": round(float(row.predicted_revenue_egp), 2),
                 "lower_egp": round(float(row.lower_egp), 2),
                 "upper_egp": round(float(row.upper_egp), 2)}
                for row in table.itertuples()
            ],
            "accuracy": {
                "mae_egp": round(validation["mae_egp"], 2),
                "mape_pct": round(validation["mape_pct"], 2),
                "source": "rolling-origin validation on the training months",
            },
            "notes": [
                "Revenue only (EGP); expenses and profit are not modelled.",
                "lower_egp/upper_egp are an approximate 80% range that widens with forecast distance.",
            ],
        }

        if active_students_change_pct != 0 or collection_rate is not None:
            report["simulation"] = self._simulate(source, table, active_students_change_pct,
                                                  collection_rate)
        return report

    @staticmethod
    def _simulate(source: pd.DataFrame, table: pd.DataFrame, students_change_pct: float,
                  collection_rate: float | None) -> dict:
        """What-if: scale the forecast by a change in active students and/or collection rate."""
        if not -100 < students_change_pct <= 200:
            raise ValueError("active_students_change_pct must be between -100 and 200")
        factor = 1 + students_change_pct / 100
        assumptions = {"active_students_change_pct": students_change_pct}
        if collection_rate is not None:
            if not 0 < collection_rate <= 1:
                raise ValueError("collection_rate must be a fraction between 0 and 1")
            if "collection_rate" not in source.columns:
                raise ValueError("history needs a collection_rate column to simulate a new collection rate")
            base_rate = float(source["collection_rate"].iloc[-3:].mean())
            factor *= collection_rate / base_rate
            assumptions |= {"base_collection_rate": round(base_rate, 4),
                            "scenario_collection_rate": collection_rate}
        base_total = float(table["predicted_revenue_egp"].sum())
        scenario = table["predicted_revenue_egp"].to_numpy() * factor
        return {
            "assumptions": assumptions,
            "method": "forecast scaled in proportion to active students and collection rate; "
                      "ignores registration fees of new enrollments and any knock-on churn",
            "revenue_factor": round(factor, 4),
            "base_horizon_total_egp": round(base_total, 2),
            "scenario_horizon_total_egp": round(float(scenario.sum()), 2),
            "difference_egp": round(float(scenario.sum()) - base_total, 2),
            "difference_pct": round((factor - 1) * 100, 2),
            "chart": [{"month": month.strftime("%Y-%m"), "scenario_revenue_egp": round(float(value), 2)}
                      for month, value in zip(table["month"], scenario)],
        }

    def save(self, path: Path = MODEL_PATH) -> None:
        """Replace the previous artifact only after successful serialization."""
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
        try:
            joblib.dump(self, temporary, compress=3)
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    @classmethod
    def load(cls, path: Path = MODEL_PATH) -> "RevenueForecastModel":
        """Load a project-controlled joblib file. Never accept uploaded pickles."""
        try:
            model = joblib.load(path)
            if (not isinstance(model, cls) or tuple(model.features) != tuple(FEATURES)
                    or not math.isfinite(model.step_log_std) or model.step_log_std < 0
                    or not model.model_version or len(model.history) < MIN_HISTORY
                    or model.versions != runtime_versions()):
                raise ValueError("incompatible artifact schema, runtime, or regressor")
        except Exception as exc:
            raise ModelUnavailableError(f"cannot load revenue forecast model at {path}: {exc}") from exc
        return model
