"""Dropout risk and student segmentation inference on the team's trained artifacts.

Both pipelines were trained by ``src/machine_learning/training/train_dropout_risk.py`` and
``train_student_segmentation.py``. Those modules import their package as ``machine_learning``
(not ``src.machine_learning``) and the joblib artifacts are pickled under that module path, so
``src/`` is put on ``sys.path`` before they are imported. Each loader refuses an artifact saved with
other Python or library versions; retrain with the API's runtime when those change.
"""

import json
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

SRC = Path(__file__).resolve().parents[2]
if str(SRC) not in sys.path:
    sys.path.append(str(SRC))

from machine_learning.models.dropout_risk_model import DropoutRiskModel  # noqa: E402
from machine_learning.models.student_segmentation_model import StudentSegmentationModel  # noqa: E402
from machine_learning.preprocessing.dropout_risk_preprocessor import (  # noqa: E402
    ENGINEERED as DROPOUT_ENGINEERED,
    EVIDENCE as DROPOUT_EVIDENCE,
    QUIZZES,
    RATES,
    SCORES,
)
from machine_learning.preprocessing.student_segmentation_preprocessor import (  # noqa: E402
    BASE_NUMERIC,
    OPTIONAL_NUMERIC,
)

SEGMENTATION_MODEL_PATH = SRC.parent / "storage" / "models" / "student_segmentation_pipeline.joblib"
SEGMENTATION_METRICS = SRC / "machine_learning" / "evaluation" / "student_segmentation_metrics.json"
SEGMENTATION_EVIDENCE = (*BASE_NUMERIC, *OPTIONAL_NUMERIC)

TOP_FACTORS = 3
MIN_IMPACT = 0.02
DROPOUT_WATCH_FROM = 0.15  # display band, not trained: moderate from here, high from the trained threshold

LABELS = {
    "attendance_rate": ("Attendance rate", "نسبة الحضور"),
    "homework_completion_rate": ("Homework completion", "نسبة تسليم الواجبات"),
    "average_quiz_score": ("Average quiz score", "متوسط درجات الكويزات"),
    "midterm_score": ("Midterm score", "درجة امتحان نصف الفصل"),
    "participation_score": ("Participation", "المشاركة"),
    "quiz_oldest": ("First quiz", "الكويز الأول"),
    "quiz_middle": ("Middle quiz", "الكويز الأوسط"),
    "quiz_latest": ("Latest quiz", "آخر كويز"),
    "missed_sessions_count": ("Missed sessions", "عدد الحصص الفائتة"),
    "fee_delayed_days": ("Fee payment delay", "التأخر في دفع المصروفات"),
    "enrollment_months": ("Months enrolled", "مدة الاشتراك بالشهور"),
    "days_since_last_login": ("Days since last login", "أيام منذ آخر دخول"),
    "support_tickets_count": ("Support requests", "عدد طلبات الدعم"),
    "engagement_index": ("Engagement (attendance and homework)", "الالتزام (الحضور والواجبات)"),
    "academic_mean": ("Academic average", "المتوسط الأكاديمي"),
    "absence_ratio": ("Absence ratio", "نسبة الغياب"),
    "quiz_trend": ("Quiz trend", "اتجاه درجات الكويزات"),
    "attendance": ("Attendance & absences", "الحضور والغياب"),
}
# Attendance rate, missed sessions and the ratios built from them measure one thing, so a linear
# model splits their weight with opposite signs. They are reported as one combined factor.
ATTENDANCE_FAMILY = ("attendance_rate", "missed_sessions_count", "absence_ratio")
# An engineered input counts as recorded when any measurement it is built from was recorded.
DROPOUT_SOURCES = {
    "engagement_index": RATES,
    "academic_mean": SCORES,
    "absence_ratio": ("missed_sessions_count",),
}
ATTENDANCE_ONLY = {"attendance_rate", "missed_sessions_count"}
DROPOUT_LEVELS = {
    "insufficient": ("Not enough data for a dropout estimate", "بيانات غير كافية لتقدير خطر الانسحاب"),
    "low": ("Low dropout risk", "خطر انسحاب منخفض"),
    "moderate": ("Moderate dropout risk", "خطر انسحاب متوسط"),
    "high": ("High dropout risk", "خطر انسحاب مرتفع"),
}
DROPOUT_ACTIONS = {
    "insufficient": ("Record homework, quiz or fee data to estimate dropout risk.",
                     "سجّل الواجبات أو الكويزات أو المصروفات لتقدير خطر الانسحاب."),
    "low": ("Keep the regular follow-up.", "الاستمرار في المتابعة المعتادة."),
    "moderate": ("Check in with the student and guardian this week.", "التواصل مع الطالب وولي الأمر خلال هذا الأسبوع."),
    "high": ("Call the guardian and agree on a retention plan.", "الاتصال بولي الأمر والاتفاق على خطة للاستمرار."),
}
SEGMENT_NAMES = [  # ordered from the strongest to the weakest academic profile
    ("Engaged achievers", "متفوقون وملتزمون",
     "High attendance, homework and scores. Keep them challenged.",
     "حضور وواجبات ودرجات مرتفعة. يحتاجون تحديات إضافية."),
    ("Steady middle", "مستوى متوسط مستقر",
     "Average results with room to grow. Targeted practice helps most.",
     "نتائج متوسطة وقابلة للتحسن. التدريب الموجّه يفيدهم أكثر."),
    ("Needs support", "يحتاجون دعماً",
     "Lower attendance, homework and scores. Plan extra follow-up.",
     "حضور وواجبات ودرجات أقل. يحتاجون متابعة إضافية."),
]


