"""Route registration smoke tests for the single canonical FastAPI application."""

import re

from fastapi.testclient import TestClient

from src.main import app


def test_all_openapi_routes_are_mounted_and_reachable():
    client = TestClient(app)
    schema = app.openapi()
    checked = 0

    for path, methods in schema["paths"].items():
        url = re.sub(r"\{[^}]+\}", "test-id", path)
        for method in methods:
            kwargs = {"json": {}} if method.lower() in {"post", "put", "patch"} else {}
            response = client.request(method.upper(), url, **kwargs)
            assert response.status_code not in {404, 405}, (method, path, response.text)
            assert response.status_code < 500, (method, path, response.text)
            checked += 1

    assert checked >= 50
