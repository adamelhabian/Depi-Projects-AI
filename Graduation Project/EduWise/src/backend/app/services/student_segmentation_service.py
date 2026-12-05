"""Importable FastAPI service boundary for student behavioural segmentation."""

import sys
import warnings
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parents[3]
if str(SRC_DIR) not in sys.path:  # the saved model is pickled under the `machine_learning` package
    sys.path.insert(0, str(SRC_DIR))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from machine_learning.models.student_segmentation_model import StudentSegmentationModel  # noqa: E402
from machine_learning.preprocessing.student_segmentation_preprocessor import (  # noqa: E402
    ALL_NUMERIC_FEATURES, BASE_NUMERIC, OPTIONAL_NUMERIC, StudentSegmentSnapshot,
)

from .academic_risk_service import InvalidStudentData  # noqa: E402  (one handler for all services)

MODEL_PATH = SRC_DIR.parent / "storage" / "models" / "student_segmentation_pipeline.joblib"
NUMERIC_COLUMNS = (*BASE_NUMERIC, *OPTIONAL_NUMERIC)

# Cluster ids are arbitrary and change when the model is retrained, so names come from the fitted
# cluster centres: segments are ranked by engagement + academic level (best = rank 1).
THREE_SEGMENT_NAMES = (
    ("high_performers", "High performers", "ملتزمون"),
    ("average", "Average", "متوسطو الأداء"),
    ("struggling", "Struggling", "متعثرون"),
)


class StudentSegmentationService:
    """Load a trusted artifact once per application worker."""

    def __init__(self, model_path: Path = MODEL_PATH) -> None:
        self.model = StudentSegmentationModel.load(model_path)
        self._segments = self._build_segments(self.model)

    @staticmethod
    def _build_segments(model: StudentSegmentationModel) -> dict[int, dict]:
        centers = model.pipeline.named_steps["cluster"].cluster_centers_
        position = {name: index for index, name in enumerate(ALL_NUMERIC_FEATURES)}
        score = centers[:, position["engagement_index"]] + centers[:, position["academic_mean"]]
        segments = {}
        for rank, cluster_id in enumerate(np.argsort(-score), start=1):
            if model.cluster_count == len(THREE_SEGMENT_NAMES):
                key, label_en, label_ar = THREE_SEGMENT_NAMES[rank - 1]
            else:
                key, label_en, label_ar = f"segment_rank_{rank}", f"Segment rank {rank}", f"المجموعة {rank}"
            segments[int(cluster_id)] = {"segment_id": int(cluster_id), "segment_key": key,
                                         "segment_label_ar": label_ar, "segment_label_en": label_en,
                                         "segment_rank": rank}
        return segments

    def list_segments(self) -> dict:
        """All segments of the current model, best first (useful for chart legends)."""
        ordered = sorted(self._segments.values(), key=lambda segment: segment["segment_rank"])
        return {"model_version": self.model.model_version, "segments": ordered}

    def _validate_student(self, student_data: dict) -> StudentSegmentSnapshot:
        try:
            snapshot = StudentSegmentSnapshot.model_validate(student_data)
        except ValidationError as exc:
            raise InvalidStudentData(str(exc.errors(include_input=False, include_context=False))) from exc
        if all(getattr(snapshot, column) is None for column in BASE_NUMERIC):
            # fee_delayed_days defaults to 0, so it cannot count as evidence on its own
            raise InvalidStudentData("provide at least one attendance or academic measurement")
        return snapshot

    def _segment_all(self, snapshots: list[StudentSegmentSnapshot]) -> list[dict]:
        frame = pd.DataFrame([snapshot.model_dump() for snapshot in snapshots])
        for column in NUMERIC_COLUMNS:
            frame[column] = pd.to_numeric(frame[column]).astype(float)
        with warnings.catch_warnings():  # students without quizzes legitimately give all-NaN slices
            warnings.simplefilter("ignore", RuntimeWarning)
            labels = self.model.predict(frame)
        return [{"student_id": snapshot.student_id, "group_id": snapshot.group_id,
                 **self._segments[int(label)], "model_version": self.model.model_version}
                for snapshot, label in zip(snapshots, labels)]

    def predict(self, student_data: dict) -> dict:
        """Return the student's segment as a flat, JSON-safe dict."""
        return self._segment_all([self._validate_student(student_data)])[0]

    def predict_batch(self, students: list[dict]) -> dict:
        """Segment many students at once; the error message names the offending record."""
        if not students:
            raise InvalidStudentData("provide at least one student")
        snapshots = []
        for index, student_data in enumerate(students):
            try:
                snapshots.append(self._validate_student(student_data))
            except InvalidStudentData as exc:
                raise InvalidStudentData(f"student #{index}: {exc}") from exc
        results = self._segment_all(snapshots)
        counts: dict[str, int] = {}
        for result in results:
            counts[result["segment_key"]] = counts.get(result["segment_key"], 0) + 1
        return {"model_version": self.model.model_version, "count": len(results),
                "segment_counts": counts, "results": results}