def _label(feature: str) -> dict[str, str]:
    en, ar = LABELS[feature]
    return {"en": en, "ar": ar}


def _numeric_frame(values: dict, columns: tuple[str, ...]) -> pd.DataFrame:
    return pd.DataFrame([{column: values.get(column) for column in columns}], dtype=float)


@lru_cache(maxsize=1)
def dropout_model() -> DropoutRiskModel:
    return DropoutRiskModel.load()


@lru_cache(maxsize=1)
def segmentation_model() -> StudentSegmentationModel:
    return StudentSegmentationModel.load(SEGMENTATION_MODEL_PATH)


@lru_cache(maxsize=1)
def segment_catalog() -> dict[int, dict]:
    """Name each cluster by ranking the trained profiles on their academic average."""
    profiles = json.loads(SEGMENTATION_METRICS.read_text(encoding="utf-8"))["cluster_profiles"]
    ranked = sorted(profiles, key=lambda p: np.mean([p["means"][key] for key in SCORES]), reverse=True)
    if len(ranked) != len(SEGMENT_NAMES):
        raise ValueError("segment names do not match the trained cluster count")
    catalog = {}
    for profile, (en, ar, about_en, about_ar) in zip(ranked, SEGMENT_NAMES, strict=True):
        catalog[int(profile["cluster"])] = {
            "label": {"en": en, "ar": ar},
            "description": {"en": about_en, "ar": about_ar},
            "share": round(float(profile["share"]), 4),
            "profile": {key: round(float(value), 2) for key, value in profile["means"].items()},
        }
    return catalog


def dropout_contributions(model: DropoutRiskModel, frame: pd.DataFrame) -> dict[str, float]:
    """Log-odds contribution of each input for a linear classifier: coefficient times scaled value."""
    preprocess, classifier = model.pipeline.named_steps["preprocess"], model.pipeline.named_steps["classifier"]
    if not hasattr(classifier, "coef_"):
        return {}
    names = list(preprocess.named_steps["columns"].get_feature_names_out())
    values = np.asarray(preprocess.transform(frame))[0] * classifier.coef_[0]
    totals: dict[str, float] = {}
    for name, value in zip(names, values, strict=True):
        key = name.split("__", 1)[-1].removeprefix("missingindicator_")
        totals[key] = totals.get(key, 0.0) + float(value)
    return totals


