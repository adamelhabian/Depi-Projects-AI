"""Contract coverage for the read-only academic risk API the website calls.

The routes run the real saved model; only failures and side-effect sinks are patched.
"""

import json
import math
from unittest.mock import Mock, patch

import pytest
import requests
from fastapi.testclient import TestClient

from src.backend.api.v1 import automation_endpoints, risk_endpoints
from src.backend.services.academic_risk_service import FACTOR_DESCRIPTIONS, AcademicRiskService
from src.machine_learning.models.academic_risk_model import ModelUnavailableError
from src.machine_learning.preprocessing.academic_risk_preprocessor import EVIDENCE
from src.main import app

RISK = "/api/v1/risk"
AUTH = {"Authorization": "Bearer test-risk"}
# What the website's server sends: the workspace records attendance only.
ATTENDANCE_ONLY = {"student_id": "student-1", "group_id": "group-1", "attendance_rate": 0.5, "missed_sessions_count": 4}
AT_RISK = {
    "student_id": "STU-002", "group_id": "G-01",
    "attendance_rate": 0.40, "homework_completion_rate": 0.35,
    "average_quiz_score": 35, "midterm_score": 40, "participation_score": 30,
    "missed_sessions_count": 4, "quiz_oldest": 45, "quiz_middle": 35, "quiz_latest": 30,
}
RESCUE = {"attendance_rate": 0.9, "homework_completion_rate": 0.85, "quiz_latest": 80, "missed_sessions_count": 0}
CATEGORY_LEVELS = {"Safe / Stable": "low", "Moderate / Watchlist": "moderate", "High / Academic Risk": "high"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("EDUWISE_RISK_TOKEN", "test-risk")
    monkeypatch.setenv("EDUWISE_AUTOMATION_OPERATOR_TOKEN", "test-operator")
    monkeypatch.setenv("EDUWISE_AUTOMATION_DB", str(tmp_path / "automation.sqlite3"))
    return TestClient(app)


def evaluate(client, body, headers=AUTH):
    return client.post(f"{RISK}/evaluate", headers=headers, json=body)


def simulate(client, student, improvements, headers=AUTH):
    return client.post(f"{RISK}/simulate", headers=headers, json={"student": student, "improvements": improvements})


def error_code(response):
    assert response.status_code == 422
    return response.json()["detail"]["code"]


def test_routes_require_their_own_token_before_anything_else(client, monkeypatch):
    calls = [(f"{RISK}/evaluate", ATTENDANCE_ONLY),
             (f"{RISK}/simulate", {"student": ATTENDANCE_ONLY, "improvements": {"attendance_rate": 0.9}})]
    with patch.object(risk_endpoints, "get_risk_service") as load:
        for route, body in calls:
            assert client.post(route, json=body).status_code == 401
            assert client.post(route, json={}).status_code == 401  # validation never runs unauthenticated
            for token in ("wrong", "test-operator"):  # another service's token does not open these routes
                assert client.post(route, headers={"Authorization": f"Bearer {token}"}, json=body).status_code == 401
    load.assert_not_called()
    for route, body in calls:
        assert client.post(route, headers=AUTH, json=body).status_code == 200
    monkeypatch.delenv("EDUWISE_RISK_TOKEN")
    for route, body in calls:
        assert client.post(route, headers=AUTH, json=body).status_code == 503


def test_evaluate_explains_a_fully_recorded_student(client):
    response = evaluate(client, AT_RISK)
    assert response.status_code == 200
    body = response.json()
    assert json.loads(json.dumps(body, allow_nan=False)) == body
    assert set(body) == {
        "student_id", "group_id", "model_version", "risk_probability", "risk_threshold", "is_at_risk", "risk_level",
        "risk_category", "top_risk_factors", "top_protective_factors", "recommended_actions", "inputs",
    }
    service = risk_endpoints.get_risk_service()
    direct = service.predict(AT_RISK)
    assert body["risk_probability"] == round(direct["risk_probability"], 4)
    assert body["risk_threshold"] == round(service.model.threshold, 4)
    assert (body["student_id"], body["group_id"], body["model_version"]) == ("STU-002", "G-01", direct["model_version"])
    assert (body["is_at_risk"], body["risk_level"]) == (True, "high")
    assert CATEGORY_LEVELS[body["risk_category"]["en"]] == body["risk_level"] and body["risk_category"]["ar"]

    raising, lowering = body["top_risk_factors"], body["top_protective_factors"]
    assert 0 < len(raising) <= 3 and len(lowering) <= 3
    assert all(f["impact"] > 0 for f in raising) and all(f["impact"] < 0 for f in lowering)
    assert [abs(f["impact"]) for f in raising] == sorted((abs(f["impact"]) for f in raising), reverse=True)
    for factor in raising + lowering:
        meta = FACTOR_DESCRIPTIONS[factor["feature"]]
        assert factor["label"] == {"en": meta["label_en"], "ar": meta["label_ar"]}
    actions = body["recommended_actions"]
    assert actions["en"] == [FACTOR_DESCRIPTIONS[f["feature"]]["advice_en"] for f in raising[:2]]
    assert actions["ar"] == [FACTOR_DESCRIPTIONS[f["feature"]]["advice_ar"] for f in raising[:2]]
    used = {key: value for key, value in AT_RISK.items() if key in EVIDENCE}
    assert body["inputs"] == {"used": used, "not_recorded": [], "not_recorded_impact": 0}


def test_attendance_only_snapshot_cites_recorded_inputs_only(client):
    body = evaluate(client, ATTENDANCE_ONLY).json()
    recorded = {"attendance_rate", "missed_sessions_count"}
    cited = {f["feature"] for f in body["top_risk_factors"] + body["top_protective_factors"]}
    assert cited and cited <= recorded
    assert body["inputs"]["used"] == {"attendance_rate": 0.5, "missed_sessions_count": 4}
    assert body["inputs"]["not_recorded"] == [key for key in EVIDENCE if key not in recorded]
    # Typical values imputed for the missing quizzes, homework and grades pull this estimate down.
    assert body["inputs"]["not_recorded_impact"] < 0
    advice = {FACTOR_DESCRIPTIONS[key]["advice_en"] for key in cited} | {risk_endpoints.DEFAULT_ACTION["en"]}
    assert set(body["recommended_actions"]["en"]) <= advice
    service = risk_endpoints.get_risk_service()
    assert body["risk_probability"] == round(service.predict(ATTENDANCE_ONLY)["risk_probability"], 4)
    assert body["risk_level"] == CATEGORY_LEVELS[body["risk_category"]["en"]]


def test_contributions_are_additive_treeshap_values():
    # Contributions plus the model's bias give the log-odds, so the bias cancels in a difference.
    service = risk_endpoints.get_risk_service()
    rows = [{key: None for key in EVIDENCE} | row for row in (AT_RISK, ATTENDANCE_ONLY)]
    totals = [sum(risk_endpoints.contributions(service, row).values()) for row in rows]
    logits = [math.log(p / (1 - p)) for p in (service.predict(row)["risk_probability"] for row in rows)]
    assert totals[0] - totals[1] == pytest.approx(logits[0] - logits[1], abs=1e-3)


@pytest.mark.parametrize("bare", [
    {"student_id": "student-2", "group_id": "unassigned"},
    {"student_id": "student-2", "group_id": "unassigned", "attendance_rate": None, "midterm_score": None},
])
def test_a_snapshot_without_measurements_is_insufficient_data(client, bare):
    assert error_code(evaluate(client, bare)) == "INSUFFICIENT_DATA"
    assert error_code(simulate(client, bare, {"attendance_rate": 0.9})) == "INSUFFICIENT_DATA"


@pytest.mark.parametrize(("body", "code"), [
    ({**ATTENDANCE_ONLY, "attendance_rate": 80}, "INVALID_STUDENT_DATA"),  # a percentage instead of a rate
    ({**ATTENDANCE_ONLY, "missed_sessions_count": 9}, "INVALID_STUDENT_DATA"),
    ({**ATTENDANCE_ONLY, "missed_sessions_count": 2.5}, "INVALID_STUDENT_DATA"),
    ({**ATTENDANCE_ONLY, "midterm_score": True}, "INVALID_STUDENT_DATA"),
    ({**ATTENDANCE_ONLY, "student_id": "  "}, "INVALID_STUDENT_DATA"),
    ({**ATTENDANCE_ONLY, "fee_delayed_days": 3}, "INVALID_REQUEST"),  # unknown keys are not dropped silently
    ([ATTENDANCE_ONLY], "INVALID_REQUEST"),
])
def test_invalid_snapshots_are_named_without_echoing_values(client, body, code):
    response = evaluate(client, body)
    assert error_code(response) == code
    assert "80" not in response.text and "2.5" not in response.text
    assert error_code(simulate(client, body, {"attendance_rate": 0.9})) == code


def test_malformed_json_is_an_invalid_request(client):
    for route in ("evaluate", "simulate"):
        response = client.post(f"{RISK}/{route}", headers={**AUTH, "Content-Type": "application/json"}, content=b"{")
        assert error_code(response) == "INVALID_REQUEST"
    for body in ({"improvements": {"quiz_latest": 70}}, {"student": ATTENDANCE_ONLY, "improvements": {}, "extra": 1}):
        assert error_code(client.post(f"{RISK}/simulate", headers=AUTH, json=body)) == "INVALID_REQUEST"


def test_simulating_better_attendance_lowers_the_risk(client):
    response = simulate(client, ATTENDANCE_ONLY, {"attendance_rate": 0.95, "missed_sessions_count": 0})
    assert response.status_code == 200
    body = response.json()
    baseline, simulated = body["baseline"]["risk_probability"], body["simulated"]["risk_probability"]
    assert baseline == evaluate(client, ATTENDANCE_ONLY).json()["risk_probability"]
    assert simulated < baseline
    assert body["probability_change"] == pytest.approx(simulated - baseline, abs=1e-4)
    assert body["risk_reduction"] == pytest.approx(baseline - simulated, abs=1e-4)
    assert body["improvements"] == {"attendance_rate": 0.95, "missed_sessions_count": 0}
    assert body["risk_threshold"] == evaluate(client, ATTENDANCE_ONLY).json()["risk_threshold"]

    worse = simulate(client, ATTENDANCE_ONLY, {"attendance_rate": 0.1, "missed_sessions_count": 8}).json()
    assert worse["probability_change"] > 0 and worse["risk_reduction"] == 0

    rescued = simulate(client, AT_RISK, RESCUE).json()
    assert (rescued["baseline"]["risk_level"], rescued["baseline"]["is_at_risk"]) == ("high", True)
    assert (rescued["simulated"]["is_at_risk"], rescued["rescued_from_risk"]) == (False, True)
    assert rescued["simulated"]["risk_level"] in {"low", "moderate"}


def test_improvements_cover_every_measurement_and_nothing_else():
    assert set(risk_endpoints.Improvements.model_fields) == set(EVIDENCE)


@pytest.mark.parametrize("improvements", [
    {}, [0.9], {"group_id": "G-02"}, {"student_id": "other"}, {"model_config": 1}, {"fee_delayed_days": 0},
    {"attendance_rate": 1.5}, {"attendance_rate": None}, {"attendance_rate": "0.9"},
    {"missed_sessions_count": 2.5}, {"missed_sessions_count": -1}, {"quiz_latest": 101},
])
def test_improvements_must_be_known_measurements_in_range(client, improvements):
    assert error_code(simulate(client, ATTENDANCE_ONLY, improvements)) == "INVALID_IMPROVEMENTS"


def test_model_failures_are_reported_as_unavailable(client, monkeypatch):
    monkeypatch.setattr(risk_endpoints, "get_risk_service", Mock(side_effect=ModelUnavailableError("C:/secret/model")))
    response = evaluate(client, ATTENDANCE_ONLY)
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "MODEL_UNAVAILABLE"
    assert "secret" not in response.text
    # A bad request is still named while the model is down.
    assert error_code(evaluate(client, {"student_id": "s", "group_id": "g"})) == "INSUFFICIENT_DATA"

    broken = Mock(spec=AcademicRiskService)
    broken.predict.side_effect = broken.simulate_what_if.side_effect = RuntimeError("booster failure")
    monkeypatch.setattr(risk_endpoints, "get_risk_service", lambda: broken)
    for response in (evaluate(client, ATTENDANCE_ONLY), simulate(client, ATTENDANCE_ONLY, {"attendance_rate": 0.9})):
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MODEL_UNAVAILABLE"
        assert "booster" not in response.text


def test_risk_routes_have_no_side_effects(client, tmp_path):
    with (
        patch.object(requests.Session, "send") as http,
        patch("sqlite3.connect") as database,
        patch.object(automation_endpoints, "reserve_alert") as reserve,
        patch.object(automation_endpoints, "dispatch_student_alert") as dispatch,
    ):
        # An at-risk result would alert a guardian through trigger-risk-eval; here it is only returned.
        assert evaluate(client, AT_RISK).json()["is_at_risk"] is True
        assert simulate(client, AT_RISK, RESCUE).json()["rescued_from_risk"] is True
    for sink in (http, database, reserve, dispatch):
        sink.assert_not_called()
    assert not (tmp_path / "automation.sqlite3").exists()
