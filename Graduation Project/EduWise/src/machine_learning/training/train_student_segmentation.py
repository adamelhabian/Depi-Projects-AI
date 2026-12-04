"""Train and evaluate an unsupervised student segmentation model."""

from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.metrics import (
    calinski_harabasz_score,
    davies_bouldin_score,
    silhouette_score,
)
from sklearn.pipeline import Pipeline

from machine_learning.models.student_segmentation_model import (
    StudentSegmentationModel,
    file_digest,
    runtime_versions,
)
from machine_learning.preprocessing.student_segmentation_preprocessor import (
    SEGMENTATION_FEATURES,
    build_segmentation_preprocessor,
    load_segmentation_data,
)


@dataclass(frozen=True)
class SegmentationTrainingConfig:
    """Configuration for clustering model selection and artifact output."""

    k_min: int = 2
    k_max: int = 6
    random_state: int = 42
    n_init: int = 20
    model_version: str = "student-segmentation-v1"


def evaluate_candidates(
    features_matrix: np.ndarray,
    config: SegmentationTrainingConfig,
) -> tuple[int, dict[int, float], list[dict]]:
    """Evaluate candidate cluster counts and return best_k, scores, and details."""
    n_samples = features_matrix.shape[0]
    upper_k = min(config.k_max, n_samples - 1)
    if upper_k < config.k_min:
        raise ValueError(
            f"not enough samples ({n_samples}) to evaluate k in [{config.k_min}, {config.k_max}]"
        )

    scores: dict[int, float] = {}
    candidates: list[dict] = []
    best_k = config.k_min
    best_score = -1.0

    for k in range(config.k_min, upper_k + 1):
        model = KMeans(
            n_clusters=k,
            random_state=config.random_state,
            n_init=config.n_init,
        )
        labels = model.fit_predict(features_matrix)
        if len(np.unique(labels)) < 2:
            continue
        score = float(silhouette_score(features_matrix, labels))
        db_score = float(davies_bouldin_score(features_matrix, labels))
        ch_score = float(calinski_harabasz_score(features_matrix, labels))

        scores[k] = round(score, 4)
        candidates.append({
            "clusterer": "KMeans",
            "parameters": {
                "n_clusters": k,
                "random_state": config.random_state,
                "n_init": config.n_init,
            },
            "silhouette_score": score,
            "davies_bouldin_score": db_score,
            "calinski_harabasz_score": ch_score,
            "inertia": float(model.inertia_),
        })
        if score > best_score:
            best_score = score
            best_k = k

    if not candidates:
        raise ValueError("unable to compute clustering metrics across candidate cluster counts")

    return best_k, scores, candidates


def select_best_k(
    features_matrix: np.ndarray,
    config: SegmentationTrainingConfig,
) -> tuple[int, dict[int, float]]:
    """Evaluate candidate cluster counts using silhouette score."""
    best_k, scores, _ = evaluate_candidates(features_matrix, config)
    return best_k, scores


def build_segmentation_pipeline(
    n_clusters: int,
    config: SegmentationTrainingConfig,
    include_group: bool = False,
) -> Pipeline:
    """Combine feature preprocessing and KMeans clustering into one pipeline."""
    preprocessor = build_segmentation_preprocessor(include_group=include_group)
    clusterer = KMeans(
        n_clusters=n_clusters,
        random_state=config.random_state,
        n_init=config.n_init,
    )
    return Pipeline([
        ("preprocess", preprocessor),
        ("cluster", clusterer),
    ])


def summarize_segments(df: pd.DataFrame, labels: np.ndarray) -> pd.DataFrame:
    """Compute human-readable profile averages per cluster for inspection."""
    summary_df = df.copy()
    summary_df["segment"] = labels

    numeric_cols = [
        col
        for col in [
            "attendance_rate",
            "homework_completion_rate",
            "average_quiz_score",
            "midterm_score",
            "participation_score",
            "missed_sessions_count",
            "fee_delayed_days",
        ]
        if col in summary_df.columns
    ]

    grouped = summary_df.groupby("segment", as_index=True)
    profile = grouped[numeric_cols].mean(numeric_only=True).round(2)
    profile.insert(0, "students_count", grouped["student_id"].count())
    profile["share_pct"] = (profile["students_count"] / len(summary_df) * 100).round(1)
    return profile


