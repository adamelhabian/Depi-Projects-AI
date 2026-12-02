"""Evaluate a saved student segmentation artifact and export metrics."""

from datetime import datetime, timezone
import json
import logging
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import (
    calinski_harabasz_score,
    davies_bouldin_score,
    silhouette_score,
)

from machine_learning.models.student_segmentation_model import (
    StudentSegmentationModel,
    file_digest,
)
from machine_learning.preprocessing.student_segmentation_preprocessor import (
    load_segmentation_data,
)


def _extract_feature_matrix(model: StudentSegmentationModel, data: pd.DataFrame) -> np.ndarray:
    """Transform input dataframe up to the step right before clustering."""
    pipeline = model.pipeline
    if hasattr(pipeline, "named_steps") and "preprocess" in pipeline.named_steps:
        return pipeline.named_steps["preprocess"].transform(data)
    if hasattr(pipeline, "steps") and len(pipeline.steps) > 1:
        return pipeline[:-1].transform(data)
    raise ValueError("pipeline must expose a preprocessing step before clustering")


def _build_cluster_profiles(data: pd.DataFrame, labels: np.ndarray) -> list[dict]:
    """Summarize student count, share, and mean metrics per cluster."""
    df = data.copy()
    df["cluster"] = labels
    total = len(df)

    metric_cols = [
        col
        for col in (
            "attendance_rate",
            "homework_completion_rate",
            "average_quiz_score",
            "midterm_score",
            "participation_score",
            "missed_sessions_count",
            "fee_delayed_days",
        )
        if col in df.columns
    ]

    profiles: list[dict] = []
    for cluster_id, group in df.groupby("cluster", sort=True):
        count = int(len(group))
        means = {
            col: round(float(group[col].mean(skipna=True)), 4)
            for col in metric_cols
            if group[col].notna().any()
        }
        profiles.append({
            "cluster": int(cluster_id),
            "count": count,
            "share": round(count / total, 6) if total else 0.0,
            "means": means,
        })
    return profiles


def evaluate(
    model_path: Path,
    data_path: Path,
    output: Path,
) -> dict:
    """Evaluate a saved StudentSegmentationModel artifact and export JSON report."""
    current_sha256 = file_digest(data_path)
    model = StudentSegmentationModel.load(model_path)
    if current_sha256 != model.data_sha256:
        raise ValueError("dataset differs from the snapshot recorded during training")

    data = load_segmentation_data(data_path)
    labels = model.predict(data)
    features_matrix = _extract_feature_matrix(model, data)

    n_samples = int(len(data))
    n_clusters = int(len(np.unique(labels)))
    can_score = n_clusters >= 2 and n_samples > n_clusters

    silhouette = float(silhouette_score(features_matrix, labels)) if can_score else None
    davies_bouldin = float(davies_bouldin_score(features_matrix, labels)) if can_score else None
    calinski_harabasz = float(calinski_harabasz_score(features_matrix, labels)) if can_score else None

    clusterer = getattr(model.pipeline, "named_steps", {}).get("cluster")
    inertia = float(getattr(clusterer, "inertia_", np.nan)) if clusterer is not None else None
    if inertia is not None and np.isnan(inertia):
        inertia = None

    report = {
        "model_version": model.model_version,
        "clusterer": type(clusterer).__name__ if clusterer is not None else type(model.pipeline).__name__,
        "provenance": "Student cohort behavioral and assessment profile for unsupervised segmentation.",
        "evaluated_at_utc": datetime.now(timezone.utc).isoformat(),
        "sample_count": n_samples,
        "cluster_count": n_clusters,
        "silhouette_score": silhouette,
        "davies_bouldin_score": davies_bouldin,
        "calinski_harabasz_score": calinski_harabasz,
        "inertia": inertia,
        "cluster_profiles": _build_cluster_profiles(data, labels),
        "selection": model.selection,
        "versions": model.versions,
        "data_sha256": model.data_sha256,
    }

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    eduwise_root = Path(__file__).resolve().parents[3]
    default_data_path = eduwise_root / "data" / "student_academic_risk.csv"
    if not default_data_path.exists():
        default_data_path = eduwise_root / "data" / "raw" / "student_academic_risk.csv"

    metrics = evaluate(
        model_path=eduwise_root / "storage" / "models" / "student_segmentation_pipeline.joblib",
        data_path=default_data_path,
        output=Path(__file__).resolve().parent / "student_segmentation_metrics.json",
    )
    sil = metrics["silhouette_score"]
    logging.info(
        "Clusters: %d | Silhouette: %s",
        metrics["cluster_count"],
        f"{sil:.4f}" if sil is not None else "N/A",
    )