"""Validate monthly revenue history and build calendar/lag features for forecasting."""

from datetime import date
from pathlib import Path
from typing import Annotated

import numpy as np
import pandas as pd
from pydantic import BaseModel, ConfigDict, Field

EDUWISE_ROOT = Path(__file__).resolve().parents[3]
RAW_DATA = EDUWISE_ROOT / "data" / "processed" / "monthly_revenue.csv"
TRAIN_DATA = EDUWISE_ROOT / "data" / "processed" / "revenue_train.csv"
TEST_DATA = EDUWISE_ROOT / "data" / "processed" / "revenue_test.csv"

Revenue = Annotated[float, Field(strict=True, gt=0, allow_inf_nan=False)]

TARGET = "revenue_egp"
HOLDOUT_MONTHS = 6
MIN_MONTHS = 30  # rolling-origin selection needs 24 months of fit data plus a 6-month holdout
# Optional columns of monthly_revenue.csv kept only for what-if simulations; they never feed the model.
CONTEXT_COLUMNS = ("active_students", "collection_rate", "monthly_fee_egp")
LAGS = (1, 2, 12)
MIN_HISTORY = max(LAGS) + 1  # months of history needed to forecast one step ahead
FEATURES = ("month_sin", "month_cos", "month_sin2", "month_cos2", "trend",
            *(f"log_lag_{lag}" for lag in LAGS))
REFERENCE_YEAR, REFERENCE_MONTH = 2023, 12  # trend index 0; only the offset between months matters


class RevenueRecord(BaseModel):
    """One month of observed revenue. Other columns (students, fees) are not known in advance."""

    model_config = ConfigDict(extra="ignore")
    month: date
    revenue_egp: Revenue


def validate_series(data: pd.DataFrame, min_months: int = MIN_HISTORY) -> pd.DataFrame:
    """Return a clean, sorted, strictly monthly series with columns month and revenue_egp."""
    if missing := {"month", TARGET}.difference(data.columns):
        raise ValueError(f"missing dataset columns: {sorted(missing)}")
    records = data.loc[:, ["month", TARGET]].astype(object).where(data.notna(), None).to_dict("records")
    clean = pd.DataFrame([RevenueRecord.model_validate(row).model_dump() for row in records])
    for column in CONTEXT_COLUMNS:  # attach before sorting so rows stay aligned with their month
        if column in data.columns:
            values = pd.to_numeric(data[column], errors="raise").to_numpy(dtype=float)
            if not np.isfinite(values).all() or (values <= 0).any():
                raise ValueError(f"{column} must be positive and finite")
            if column == "collection_rate" and (values > 1).any():
                raise ValueError("collection_rate must be a fraction between 0 and 1")
            clean[column] = values
    clean["month"] = pd.to_datetime(clean["month"])
    clean = clean.sort_values("month").reset_index(drop=True)
    if (clean["month"].dt.day != 1).any():
        raise ValueError("months must be dated on the first day of the month")
    index = clean["month"].dt.year * 12 + clean["month"].dt.month
    if (index.diff().dropna() != 1).any():
        raise ValueError("months must be consecutive, without gaps or duplicates")
    if len(clean) < min_months:
        raise ValueError(f"need at least {min_months} months of history, got {len(clean)}")
    clean[TARGET] = clean[TARGET].astype(float)
    return clean


def load_series(path: Path, min_months: int = MIN_HISTORY) -> pd.DataFrame:
    """Load and validate a monthly revenue CSV."""
    return validate_series(pd.read_csv(path), min_months=min_months)


def build_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Calendar, trend and lagged-revenue features; rows may carry NaN revenue for future months."""
    months = pd.to_datetime(frame["month"])
    log_revenue = np.log(frame[TARGET].astype(float))
    angle = 2 * np.pi * months.dt.month / 12
    features = pd.DataFrame(index=frame.index)
    features["month_sin"] = np.sin(angle)
    features["month_cos"] = np.cos(angle)
    features["month_sin2"] = np.sin(2 * angle)
    features["month_cos2"] = np.cos(2 * angle)
    features["trend"] = ((months.dt.year - REFERENCE_YEAR) * 12
                         + months.dt.month - REFERENCE_MONTH).astype(float)
    for lag in LAGS:
        features[f"log_lag_{lag}"] = log_revenue.shift(lag)
    return features.loc[:, list(FEATURES)]


def supervised(frame: pd.DataFrame) -> tuple[pd.DataFrame, pd.Series]:
    """Training rows that have every lag available, with log revenue as the target."""
    features = build_features(frame)
    usable = features.notna().all(axis=1)
    return features[usable], np.log(frame.loc[usable, TARGET].astype(float))


def prepare_splits(raw: Path = RAW_DATA, train_path: Path = TRAIN_DATA,
                   test_path: Path = TEST_DATA,
                   holdout_months: int = HOLDOUT_MONTHS) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Chronological split: the most recent months are held out, never a random sample."""
    data = load_series(raw, min_months=MIN_MONTHS)
    train, test = data.iloc[:-holdout_months], data.iloc[-holdout_months:]
    for subset, path in ((train, train_path), (test, test_path)):
        path.parent.mkdir(parents=True, exist_ok=True)
        subset.assign(month=subset["month"].dt.strftime("%Y-%m-%d")).to_csv(
            path, index=False, encoding="utf-8", lineterminator="\n")
    return train.reset_index(drop=True), test.reset_index(drop=True)
