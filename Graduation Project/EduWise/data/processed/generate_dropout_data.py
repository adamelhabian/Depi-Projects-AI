"""Generate a SYNTHETIC dropout label (and a few extra features) for EduWise.

The real dataset has no dropout column, so `dropped_out` is simulated from a
noisy latent risk score. A hidden random term guarantees the label is NOT a
deterministic function of the features (otherwise a model would just
re-learn this script and report an unrealistic accuracy).

Usage (from EduWise/src):
    python -m machine_learning.data_generation.generate_dropout_data
or:
    python generate_dropout_data.py <input.csv> <output.csv>
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd

SEED = 42
TARGET_RATE = 0.10  # ~10% of students drop out


def generate(src: Path, dst: Path, seed: int = SEED) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    df = pd.read_csv(src)
    n = len(df)

    # Fill missing values only for the simulation (original NaNs are kept in the output)
    att = df["attendance_rate"].fillna(df["attendance_rate"].mean())
    hw = df["homework_completion_rate"].fillna(df["homework_completion_rate"].mean())
    acad = df[["average_quiz_score", "midterm_score", "participation_score"]].mean(axis=1)
    acad = acad.fillna(acad.mean())
    fee = df["fee_delayed_days"]

    # ---- extra synthetic features ----
    enrollment_months = np.clip(np.round(rng.gamma(3.0, 3.0, n)), 1, 24).astype(int)
    login_base = rng.exponential(4.0, n) + (1 - att) * 14
    days_since_last_login = np.clip(np.round(login_base), 0, 60).astype(int)
    support_tickets_count = np.clip(
        rng.poisson(0.6 + (1 - att) * 1.2 + (fee > 5) * 0.5), 0, 6
    ).astype(int)

    # ---- latent dropout risk (with hidden noise) ----
    hidden = rng.normal(0, 1.0, n)  # unobserved factors (family, job, health, ...)
    z = (
        2.0 * (0.80 - att)
        + 1.5 * (0.75 - hw)
        + 0.03 * (65 - acad)
        + 0.04 * fee
        + 0.045 * days_since_last_login
        + 0.15 * (enrollment_months <= 3)
        + 0.12 * support_tickets_count
        + hidden
    )

    # calibrate intercept so the dropout rate is ~TARGET_RATE
    lo, hi = -15.0, 5.0
    for _ in range(60):
        mid = (lo + hi) / 2
        rate = (1 / (1 + np.exp(-(z + mid)))).mean()
        lo, hi = (mid, hi) if rate < TARGET_RATE else (lo, mid)
    prob = 1 / (1 + np.exp(-(z + mid)))
    dropped_out = rng.binomial(1, prob)

    out = df.drop(columns=["is_at_risk"], errors="ignore").copy()  # avoid leakage from the other target
    out["enrollment_months"] = enrollment_months
    out["days_since_last_login"] = days_since_last_login
    out["support_tickets_count"] = support_tickets_count
    out["dropped_out"] = dropped_out

    dst.parent.mkdir(parents=True, exist_ok=True)
    out.to_csv(dst, index=False, encoding="utf-8", lineterminator="\n")
    return out


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/student_academic_risk.csv")
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("data/processed/student_dropout_risk.csv")
    result = generate(src, dst)
    print(f"rows={len(result)} dropout_rate={result['dropped_out'].mean():.3f} -> {dst}")
