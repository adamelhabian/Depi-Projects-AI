"""Importable FastAPI service boundary for dropout-risk scoring, explainability, and simulation.

`risk_score` (0-1, higher = riskier) is a ranking score, NOT a calibrated probability: the model is
trained with class weights, so scores run far above the real dropout rate. Show it as a level or a
relative score, never as "X% chance of dropping out".
"""

import sys
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parents[3]
if str(SRC_DIR) not in sys.path:  # the saved model is pickled under the `machine_learning` package
    sys.path.insert(0, str(SRC_DIR))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from machine_learning.models.dropout_risk_model import MODEL_PATH, DropoutRiskModel  # noqa: E402
from machine_learning.preprocessing.dropout_risk_preprocessor import (  # noqa: E402
    COUNTS, FEATURES, QUIZZES, RATES, SCORES, DropoutSnapshot,
)

from .academic_risk_service import InvalidStudentData  # noqa: E402  (one handler for all services)

NUMERIC_COLUMNS = (*RATES, *SCORES, *QUIZZES, *COUNTS)
MEDIUM_FRACTION = 0.7  # "medium" = at least this fraction of the trained threshold; "high" = flagged
MIN_IMPACT = 0.02  # ignore factors whose effect on the log-odds is negligible

CATEGORIES = {
    "low": {"ar": "مستقر / آمن", "en": "Safe / Stable"},
    "medium": {"ar": "متوسط / تحت الملاحظة", "en": "Moderate / Watchlist"},
    "high": {"ar": "مرتفع / معرض للتسرب", "en": "High / Dropout Risk"},
}

FACTOR_DESCRIPTIONS = {
    "attendance_rate": {
        "label_ar": "نسبة الحضور", "label_en": "Attendance Rate",
        "advice_ar": "التواصل مع الطالب وولي الأمر لمعرفة أسباب الغياب وحلها مبكراً.",
        "advice_en": "Contact the student and guardian to understand the causes of absence and address them early.",
    },
    "homework_completion_rate": {
        "label_ar": "نسبة تسليم الواجبات", "label_en": "Homework Completion Rate",
        "advice_ar": "متابعة الواجبات مع الطالب وتخفيف المطلوب منه مؤقتاً لإعادته للمسار.",
        "advice_en": "Follow up on assignments and temporarily ease the workload to bring the student back on track.",
    },
    "average_quiz_score": {
        "label_ar": "متوسط درجات الكويزات", "label_en": "Average Quiz Score",
        "advice_ar": "ترتيب جلسة دعم أكاديمي لإعادة الثقة ورفع المستوى.",
        "advice_en": "Arrange an academic support session to rebuild confidence and performance.",
    },
    "midterm_score": {
        "label_ar": "درجة امتحان نصف الفصل", "label_en": "Midterm Exam Score",
        "advice_ar": "مراجعة نتيجة الامتحان مع الطالب والاتفاق على خطة تحسين واضحة.",
        "advice_en": "Review the exam result with the student and agree on a clear improvement plan.",
    },
    "participation_score": {
        "label_ar": "درجة التفاعل والمشاركة", "label_en": "Classroom Participation",
        "advice_ar": "تشجيع الطالب على المشاركة وربطه بمجموعة مذاكرة.",
        "advice_en": "Encourage participation and connect the student with a study group.",
    },
    "quiz_oldest": {
        "label_ar": "درجة أول كويز", "label_en": "Initial Quiz Score",
        "advice_ar": "تثبيت الأساسيات التي بدأ بها الطالب ضعيفاً.",
        "advice_en": "Reinforce the foundations the student started out weak on.",
    },
    "quiz_middle": {
        "label_ar": "درجة كويز منتصف الفترة", "label_en": "Mid-period Quiz Score",
        "advice_ar": "مراجعة المحتوى وحل أسئلة تطبيقية مشابهة.",
        "advice_en": "Review the material and practise similar questions.",
    },
    "quiz_latest": {
        "label_ar": "درجة آخر كويز", "label_en": "Latest Quiz Score",
        "advice_ar": "حصة مراجعة سريعة للمفاهيم التي وردت في آخر كويز.",
        "advice_en": "Hold a quick review session on the concepts from the latest quiz.",
    },
    "quiz_trend": {
        "label_ar": "منحنى تطور/تراجع الكويزات", "label_en": "Quiz Score Trend",
        "advice_ar": "ملاحظة التراجع المستمر في الدرجات وعقد جلسة متابعة فردية.",
        "advice_en": "Note the continuing score drop and hold an individual check-in.",
    },
    "missed_sessions_count": {
        "label_ar": "عدد الحصص الغائبة", "label_en": "Missed Sessions Count",
        "advice_ar": "جدولة حصة تعويضية حتى لا يتراكم المحتوى الفائت.",
        "advice_en": "Schedule a makeup session so missed content does not pile up.",
    },
    "fee_delayed_days": {
        "label_ar": "أيام تأخر سداد المصروفات", "label_en": "Fee Payment Delay (days)",
        "advice_ar": "التحدث مع ولي الأمر عن تسهيلات السداد قبل أن يؤثر ذلك على استمرار الطالب.",
        "advice_en": "Talk to the guardian about easier payment options before it affects the student's continuation.",
    },
    "enrollment_months": {
        "label_ar": "مدة التسجيل بالأشهر", "label_en": "Months Enrolled",
        "advice_ar": "متابعة خاصة للطلاب الجدد خلال الأشهر الأولى من التسجيل.",
        "advice_en": "Give newer students extra attention during their first months.",
    },
    "days_since_last_login": {
        "label_ar": "أيام منذ آخر دخول للمنصة", "label_en": "Days Since Last Login",
        "advice_ar": "إرسال تذكير شخصي للطالب لإعادته إلى المنصة.",
        "advice_en": "Send a personal reminder to bring the student back to the platform.",
    },
    "support_tickets_count": {
        "label_ar": "عدد طلبات الدعم", "label_en": "Support Tickets",
        "advice_ar": "مراجعة طلبات الدعم المفتوحة وحل مشكلات الطالب سريعاً.",
        "advice_en": "Review the student's open support tickets and resolve issues quickly.",
    },
    "engagement_index": {
        "label_ar": "مؤشر التفاعل العام", "label_en": "Overall Engagement",
        "advice_ar": "وضع خطة لرفع التفاعل العام (الحضور والواجبات) خلال الأسابيع القادمة.",
        "advice_en": "Set a plan to lift overall engagement (attendance and homework) over the coming weeks.",
    },
    "academic_mean": {
        "label_ar": "المتوسط الأكاديمي العام", "label_en": "Overall Academic Level",
        "advice_ar": "دعم أكاديمي موجّه في المواد الأضعف.",
        "advice_en": "Provide targeted academic support in the weakest areas.",
    },
    "absence_ratio": {
        "label_ar": "نسبة الغياب", "label_en": "Absence Ratio",
        "advice_ar": "معالجة أسباب الغياب المتكرر مع الطالب وولي الأمر.",
        "advice_en": "Address the reasons for repeated absence with the student and guardian.",
    },
}


