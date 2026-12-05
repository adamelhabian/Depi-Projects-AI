from fastapi.testclient import TestClient

from src.main import app


def test_revenue_artifact_serves_forecast_and_collection_scenario(monkeypatch):
    monkeypatch.setenv("EDUWISE_REVENUE_TOKEN", "test-local-revenue")
    history = [
        {"month": f"{2024 + i // 12}-{1 + i % 12:02d}-01",
         "revenue_egp": 1_000_000 + 5_000 * i, "collection_rate": 0.9}
        for i in range(24)
    ]
    response = TestClient(app).post(
        "/api/v1/revenue/forecast", headers={"Authorization": "Bearer test-local-revenue"},
        json={"history": history, "horizon_months": 3, "collection_rate": 0.95},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert [point["month"] for point in result["chart"]] == ["2026-01", "2026-02", "2026-03"]
    assert result["simulation"]["scenario_horizon_total_egp"] > result["cards"]["horizon_total_egp"] > 0
