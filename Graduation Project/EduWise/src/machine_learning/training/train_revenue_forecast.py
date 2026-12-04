"""Select a regularization strength with rolling-origin validation, then fit the winning pipeline."""

import hashlib
import json
import logging

import numpy as np
import pandas as pd
from joblib import hash as model_hash
from sklearn.linear_model import Ridge
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from machine_learning.models.revenue_forecast_model import (
    MODEL_PATH, RevenueForecastModel, baseline_forecast, file_digest, recursive_forecast,
    runtime_versions,
)
from machine_learning.preprocessing.revenue_forecast_preprocessor import (
    FEATURES, TARGET, TEST_DATA, TRAIN_DATA, prepare_splits, supervised,
)

SEED = 42
ALPHAS = (0.1, 1.0, 10.0)
ORIGINS = (18, 21, 24)  # expanding windows: fit on the first N months, forecast the next CV_HORIZON
CV_HORIZON = 6
LOGGER = logging.getLogger(__name__)


def build_pipeline(alpha: float) -> Pipeline:
    """Scale the features inside the fit so statistics never leak across validation windows."""
    return Pipeline([("scale", StandardScaler()), ("regressor", Ridge(alpha=alpha, random_state=SEED))])


def fit_pipeline(alpha: float, history: pd.DataFrame) -> Pipeline:
    features, target = supervised(history)
    return build_pipeline(alpha).fit(features.loc[:, list(FEATURES)], target)


def rolling_origin(train_data: pd.DataFrame) -> dict:
    """Score every candidate and both seasonal baselines on the same forward-looking windows."""
    names = [f"ridge_alpha_{a}" for a in ALPHAS] + ["seasonal_naive", "seasonal_naive_growth"]
    mape = {name: [] for name in names}
    mae = {name: [] for name in names}
    scaled_sq_log_error = {name: [] for name in names}  # e^2 / months_ahead, for the range width
    steps = np.arange(1, CV_HORIZON + 1)
    for origin in ORIGINS:
        history = train_data.iloc[:origin]
        actual = train_data[TARGET].iloc[origin:origin + CV_HORIZON].to_numpy()
        predictions = {
            "seasonal_naive": baseline_forecast(history, CV_HORIZON),
            "seasonal_naive_growth": baseline_forecast(history, CV_HORIZON, growth=True),
        }
        for alpha in ALPHAS:
            pipeline = fit_pipeline(alpha, history)
            predictions[f"ridge_alpha_{alpha}"] = recursive_forecast(
                pipeline, history, CV_HORIZON)[TARGET].to_numpy()
        for name, predicted in predictions.items():
            mape[name].append(float(np.mean(np.abs(actual - predicted) / actual) * 100))
            mae[name].append(float(np.mean(np.abs(actual - predicted))))
            scaled_sq_log_error[name].extend((np.log(actual) - np.log(predicted)) ** 2 / steps)
    return {name: {"mape_pct": float(np.mean(mape[name])), "mae_egp": float(np.mean(mae[name])),
                   "mape_per_window": [round(v, 4) for v in mape[name]],
                   "step_log_std": float(np.sqrt(np.mean(scaled_sq_log_error[name])))}
            for name in names}


def train() -> RevenueForecastModel:
    train_data, _ = prepare_splits()
    validation = rolling_origin(train_data)
    for name, result in validation.items():
        LOGGER.info("%s: rolling-origin MAPE %.2f%%, MAE %.0f EGP", name, result["mape_pct"],
                    result["mae_egp"])

    ridge_names = [name for name in validation if name.startswith("ridge_alpha_")]
    winner_name = min(ridge_names, key=lambda name: validation[name]["mape_pct"])
    alpha = float(winner_name.removeprefix("ridge_alpha_"))
    best_baseline = min(("seasonal_naive", "seasonal_naive_growth"),
                        key=lambda name: validation[name]["mape_pct"])

    pipeline = fit_pipeline(alpha, train_data)
    versions = runtime_versions()
    selection = {
        "winner": {"regressor": "Ridge", "parameters": {"alpha": alpha}, "target": "log(revenue_egp)",
                   "forecasting": "recursive, one month ahead",
                   "validation": validation[winner_name]},
        "candidates": validation, "best_baseline": best_baseline,
        "beats_best_baseline_in_validation":
            validation[winner_name]["mape_pct"] < validation[best_baseline]["mape_pct"],
        "origins": list(ORIGINS), "cv_horizon": CV_HORIZON, "seed": SEED,
        "train_sha256": file_digest(TRAIN_DATA), "train_months": len(train_data),
    }
    fingerprint = json.dumps([selection, versions, model_hash(pipeline)], sort_keys=True)
    model_version = "revenue-forecast-v1-" + hashlib.sha256(fingerprint.encode()).hexdigest()[:12]
    model = RevenueForecastModel(
        pipeline=pipeline, step_log_std=validation[winner_name]["step_log_std"],
        model_version=model_version, features=FEATURES, versions=versions,
        holdout_sha256=file_digest(TEST_DATA), selection=selection, history=train_data,
    )
    model.save()
    LOGGER.info("Saved %s to %s", model_version, MODEL_PATH)
    return model


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    train()