class DropoutRiskService:
    """Load a trusted artifact once per application worker."""

    def __init__(self, model_path: Path = MODEL_PATH) -> None:
        self.model = DropoutRiskModel.load(model_path)

    def _validate_student(self, student_data: dict) -> DropoutSnapshot:
        try:
            return DropoutSnapshot.model_validate(student_data)
        except ValidationError as exc:
            raise InvalidStudentData(str(exc.errors(include_input=False, include_context=False))) from exc

    @staticmethod
    def _frame(snapshots: list[DropoutSnapshot]) -> pd.DataFrame:
        frame = pd.DataFrame([snapshot.model_dump() for snapshot in snapshots])
        for column in NUMERIC_COLUMNS:
            frame[column] = pd.to_numeric(frame[column]).astype(float)
        return frame.loc[:, ["student_id", "group_id", *FEATURES]]

    def risk_level(self, score: float) -> str:
        if score >= self.model.threshold:
            return "high"
        return "medium" if score >= MEDIUM_FRACTION * self.model.threshold else "low"

    def _result(self, snapshot: DropoutSnapshot, score: float) -> dict:
        return {
            "student_id": snapshot.student_id, "group_id": snapshot.group_id,
            "risk_score": round(score, 4), "risk_threshold": round(self.model.threshold, 4),
            "risk_level": self.risk_level(score), "is_dropout_risk": int(score >= self.model.threshold),
            "model_version": self.model.model_version,
        }

    def predict(self, student_data: dict, include_explanation: bool = False) -> dict:
        """Return a JSON-safe prediction using the training-time decision threshold."""
        student = self._validate_student(student_data)
        score = float(self.model.probabilities(self._frame([student]))[0])
        result = self._result(student, score)
        if include_explanation:
            result["explanation"] = self.explain(student_data)
        return result

    def predict_batch(self, students: list[dict]) -> dict:
        """Score many students at once; the error message names the offending record."""
        if not students:
            raise InvalidStudentData("provide at least one student")
        snapshots = []
        for index, student_data in enumerate(students):
            try:
                snapshots.append(self._validate_student(student_data))
            except InvalidStudentData as exc:
                raise InvalidStudentData(f"student #{index}: {exc}") from exc
        scores = self.model.probabilities(self._frame(snapshots))
        results = [self._result(snapshot, float(score)) for snapshot, score in zip(snapshots, scores)]
        levels = [result["risk_level"] for result in results]
        return {"model_version": self.model.model_version, "count": len(results),
                "risk_counts": {level: levels.count(level) for level in ("high", "medium", "low")},
                "results": results}

    def _contributions(self, matrix: np.ndarray, names: list[str]) -> dict[str, float] | None:
        """Per-feature effect on the log-odds, merged with its missing-value indicator."""
        classifier = self.model.pipeline.named_steps["classifier"]
        if hasattr(classifier, "coef_"):  # linear model: coefficient x scaled value is exact
            values = classifier.coef_[0] * matrix[0]
        elif hasattr(classifier, "get_booster"):  # XGBoost: native TreeSHAP, like academic risk
            import xgboost as xgb
            values = classifier.get_booster().predict(
                xgb.DMatrix(matrix, feature_names=names), pred_contribs=True)[0, :-1]
        else:
            return None
        aggregated: dict[str, float] = {}
        for name, value in zip(names, values):
            key = name.replace("numeric__", "").replace("missingindicator_", "")
            aggregated[key] = aggregated.get(key, 0.0) + float(value)
        return aggregated

    @staticmethod
    def _factor(key: str, impact: float) -> dict:
        meta = FACTOR_DESCRIPTIONS[key]
        return {"feature": key, "label_ar": meta["label_ar"], "label_en": meta["label_en"],
                "impact": round(impact, 3)}

    def explain(self, student_data: dict) -> dict:
        """Explain the score using recorded measurements only.

        Measurements the snapshot lacks are imputed by the pipeline, so they are never offered as
        reasons: they are listed in `inputs.not_recorded` and their combined effect is reported in
        `inputs.not_recorded_impact` instead.
        """
        student = self._validate_student(student_data)
        frame = self._frame([student])
        score = float(self.model.probabilities(frame)[0])

        preprocessor = self.model.pipeline.named_steps["preprocess"]
        matrix = preprocessor.transform(frame.loc[:, list(FEATURES)])
        names = [str(name) for name in preprocessor.named_steps["columns"].get_feature_names_out()]
        aggregated = self._contributions(matrix, names) or {}

        features = student.model_dump()
        used = {key: features[key] for key in FEATURES if features[key] is not None}
        observed = set(used)  # engineered inputs count only when what they are built from is recorded
        if any(key in used for key in RATES):
            observed.add("engagement_index")
        if any(key in used for key in SCORES):
            observed.add("academic_mean")
        if "missed_sessions_count" in used:
            observed.add("absence_ratio")
        if sum(key in used for key in QUIZZES) >= 2:
            observed.add("quiz_trend")

        ranked = sorted(
            ((key, value) for key, value in aggregated.items()
             if key in observed and key in FACTOR_DESCRIPTIONS and abs(value) >= MIN_IMPACT),
            key=lambda item: abs(item[1]), reverse=True)
        top_risk = [self._factor(key, value) for key, value in ranked if value > 0][:3]
        top_protective = [self._factor(key, value) for key, value in ranked if value < 0][:3]
        advice_ar = [FACTOR_DESCRIPTIONS[item["feature"]]["advice_ar"] for item in top_risk[:2]]
        advice_en = [FACTOR_DESCRIPTIONS[item["feature"]]["advice_en"] for item in top_risk[:2]]
        level = self.risk_level(score)
        return {
            "student_id": student.student_id, "risk_score": round(score, 4),
            "threshold": round(self.model.threshold, 4), "is_dropout_risk": int(level == "high"),
            "risk_category": CATEGORIES[level],
            "top_risk_factors": top_risk, "top_protective_factors": top_protective,
            "recommended_actions": {
                "ar": advice_ar or ["الاستمرار في المتابعة الدورية للطالب."],
                "en": advice_en or ["Continue regular periodic student tracking."],
            },
            "inputs": {
                "used": used,
                "not_recorded": [key for key in FEATURES if key not in used],
                "not_recorded_impact": round(
                    sum(value for key, value in aggregated.items() if key not in observed), 3),
            },
        }

    def simulate_what_if(self, student_data: dict, changes: dict) -> dict:
        """Simulate how proposed changes (e.g. better attendance) would move the student's risk."""
        unknown = sorted(set(changes) - set(NUMERIC_COLUMNS))
        if unknown:
            raise InvalidStudentData(f"cannot simulate changes to: {unknown}")
        base = self._validate_student(student_data)
        simulated = self._validate_student({**student_data, **changes})
        base_score, simulated_score = (float(v) for v in self.model.probabilities(
            self._frame([base, simulated])))
        threshold = self.model.threshold
        return {
            "student_id": base.student_id, "changes_applied": changes,
            "baseline_risk_score": round(base_score, 4), "simulated_risk_score": round(simulated_score, 4),
            "risk_reduction": max(0.0, round(base_score - simulated_score, 4)),
            "baseline_is_dropout_risk": int(base_score >= threshold),
            "simulated_is_dropout_risk": int(simulated_score >= threshold),
            "rescued_from_risk": bool(base_score >= threshold and simulated_score < threshold),
        }
