"""Evaluate a saved dropout model against the exact holdout reserved during training."""

import json
import logging
from pathlib import Path

from sklearn.metrics import (
    accuracy_score, average_precision_score, confusion_matrix, f1_score, fbeta_score,
    precision_score, recall_score, roc_auc_score,
)

from machine_learning.models.dropout_risk_model import MODEL_PATH, DropoutRiskModel, file_digest
from machine_learning.preprocessing.dropout_risk_preprocessor import TARGET, TEST_DATA, load_labeled

METRICS_PATH = Path(__file__).resolve().parent / "dropout_risk_metrics.json"


def evaluate(model_path: Path = MODEL_PATH, test_path: Path = TEST_DATA,
             output: Path = METRICS_PATH) -> dict:
    model = DropoutRiskModel.load(model_path)
    if file_digest(test_path) != model.holdout_sha256:
        raise ValueError("test data differs from the holdout recorded during training")
    data = load_labeled(test_path)
    labels = data[TARGET]
    probabilities = model.probabilities(data)
    predicted = probabilities >= model.threshold
    report = {
        "model_version": model.model_version, "classifier": model.selection["winner"]["classifier"],
        "provenance": "Synthetic dropout label simulated from a noisy latent risk score; not real attrition data.",
        "test_count": len(data), "dropout_count": int(labels.sum()),
        "dropout_prevalence": float(labels.mean()), "threshold": model.threshold,
        "accuracy": accuracy_score(labels, predicted),
        "precision": precision_score(labels, predicted, zero_division=0),
        "recall": recall_score(labels, predicted, zero_division=0),
        "f1": f1_score(labels, predicted, zero_division=0),
        "f2": fbeta_score(labels, predicted, beta=2, zero_division=0),
        "roc_auc": roc_auc_score(labels, probabilities),
        "pr_auc": average_precision_score(labels, probabilities),
        "class_order": [0, 1], "matrix_axes": ["actual", "predicted"],
        "confusion_matrix": confusion_matrix(labels, predicted, labels=[0, 1]).tolist(),
        "selection": model.selection, "versions": model.versions, "test_sha256": model.holdout_sha256,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    result = evaluate()
    logging.info("Holdout recall: %.4f | precision: %.4f | PR-AUC: %.4f | ROC-AUC: %.4f",
                 result["recall"], result["precision"], result["pr_auc"], result["roc_auc"])
