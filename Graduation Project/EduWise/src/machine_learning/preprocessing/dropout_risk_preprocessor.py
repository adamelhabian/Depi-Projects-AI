"""Validate student snapshots and build fold-local feature transformations for dropout risk."""

from pathlib import Path
from typing import Annotated, Self

import numpy as np
import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, StandardScaler

EDUWISE_ROOT = Path(__file__).resolve().parents[3]
RAW_DATA = EDUWISE_ROOT / "data" / "processed" / "student_dropout_risk.csv"
TRAIN_DATA = EDUWISE_ROOT / "data" / "processed" / "dropout_train.csv"
TEST_DATA = EDUWISE_ROOT / "data" / "processed" / "dropout_test.csv"

Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Rate = Annotated[float, Field(strict=True, ge=0, le=1, allow_inf_nan=False)]
Score = Annotated[float, Field(strict=True, ge=0, le=100, allow_inf_nan=False)]
AbsenceCount = Annotated[int, Field(strict=True, ge=0, le=8)]
DayCount = Annotated[int, Field(strict=True, ge=0, le=3650)]
MonthCount = Annotated[int, Field(strict=True, ge=0, le=120)]
TicketCount = Annotated[int, Field(strict=True, ge=0, le=100)]

RATES = ("attendance_rate", "homework_completion_rate")
SCORES = ("average_quiz_score", "midterm_score", "participation_score")
QUIZZES = ("quiz_oldest", "quiz_middle", "quiz_latest")
COUNTS = ("missed_sessions_count", "fee_delayed_days", "enrollment_months",
          "days_since_last_login", "support_tickets_count")
EVIDENCE = (*RATES, *SCORES, *QUIZZES, *COUNTS)
# group_id is deliberately NOT a model feature: it is kept only as an audit identifier.
FEATURES = EVIDENCE
ENGINEERED = ("engagement_index", "academic_mean", "absence_ratio", "quiz_trend")
TARGET = "dropped_out"


class DropoutSnapshot(BaseModel):
    """One student's measurements available at prediction time."""

    model_config = ConfigDict(extra="ignore")
    student_id: Identifier
    group_id: Identifier | None = None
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
    enrollment_months: MonthCount | None = None
    days_since_last_login: DayCount | None = None
    support_tickets_count: TicketCount | None = None

    @model_validator(mode="after")
    def require_evidence(self) -> Self:
        if all(getattr(self, field) is None for field in EVIDENCE):
            raise ValueError("provide at least one observed student measurement")
        return self


def load_labeled(path: Path) -> pd.DataFrame:
    """Load labeled data, stripping identity metadata other than the audit IDs."""
    data = pd.read_csv(path, dtype={"student_id": "string", "group_id": "string"})
    required = {"student_id", *RATES, *SCORES, *COUNTS, TARGET}
    if missing := required.difference(data.columns):
        raise ValueError(f"missing dataset columns: {sorted(missing)}")
    if data.empty or not data[TARGET].isin([0, 1]).all():
        raise ValueError("expected nonempty dataset with binary dropped_out")
    for column in COUNTS:  # nullable integers must reach the strict validator as ints
        data[column] = data[column].astype("Int64")
    records = data.astype(object).where(data.notna(), None).to_dict("records")
    clean = pd.DataFrame([DropoutSnapshot.model_validate(row).model_dump() for row in records])
    if clean.student_id.duplicated().any():
        raise ValueError("one snapshot per student is required for a disjoint split")
    for column in (*RATES, *SCORES, *QUIZZES, *COUNTS):
        clean[column] = clean[column].astype(float)
    clean[TARGET] = data[TARGET].astype(int)
    return clean


def engineer_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Add engagement, academic and quiz-trajectory signals to the raw measurements."""
    features = frame.loc[:, list(FEATURES)].copy()
    features["engagement_index"] = features[list(RATES)].mean(axis=1, skipna=True)
    features["academic_mean"] = features[list(SCORES)].mean(axis=1, skipna=True)
    features["absence_ratio"] = features["missed_sessions_count"] / 8.0

    quiz_scores = features.loc[:, QUIZZES].to_numpy(dtype=float)
    present = np.isfinite(quiz_scores)
    first = present.argmax(axis=1)
    last = len(QUIZZES) - 1 - present[:, ::-1].argmax(axis=1)
    rows = np.arange(len(features))
    span = last - first
    features["quiz_trend"] = np.divide(
        quiz_scores[rows, last] - quiz_scores[rows, first], span,
        out=np.full(len(features), np.nan), where=span > 0,
    )
    return features


def build_preprocessor() -> Pipeline:
    """Build an unfitted transformer safe to fit on each training fold."""
    numeric = Pipeline([
        ("impute", SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True)),
        ("scale", StandardScaler()),
    ])
    columns = ColumnTransformer([("numeric", numeric, [*FEATURES, *ENGINEERED])], remainder="drop")
    return Pipeline([("engineer", FunctionTransformer(engineer_features)), ("columns", columns)])


def prepare_splits(raw: Path = RAW_DATA, train_path: Path = TRAIN_DATA,
                   test_path: Path = TEST_DATA, seed: int = 42) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Persist validated, unscaled splits so fitted statistics stay inside CV."""
    data = load_labeled(raw)
    train, test = train_test_split(data, test_size=0.2, stratify=data[TARGET], random_state=seed)
    for subset, path in ((train, train_path), (test, test_path)):
        path.parent.mkdir(parents=True, exist_ok=True)
        subset.to_csv(path, index=False, encoding="utf-8", lineterminator="\n")
    return train, test
