"""Contract coverage for the dropout risk and student segmentation routes, on the real saved models."""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from src.backend.services import student_insights_service as insights
from src.main import app

INSIGHTS = "/api/v1/insights"
AUTH = {"Authorization": "Bearer test-risk"}
ATTENDANCE_ONLY = {"student_id": "EF-1001", "group_id": "group-1", "attendance_rate": 0.5, "missed_sessions_count": 4}
STRUGGLING = {
    "student_id": "EF-2", "group_id": "group-1", "attendance_rate": 0.3, "homework_completion_rate": 0.2,
    "average_quiz_score": 30, "midterm_score": 35, "participation_score": 25, "missed_sessions_count": 7,
    "quiz_oldest": 50, "quiz_middle": 35, "quiz_latest": 20,
}
STRONG = {
    "student_id": "EF-3", "group_id": "group-1", "attendance_rate": 0.98, "homework_completion_rate": 0.95,
    "average_quiz_score": 92, "midterm_score": 90, "participation_score": 88, "missed_sessions_count": 0,
    "quiz_oldest": 85, "quiz_middle": 90, "quiz_latest": 95,
}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("EDUWISE_RISK_TOKEN", "test-risk")
    monkeypatch.setenv("EDUWISE_AUTOMATION_OPERATOR_TOKEN", "test-operator")
    monkeypatch.setenv("EDUWISE_AUTOMATION_DB", str(tmp_path / "automation.sqlite3"))
    return TestClient(app)


@pytest.mark.parametrize("route", ["dropout", "segment"])
def test_requires_the_risk_token(client, route):
    assert client.post(f"{INSIGHTS}/{route}", json=ATTENDANCE_ONLY).status_code == 401
    wrong = {"Authorization": "Bearer nope"}
    assert client.post(f"{INSIGHTS}/{route}", json=ATTENDANCE_ONLY, headers=wrong).status_code == 401


def test_dropout_scores_attendance_only(client):
    body = client.post(f"{INSIGHTS}/dropout", json=ATTENDANCE_ONLY, headers=AUTH).json()
    assert body["student_id"] == "EF-1001"
    assert 0 <= body["dropout_probability"] <= 1
    assert body["likely_to_drop_out"] == (body["dropout_probability"] >= body["dropout_threshold"])
    # Attendance alone is not enough to call the risk low; only a flagged score is reported as high.
    assert body["dropout_level"] == ("high" if body["likely_to_drop_out"] else "insufficient")
    assert body["dropout_category"]["en"] in ("Not enough data for a dropout estimate", "High dropout risk")
    assert set(body["dropout_category"]) == {"en", "ar"}
    assert body["inputs"]["used"] == {"attendance_rate": 0.5, "missed_sessions_count": 4}
    named = [f["feature"] for f in body["top_risk_factors"] + body["top_protective_factors"]]
    assert named == ["attendance"]  # the attendance family is reported as one factor
    assert body["top_risk_factors"][0]["impact"] > 0


def test_dropout_ranks_struggling_above_strong(client):
    weak = client.post(f"{INSIGHTS}/dropout", json=STRUGGLING, headers=AUTH).json()
    strong = client.post(f"{INSIGHTS}/dropout", json=STRONG, headers=AUTH).json()
    assert weak["dropout_probability"] > strong["dropout_probability"]
    assert all(f["impact"] > 0 for f in weak["top_risk_factors"])
    assert all(f["impact"] < 0 for f in strong["top_protective_factors"])


def test_segment_names_the_profile(client):
    weak = client.post(f"{INSIGHTS}/segment", json=STRUGGLING, headers=AUTH).json()
    strong = client.post(f"{INSIGHTS}/segment", json=STRONG, headers=AUTH).json()
    assert weak["label"]["en"] == "Needs support"
    assert strong["label"]["en"] == "Engaged achievers"
    assert 0 < weak["share"] < 1 and set(weak["description"]) == {"en", "ar"}
    assert "fee_delayed_days" in weak["inputs"]["not_recorded"]


def test_segment_with_attendance_only_follows_the_recorded_values(client):
    def label(rate, missed):
        body = {"student_id": "x", "group_id": "group-1", "attendance_rate": rate, "missed_sessions_count": missed}
        result = client.post(f"{INSIGHTS}/segment", json=body, headers=AUTH).json()
        assert result["matched_on"] == "recorded measurements only"
        return result["label"]["en"]

    assert label(0.3, 6) == "Needs support"
    assert label(1.0, 0) == "Engaged achievers"


def test_absences_never_lower_dropout_risk(client):
    def impact(rate, missed):
        body = {"student_id": "x", "attendance_rate": rate, "missed_sessions_count": missed}
        result = client.post(f"{INSIGHTS}/dropout", json=body, headers=AUTH).json()
        return sum(f["impact"] for f in result["top_risk_factors"] + result["top_protective_factors"])

    assert impact(0.0, 8) > impact(0.5, 4) > impact(1.0, 0)


def test_segment_catalog_covers_every_cluster():
    names = {entry["label"]["en"] for entry in insights.segment_catalog().values()}
    assert names == {"Engaged achievers", "Steady middle", "Needs support"}


@pytest.mark.parametrize("route", ["dropout", "segment"])
def test_validation_codes(client, route):
    unknown = client.post(f"{INSIGHTS}/{route}", json={**ATTENDANCE_ONLY, "attendence_rate": 1}, headers=AUTH)
    assert unknown.status_code == 422 and unknown.json()["detail"]["code"] == "INVALID_REQUEST"
    empty = client.post(f"{INSIGHTS}/{route}", json={"student_id": "x", "group_id": "g"}, headers=AUTH)
    assert empty.status_code == 422 and empty.json()["detail"]["code"] == "INSUFFICIENT_DATA"
    bad = client.post(f"{INSIGHTS}/{route}", json={**ATTENDANCE_ONLY, "attendance_rate": 3}, headers=AUTH)
    assert bad.status_code == 422 and bad.json()["detail"] == {
        "code": "INVALID_STUDENT_DATA", "message": bad.json()["detail"]["message"], "fields": ["attendance_rate"]}


def test_segment_requires_group(client):
    body = {k: v for k, v in ATTENDANCE_ONLY.items() if k != "group_id"}
    assert client.post(f"{INSIGHTS}/segment", json=body, headers=AUTH).status_code == 422


@pytest.mark.parametrize(("route", "target"), [("dropout", "predict_dropout"), ("segment", "predict_segment")])
def test_model_failure_is_503(client, route, target):
    with patch.object(insights, target, side_effect=RuntimeError("broken artifact")):
        response = client.post(f"{INSIGHTS}/{route}", json=ATTENDANCE_ONLY, headers=AUTH)
    assert response.status_code == 503 and response.json()["detail"]["code"] == "MODEL_UNAVAILABLE"


def test_dropout_levels_with_more_evidence(client):
    weak = client.post(f"{INSIGHTS}/dropout", json=STRUGGLING, headers=AUTH).json()
    strong = client.post(f"{INSIGHTS}/dropout", json=STRONG, headers=AUTH).json()
    assert weak["dropout_level"] == "high" and strong["dropout_level"] == "low"
