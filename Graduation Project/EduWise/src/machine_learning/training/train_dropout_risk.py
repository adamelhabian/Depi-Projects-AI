"""Select a classifier and threshold on training folds, then fit the winning pipeline."""

import hashlib
import json
import logging

import numpy as np
from joblib import hash as model_hash
from sklearn.base import BaseEstimator
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, precision_recall_curve
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.pipeline import Pipeline
from xgboost import XGBClassifier

from machine_learning.models.dropout_risk_model import (
    MODEL_PATH, DropoutRiskModel, file_digest, runtime_versions,
)
from machine_learning.preprocessing.dropout_risk_preprocessor import (
    FEATURES, TARGET, TEST_DATA, TRAIN_DATA, build_preprocessor, prepare_splits,
)

SEED = 42
BETA = 2.0  # recall counts BETA times as much as precision: a missed dropout costs more than a false alarm
LOGGER = logging.getLogger(__name__)


def candidates(positive_weight: float) -> list[BaseEstimator]:
    """Small CPU-friendly grid; every family compensates for the rare positive class."""
    return [
        *(LogisticRegression(C=c, max_iter=1000, class_weight="balanced", random_state=SEED)
          for c in (0.1, 1.0)),
        *(RandomForestClassifier(n_estimators=150, min_samples_leaf=leaf, max_features=0.8,
                                 class_weight="balanced_subsample", n_jobs=2, random_state=SEED)
          for leaf in (5, 15)),
        *(XGBClassifier(n_estimators=100, max_depth=depth, learning_rate=0.07, tree_method="hist",
                        scale_pos_weight=positive_weight, eval_metric="logloss", n_jobs=2,
                        random_state=SEED) for depth in (2, 3)),
    ]


def best_threshold(labels: np.ndarray, probabilities: np.ndarray) -> tuple[float, float, float, float]:
    """Maximize positive-class F-beta, then recall, over observed OOF probabilities."""
    precision, recall, thresholds = precision_recall_curve(labels, probabilities)
    precision, recall = precision[:-1], recall[:-1]
    denominator = BETA**2 * precision + recall
    fbeta = np.divide((1 + BETA**2) * precision * recall, denominator,
                      out=np.zeros_like(recall), where=denominator > 0)
    index = np.lexsort((recall, fbeta.round(14)))[-1]
    return float(fbeta[index]), float(precision[index]), float(recall[index]), float(thresholds[index])


def train() -> DropoutRiskModel:
    train_data, _ = prepare_splits(seed=SEED)
    features = train_data.loc[:, list(FEATURES)]
    labels = train_data[TARGET].to_numpy()
    positive_weight = float((labels == 0).sum() / max((labels == 1).sum(), 1))
    folds = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
    best_rank = (-1.0, -1.0)
    results = []
    for classifier in candidates(positive_weight):
        pipeline = Pipeline([("preprocess", build_preprocessor()), ("classifier", classifier)])
        scores = cross_val_predict(pipeline, features, labels, cv=folds, method="predict_proba")[:, 1]
        pr_auc = float(average_precision_score(labels, scores))
        fbeta, precision, recall, threshold = best_threshold(labels, scores)
        config = {k: v for k, v in classifier.get_params().items()
                  if k in {"C", "n_estimators", "max_depth", "min_samples_leaf", "learning_rate"}}
        result = {"classifier": type(classifier).__name__, "parameters": config,
                  "oof_pr_auc": pr_auc, f"oof_f{BETA:g}": fbeta, "oof_precision": precision,
                  "oof_recall": recall, "threshold": threshold}
        results.append(result)
        LOGGER.info("%s %s: OOF PR-AUC %.4f, F%g %.4f, recall %.4f", result["classifier"],
                    config, pr_auc, BETA, fbeta, recall)
        rank = (round(pr_auc, 14), recall)  # rank families by threshold-free PR-AUC
        if rank > best_rank:
            best_rank, winner, best_pipeline = rank, result, pipeline

    best_pipeline.fit(features, labels)
    versions = runtime_versions()
    metadata = {"winner": winner, "candidates": results, "folds": 5, "seed": SEED, "beta": BETA,
                "train_sha256": file_digest(TRAIN_DATA)}
    fingerprint = json.dumps([metadata, versions, model_hash(best_pipeline)], sort_keys=True)
    model_version = "dropout-risk-v1-" + hashlib.sha256(fingerprint.encode()).hexdigest()[:12]
    model = DropoutRiskModel(best_pipeline, winner["threshold"], model_version, FEATURES,
                             versions, file_digest(TEST_DATA), metadata)
    model.save()
    LOGGER.info("Saved %s to %s", model_version, MODEL_PATH)
    return model


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    train()