def predict_dropout(features: dict) -> dict:
    model = dropout_model()
    frame = _numeric_frame(features, tuple(model.features))
    probability = float(model.probabilities(frame)[0])
    flagged = probability >= model.threshold
    used = {key: features[key] for key in DROPOUT_EVIDENCE if features.get(key) is not None}
    # With attendance alone the other inputs are imputed as average, which pulls the probability
    # down; below the threshold that is not evidence of low risk, so say the data is not enough.
    limited = set(used) <= ATTENDANCE_ONLY
    level = ("high" if flagged else "insufficient" if limited
             else "moderate" if probability >= DROPOUT_WATCH_FROM else "low")

    observed = set(used)
    observed |= {key for key, sources in DROPOUT_SOURCES.items() if observed.intersection(sources)}
    if sum(key in used for key in QUIZZES) >= 2:
        observed.add("quiz_trend")
    contributions = dropout_contributions(model, frame)
    family = set(ATTENDANCE_FAMILY)
    if features.get("homework_completion_rate") is None:
        family.add("engagement_index")  # without homework it is built from attendance alone
    if observed & family:
        contributions["attendance"] = sum(contributions.pop(key, 0.0) for key in family if key in observed)
        observed = (observed - family) | {"attendance"}
    ranked = sorted(
        ((key, value) for key, value in contributions.items()
         if key in observed and key in LABELS and abs(value) >= MIN_IMPACT),
        key=lambda item: abs(item[1]), reverse=True,
    )
    factor = lambda key, value: {"feature": key, "label": _label(key), "impact": round(value, 3)}  # noqa: E731
    action_en, action_ar = DROPOUT_ACTIONS[level]
    category_en, category_ar = DROPOUT_LEVELS[level]
    return {
        "student_id": features["student_id"],
        "model_version": model.model_version,
        "dropout_probability": round(probability, 4),
        "dropout_threshold": round(float(model.threshold), 4),
        "likely_to_drop_out": bool(flagged),
        "dropout_level": level,
        "dropout_category": {"en": category_en, "ar": category_ar},
        "top_risk_factors": [factor(k, v) for k, v in ranked if v > 0][:TOP_FACTORS],
        "top_protective_factors": [factor(k, v) for k, v in ranked if v < 0][:TOP_FACTORS],
        "recommended_action": {"en": action_en, "ar": action_ar},
        "inputs": {"used": used, "not_recorded": [key for key in DROPOUT_EVIDENCE if key not in used]},
    }


def nearest_on_recorded(model: StudentSegmentationModel, frame: pd.DataFrame, recorded: set[str]) -> int:
    """Nearest trained centre, measured only on the scaled columns of recorded measurements.

    The k-means fit includes missing-value indicators, so a student with most measurements
    unrecorded falls into the small cluster of incomplete records whatever the recorded values
    are. Comparing only what was recorded keeps the trained centres and lets those values decide.
    """
    preprocess, kmeans = model.pipeline.named_steps["preprocess"], model.pipeline.named_steps["cluster"]
    names = [name.split("__", 1)[-1] for name in preprocess.named_steps["columns"].get_feature_names_out()]
    keep = [i for i, name in enumerate(names) if name in recorded]
    point = np.asarray(preprocess.transform(frame))[0, keep]
    distances = ((kmeans.cluster_centers_[:, keep] - point) ** 2).sum(axis=1)
    return int(np.argmin(distances))


def predict_segment(features: dict) -> dict:
    model = segmentation_model()
    numeric = tuple(column for column in model.features if column != "group_id")
    frame = _numeric_frame(features, numeric)
    frame.insert(0, "group_id", features["group_id"])
    frame = frame.loc[:, list(model.features)]
    used = {key: features[key] for key in SEGMENTATION_EVIDENCE if features.get(key) is not None}
    complete = all(key in used for key in BASE_NUMERIC)
    if complete:
        segment = int(model.predict(frame)[0])
    else:
        recorded = set(used) | ({"absence_ratio"} if "missed_sessions_count" in used else set())
        segment = nearest_on_recorded(model, frame, recorded)
    entry = segment_catalog()[segment]
    return {
        "student_id": features["student_id"],
        "model_version": model.model_version,
        "segment": segment,
        "matched_on": "all measurements" if complete else "recorded measurements only",
        **entry,
        "inputs": {"used": used, "not_recorded": [key for key in SEGMENTATION_EVIDENCE if key not in used]},
    }


__all__ = ["DROPOUT_ENGINEERED", "predict_dropout", "predict_segment", "segment_catalog"]
