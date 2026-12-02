"""Validate student snapshots and build feature pipelines for student segmentation."""

from pathlib import Path
from typing import Annotated, Self

import numpy as np
import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, OneHotEncoder, StandardScaler

Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Rate = Annotated[float, Field(strict=True, ge=0, le=1, allow_inf_nan=False)]
Score = Annotated[float, Field(strict=True, ge=0, le=100, allow_inf_nan=False)]
AbsenceCount = Annotated[int, Field(strict=True, ge=0, le=8)]
DayCount = Annotated[int, Field(strict=True, ge=0, le=3650)]

RATES = ("attendance_rate", "homework_completion_rate")
SCORES = ("average_quiz_score", "midterm_score", "participation_score")
QUIZZES = ("quiz_oldest", "quiz_middle", "quiz_latest")
BASE_NUMERIC = (*RATES, *SCORES, "missed_sessions_count", *QUIZZES)
OPTIONAL_NUMERIC = ("fee_delayed_days",)
INPUT_FEATURES = ("group_id", *BASE_NUMERIC, *OPTIONAL_NUMERIC)

# Raw input columns the saved model expects (used by StudentSegmentationModel)
SEGMENTATION_FEATURES = INPUT_FEATURES

ENGINEERED_NUMERIC = (
    "engagement_index",
    "academic_mean",
    "absence_ratio",
    "quiz_trend",
    "midterm_vs_quiz_gap",
    "quiz_spread",
    "observed_quizzes_count",
)
ALL_NUMERIC_FEATURES = (*BASE_NUMERIC, *OPTIONAL_NUMERIC, *ENGINEERED_NUMERIC)


class StudentSegmentSnapshot(BaseModel):
    """One student's profile measurements used for segmentation."""

    model_config = ConfigDict(extra="ignore")
    student_id: Identifier
    group_id: Identifier
    attendance_rate: Rate | None = None
    homework_completion_rate: Rate | None = None
    average_quiz_score: Score | None = None
    midterm_score: Score | None = None
    participation_score: Score | None = None
    missed_sessions_count: AbsenceCount | None = None
    quiz_oldest: Score | None = None
    quiz_middle: Score | None = None
    quiz_latest: Score | None = None
    fee_delayed_days: DayCount | None = 0

    @model_validator(mode="after")
    def require_profile_evidence(self) -> Self:
        observed = [getattr(self, field) for field in (*BASE_NUMERIC, *OPTIONAL_NUMERIC)]
        if all(value is None for value in observed):
            raise ValueError("provide at least one student measurement for segmentation")
        return self


def load_segmentation_data(path: Path) -> pd.DataFrame:
    """Load and validate student rows for unsupervised segmentation."""
    data = pd.read_csv(path, dtype={"student_id": "string", "group_id": "string"})
    required = {"student_id", "group_id", *BASE_NUMERIC}
    if missing := required.difference(data.columns):
        raise ValueError(f"missing dataset columns: {sorted(missing)}")
    if data.empty:
        raise ValueError("expected nonempty dataset for segmentation")

    if "fee_delayed_days" not in data.columns:
        data["fee_delayed_days"] = 0

    data["missed_sessions_count"] = data["missed_sessions_count"].astype("Int64")
    data["fee_delayed_days"] = data["fee_delayed_days"].fillna(0).astype("Int64")

    records = data.astype(object).where(data.notna(), None).to_dict("records")
    clean = pd.DataFrame([StudentSegmentSnapshot.model_validate(row).model_dump() for row in records])

    if clean["student_id"].duplicated().any():
        raise ValueError("one snapshot per student is required for segmentation")

    for col in (*RATES, *SCORES, *QUIZZES):
        clean[col] = clean[col].astype(float)
    for col in ("missed_sessions_count", "fee_delayed_days"):
        clean[col] = clean[col].astype(float)

    return clean


def engineer_segmentation_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Build behavioral, academic, and quiz-trajectory features per student."""
    out = frame.loc[:, [c for c in INPUT_FEATURES if c in frame.columns]].copy()
    if "fee_delayed_days" not in out.columns:
        out["fee_delayed_days"] = 0.0

    # Engagement index across attendance and homework rates
    out["engagement_index"] = out[list(RATES)].mean(axis=1, skipna=True)

    # Mean academic score across core assessments
    out["academic_mean"] = out[list(SCORES)].mean(axis=1, skipna=True)

    # Absence ratio relative to maximum 8 sessions
    out["absence_ratio"] = out["missed_sessions_count"] / 8.0

    # Quiz trend from oldest to latest observed quiz
    quiz_scores = out[list(QUIZZES)].to_numpy(dtype=float)
    present = np.isfinite(quiz_scores)
    first_idx = present.argmax(axis=1)
    last_idx = len(QUIZZES) - 1 - present[:, ::-1].argmax(axis=1)
    rows = np.arange(len(out))
    span = last_idx - first_idx
    out["quiz_trend"] = np.divide(
        quiz_scores[rows, last_idx] - quiz_scores[rows, first_idx],
        span,
        out=np.full(len(out), np.nan),
        where=span > 0,
    )

    # Midterm score gap relative to average quiz score
    out["midterm_vs_quiz_gap"] = out["midterm_score"] - out["average_quiz_score"]

    # Quiz score spread and observed quiz count
    with np.errstate(all="ignore"):
        spread = np.nanmax(quiz_scores, axis=1) - np.nanmin(quiz_scores, axis=1)
    out["quiz_spread"] = np.where(present.any(axis=1), spread, np.nan)
    out["observed_quizzes_count"] = present.sum(axis=1).astype(float)

    return out


def build_segmentation_preprocessor(include_group: bool = False) -> Pipeline:
    """Build a scaling/encoding pipeline suitable for clustering models."""
    numeric_pipe = Pipeline([
        ("impute", SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True)),
        ("scale", StandardScaler()),
    ])

    transformers: list[tuple[str, object, list[str]]] = [
        ("numeric", numeric_pipe, list(ALL_NUMERIC_FEATURES)),
    ]

    if include_group:
        transformers.append((
            "group",
            OneHotEncoder(handle_unknown="ignore", sparse_output=False),
            ["group_id"],
        ))

    return Pipeline([
        ("engineer", FunctionTransformer(engineer_segmentation_features, validate=False)),
        ("columns", ColumnTransformer(transformers=transformers, remainder="drop")),
    ])
