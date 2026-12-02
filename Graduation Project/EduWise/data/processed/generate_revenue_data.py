"""Generate a SYNTHETIC monthly revenue series (36 months) for EduWise.

Revenue = active_students * monthly_fee * collection_rate + new_enrollments * registration_fee
with yearly seasonality (peaks Sep/Oct and Feb, summer dip), student churn,
an annual fee increase every September, and random noise.

Usage:
    python generate_revenue_data.py [output.csv]
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd

SEED = 42
START = "2023-12-01"
MONTHS = 36
TARGET_FINAL_ACTIVE = 3000  # matches the size of the student dataset
REGISTRATION_FEE = 200.0

# relative new-enrollment intensity by calendar month
SEASONALITY = {1: 1.0, 2: 1.35, 3: 0.9, 4: 0.8, 5: 0.7, 6: 0.55,
               7: 0.45, 8: 0.8, 9: 1.7, 10: 1.4, 11: 0.9, 12: 0.8}


def simulate(scale: float, rng_seed: int):
    rng = np.random.default_rng(rng_seed)
    dates = pd.date_range(START, periods=MONTHS, freq="MS")
    active, rows = 1800.0, []
    fee = 900.0
    for i, d in enumerate(dates):
        if d.month == 9 and i > 0:
            fee *= 1.10  # annual fee increase
        trend = 1 + 0.012 * i
        new = max(0, rng.normal(SEASONALITY[d.month] * scale * trend, scale * 0.08))
        retention = np.clip(rng.normal(0.945, 0.01), 0.90, 0.98)
        if d.month in (6, 7, 8):
            retention -= 0.02  # summer churn
        active = active * retention + new
        collection = np.clip(rng.normal(0.945, 0.012), 0.90, 0.985)
        revenue = (active * fee * collection + new * REGISTRATION_FEE) * rng.normal(1.0, 0.015)
        rows.append({
            "month": d.strftime("%Y-%m-%d"),
            "new_enrollments": int(round(new)),
            "active_students": int(round(active)),
            "active_groups": int(np.ceil(active / 25)),
            "monthly_fee_egp": round(fee, 2),
            "collection_rate": round(float(collection), 4),
            "revenue_egp": round(float(revenue), 2),
        })
    return pd.DataFrame(rows)


def generate(dst: Path, seed: int = SEED) -> pd.DataFrame:
    lo, hi = 20.0, 900.0  # find enrollment scale so the final active count ~ TARGET_FINAL_ACTIVE
    for _ in range(40):
        mid = (lo + hi) / 2
        final = simulate(mid, seed)["active_students"].iloc[-1]
        lo, hi = (mid, hi) if final < TARGET_FINAL_ACTIVE else (lo, mid)
    out = simulate(mid, seed)
    dst.parent.mkdir(parents=True, exist_ok=True)
    out.to_csv(dst, index=False, encoding="utf-8", lineterminator="\n")
    return out


if __name__ == "__main__":
    dst = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/processed/monthly_revenue.csv")
    result = generate(dst)
    print(f"rows={len(result)} {result['month'].iloc[0]} -> {result['month'].iloc[-1]} -> {dst}")