def train_segmentation(
    data_path: Path,
    model_out: Path,
    assignments_out: Path,
    summary_out: Path | None = None,
    include_group: bool = False,
    config: SegmentationTrainingConfig = SegmentationTrainingConfig(),
) -> dict:
    """Run full segmentation training, export artifacts, and return metrics."""
    data_sha256 = file_digest(data_path)
    raw_df = load_segmentation_data(data_path)

    # Fit preprocessor first to select optimal cluster count on transformed features
    preprocessor = build_segmentation_preprocessor(include_group=include_group)
    transformed_x = preprocessor.fit_transform(raw_df)

    best_k, silhouette_scores, candidates = evaluate_candidates(transformed_x, config)
    winner_candidate = next(
        item for item in candidates if item["parameters"]["n_clusters"] == best_k
    )

    # Fit full pipeline for end-to-end inference on new student snapshots
    full_pipeline = build_segmentation_pipeline(
        n_clusters=best_k,
        config=config,
        include_group=include_group,
    )
    labels = full_pipeline.fit_predict(raw_df)

    selection = {
        "winner": {
            "clusterer": "KMeans",
            "parameters": {
                "n_clusters": best_k,
                "random_state": config.random_state,
                "n_init": config.n_init,
            },
            "silhouette_score": winner_candidate["silhouette_score"],
            "davies_bouldin_score": winner_candidate["davies_bouldin_score"],
            "calinski_harabasz_score": winner_candidate["calinski_harabasz_score"],
        },
        "candidates": candidates,
        "k_range": [config.k_min, config.k_max],
        "seed": config.random_state,
        "include_group": include_group,
        "data_sha256": data_sha256,
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
    }

    artifact = StudentSegmentationModel(
        pipeline=full_pipeline,
        cluster_count=int(best_k),
        model_version=config.model_version,
        features=tuple(SEGMENTATION_FEATURES),
        versions=runtime_versions(),
        data_sha256=data_sha256,
        selection=selection,
    )
    artifact.save(model_out)

    assignments_out.parent.mkdir(parents=True, exist_ok=True)
    assignments = pd.DataFrame({
        "student_id": raw_df["student_id"],
        "group_id": raw_df["group_id"],
        "segment": labels,
    })
    assignments.to_csv(assignments_out, index=False, encoding="utf-8", lineterminator="\n")

    profile = summarize_segments(raw_df, labels)
    if summary_out is not None:
        summary_out.parent.mkdir(parents=True, exist_ok=True)
        profile.to_csv(summary_out, encoding="utf-8", lineterminator="\n")

    metrics = {
        "model_version": config.model_version,
        "best_k": best_k,
        "silhouette_scores": silhouette_scores,
        "best_silhouette_score": silhouette_scores[best_k],
        "total_students": int(len(raw_df)),
        "data_sha256": data_sha256,
    }
    return metrics


if __name__ == "__main__":
    eduwise_root = Path(__file__).resolve().parents[3]
    default_data_path = eduwise_root / "data" / "student_academic_risk.csv"
    if not default_data_path.exists():
        default_data_path = eduwise_root / "data" / "raw" / "student_academic_risk.csv"

    metrics = train_segmentation(
        data_path=default_data_path,
        model_out=eduwise_root / "storage" / "models" / "student_segmentation_pipeline.joblib",
        assignments_out=eduwise_root / "data" / "processed" / "student_segments.csv",
        summary_out=eduwise_root / "data" / "processed" / "segment_profiles.csv",
        include_group=False,
    )
    print(json.dumps(metrics, indent=2, ensure_ascii=False))