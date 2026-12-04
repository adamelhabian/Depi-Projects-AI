"""Registration and authentication smoke tests for the RAG HTTP surface."""
from fastapi.testclient import TestClient
from src.main import app


def test_rag_endpoints_are_registered():
    schema = app.openapi()
    expected = {
        ("get", "/api/v1/rag/health"),
        ("post", "/api/v1/rag/documents/upload"),
        ("get", "/api/v1/rag/documents"),
        ("post", "/api/v1/rag/documents/{document_id}/ingest"),
        ("delete", "/api/v1/rag/documents/{document_id}"),
        ("post", "/api/v1/rag/exams/generate"),
    }
    actual = {(method.lower(), path) for path, methods in schema["paths"].items() for method in methods}
    assert expected <= actual
    assert "RAG" in {tag for path in schema["paths"].values() for operation in path.values() for tag in operation.get("tags", [])}


def test_rag_routes_require_authenticated_staff():
    client = TestClient(app)
    response = client.get("/api/v1/rag/health")
    assert response.status_code == 401


def test_ai_automation_endpoints_remain_registered():
    paths = app.openapi()["paths"]
    assert "/api/v1/alerts/trigger-risk-eval" in paths
    assert "/api/v1/homework/context" in paths
    assert "/api/v1/homework/submissions" in paths
    assert "/api/v1/alerts/claim" in paths
