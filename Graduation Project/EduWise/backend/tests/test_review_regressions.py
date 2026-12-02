"""One regression test per failure in the backend-edu review (backend-edu-review.md).

Test names start with the review item they cover: r1 = CORS, r2 = 500 instead
of 422, r3 = time zones, r5-r11 = logic issues. Each of these failed against
backend-edu b1733d1.
"""
from support import ALLOWED_ORIGIN, expect


# r1: CORSMiddleware was imported but never added; preflight returned 405.

def test_r1_preflight_from_the_frontend_origin_is_allowed(client):
    response = client.options("/students/", headers={
        "Origin": ALLOWED_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
    })
    expect(response, 200)
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "authorization" in response.headers["access-control-allow-headers"].lower()


def test_r1_unknown_origins_get_no_cors_grant(client, teacher):
    preflight = client.options("/students/", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "POST",
    })
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers
    response = client.get("/students/", headers={**teacher.headers, "Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


def test_r1_actual_requests_carry_the_cors_headers(client, teacher):
    response = client.get("/students/", headers={**teacher.headers, "Origin": ALLOWED_ORIGIN})
    expect(response, 200)
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
