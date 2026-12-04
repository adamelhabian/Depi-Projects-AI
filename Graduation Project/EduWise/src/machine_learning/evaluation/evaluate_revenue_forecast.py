"""Evaluate a saved revenue forecast against the exact months held out during training."""

import json
import logging
from pathlib import Path

import numpy as np
import pandas as pd

from machine_learning.models.revenue_forecast_model import (
    MODEL_PATH, RevenueForecastModel, baseline_forecast, file_digest,
)
from machine_learning.preprocessing.revenue_forecast_preprocessor import TARGET, TEST_DATA, load_series

METRICS_PATH = Path(__file__).resolve().parent / "revenue_forecast_metrics.json"
OUTPUT_PATH = Path(__file__).resolve().parent / "revenue_forecast_output.json"
OUTPUT_HORIZON_MONTHS = 6


def error_metrics(actual: np.ndarray, predicted: np.ndarray) -> dict:
    error = predicted - actual
    return {
        "mae_egp": float(np.mean(np.abs(error))),
        "rmse_egp": float(np.sqrt(np.mean(error ** 2))),
        "mape_pct": float(np.mean(np.abs(error) / actual) * 100),
        "smape_pct": float(np.mean(2 * np.abs(error) / (np.abs(actual) + np.abs(predicted))) * 100),
        "bias_pct": float(np.mean(error / actual) * 100),
    }


def evaluate(model_path: Path = MODEL_PATH, test_path: Path = TEST_DATA,
             output: Path = METRICS_PATH, payload_output: Path = OUTPUT_PATH) -> dict:
    model = RevenueForecastModel.load(model_path)
    if file_digest(test_path) != model.holdout_sha256:
        raise ValueError("test data differs from the holdout recorded during training")
    test = load_series(test_path, min_months=1)
    actual = test[TARGET].to_numpy()
    horizon = len(test)
    if test["month"].iloc[0] != model.history["month"].iloc[-1] + pd.offsets.MonthBegin(1):
        raise ValueError("holdout must start the month after the training history ends")

    forecast = model.forecast(horizon_months=horizon)
    predicted = forecast["predicted_revenue_egp"].to_numpy()
    baselines = {"seasonal_naive": baseline_forecast(model.history, horizon),
                 "seasonal_naive_growth": baseline_forecast(model.history, horizon, growth=True)}
    model_metrics = error_metrics(actual, predicted)
    baseline_metrics = {name: error_metrics(actual, values) for name, values in baselines.items()}
    best_baseline = min(baseline_metrics, key=lambda name: baseline_metrics[name]["mape_pct"])
    inside = (actual >= forecast["lower_egp"].to_numpy()) & (actual <= forecast["upper_egp"].to_numpy())

    report = {
        "model_version": model.model_version, "regressor": model.selection["winner"]["regressor"],
        "provenance": "Synthetic monthly revenue series; not real NovaMind financial data.",
        "holdout_months": horizon, "holdout_start": test["month"].iloc[0].strftime("%Y-%m"),
        "holdout_end": test["month"].iloc[-1].strftime("%Y-%m"),
        "model": model_metrics, "baselines": baseline_metrics, "best_baseline": best_baseline,
        "beats_best_baseline": model_metrics["mape_pct"] < baseline_metrics[best_baseline]["mape_pct"],
        "interval_80_coverage": float(inside.mean()),
        "per_month": [
            {"month": month.strftime("%Y-%m"), "actual_egp": float(a), "predicted_revenue_egp": float(p),
             "lower_egp": float(lo), "upper_egp": float(hi),
             "abs_pct_error": float(abs(p - a) / a * 100)}
            for month, a, p, lo, hi in zip(test["month"], actual, predicted,
                                           forecast["lower_egp"], forecast["upper_egp"])
        ],
        "selection": model.selection, "versions": model.versions, "test_sha256": model.holdout_sha256,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")

    # Sample of the dashboard payload: the next months after ALL known history (train + holdout)
    full_history = pd.concat([model.history, test], ignore_index=True)
    payload = model.forecast_report(horizon_months=OUTPUT_HORIZON_MONTHS, history=full_history)
    payload_output.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    result = evaluate()
    logging.info("Holdout MAPE: %.2f%% | MAE: %.0f EGP | best baseline (%s) MAPE: %.2f%% | 80%% range coverage: %.0f%%",
                 result["model"]["mape_pct"], result["model"]["mae_egp"], result["best_baseline"],
                 result["baselines"][result["best_baseline"]]["mape_pct"],
                 result["interval_80_coverage"] * 100)
