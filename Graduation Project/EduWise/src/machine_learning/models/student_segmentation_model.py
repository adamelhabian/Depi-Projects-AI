"""Versioned, trusted on-disk student-segmentation pipeline."""

from dataclasses import dataclass
import hashlib
from importlib.metadata import version
import os
from pathlib import Path
import platform
from tempfile import NamedTemporaryFile

import joblib
import numpy as np
import pandas as pd
from sklearn.pipeline import Pipeline

from machine_learning.preprocessing.student_segmentation_preprocessor import (
    SEGMENTATION_FEATURES,
)

MODEL_LIBRARIES = ("numpy", "pandas", "scikit-learn", "joblib", "scipy")


class ModelUnavailableError(RuntimeError):
    """The requested trained pipeline cannot be loaded or used."""


def runtime_versions() -> dict[str, str]:
    """Serialization compatibility depends on these Python and library versions."""
    return {
        "python": ".".join(platform.python_version_tuple()[:2]),
        **{name: version(name) for name in MODEL_LIBRARIES},
    }


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@dataclass
class StudentSegmentationModel:
    """Keep clustering metadata and training provenance with the fitted pipeline."""

    pipeline: Pipeline
    cluster_count: int
    model_version: str
    features: tuple[str, ...]
    versions: dict[str, str]
    data_sha256: str
    selection: dict

    def predict(self, frame: pd.DataFrame) -> np.ndarray:
        """Predict integer cluster assignments for input student records."""
        missing = [col for col in self.features if col not in frame.columns]
        if missing:
            raise ValueError(f"missing required features: {missing}")

        labels = np.asarray(self.pipeline.predict(frame.loc[:, list(self.features)]), dtype=int)
        if labels.ndim != 1 or len(labels) != len(frame):
            raise ModelUnavailableError("model returned invalid cluster predictions")
        if np.any(labels < 0) or np.any(labels >= self.cluster_count):
            raise ModelUnavailableError("model returned out-of-range cluster id")
        return labels

    def save(self, path: Path) -> None:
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
    def load(cls, path: Path) -> "StudentSegmentationModel":
        """Load a project-controlled joblib file. Never accept uploaded pickles."""
        try:
            model = joblib.load(path)
            if (
                not isinstance(model, cls)
                or tuple(model.features) != tuple(SEGMENTATION_FEATURES)
                or not isinstance(model.cluster_count, int)
                or model.cluster_count < 2
                or not model.model_version
                or model.versions != runtime_versions()
            ):
                raise ValueError("incompatible artifact schema, runtime, or clusterer")
        except Exception as exc:
            raise ModelUnavailableError(
                f"cannot load student segmentation model at {path}: {exc}"
            ) from exc
        return model