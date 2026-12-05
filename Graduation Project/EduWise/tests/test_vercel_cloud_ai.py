"""Offline unit tests for Vercel AI Gateway adapters and Cloud AI FastAPI app.

No real network, Vercel AI Gateway, or Vercel Blob calls are made.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import numpy as np
import pymupdf
import pytest
from fastapi.testclient import TestClient

from src.backend.app.services.rag_exam_service import RagLimits, UploadRejected
from src.rag.gateway import GatewayEmbedder, GatewayError, GatewayLLM

BLOB_URL = "https://store123.private.blob.vercel-storage.com/lesson.pdf"
RUN_ENDPOINT = "/api/v1/rag/exams/run"
SAMPLE_TEXT = (
    "Newton's second law states that the net force on an object equals its mass times its acceleration. "
    "Friction is a force that opposes motion between two surfaces in contact. "
    "Velocity is the rate of change of displacement, while acceleration is the rate of change of velocity. "
)


def _load_cloud_app():
    """Load deploy/vercel-ai/app.py cleanly without mutating global repo imports."""
    import src.config.settings  # noqa: F401 - initialize settings before app.py's setdefault

    module_name = "eduwise_deploy_vercel_ai_app"
    if module_name in sys.modules:
        return sys.modules[module_name]

    had_storage_root = "EDUWISE_STORAGE_ROOT" in os.environ
    app_path = Path(__file__).resolve().parents[1] / "deploy" / "vercel-ai" / "app.py"
    spec = importlib.util.spec_from_file_location(module_name, app_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(module_name, None)
        raise
    finally:
        if not had_storage_root:
            os.environ.pop("EDUWISE_STORAGE_ROOT", None)
    return module


cloud_app = _load_cloud_app()


def _make_pdf_bytes(tmp_path: Path, text: str = SAMPLE_TEXT, pages: int = 2) -> bytes:
    path = tmp_path / "lesson.pdf"
    doc = pymupdf.open()
    for _ in range(pages):
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(50, 50, 550, 800), text, fontsize=10)
    doc.save(path)
    doc.close()
    return path.read_bytes()


def _bilingual_mcq() -> dict:
    return {
        "question": {
            "en": "What does Newton's second law relate?",
            "ar": "بماذا يربط قانون نيوتن الثاني؟",
        },
        "options": {
            "A": {"en": "Mass and volume", "ar": "الكتلة والحجم"},
            "B": {"en": "Force, mass, and acceleration", "ar": "القوة والكتلة والتسارع"},
            "C": {"en": "Speed and distance", "ar": "السرعة والمسافة"},
            "D": {"en": "Energy and time", "ar": "الطاقة والزمن"},
        },
        "correct_option": "B",
        "answer": {
            "en": "Force, mass, and acceleration",
            "ar": "القوة والكتلة والتسارع",
        },
        "marks": 1,
    }


def _bilingual_tf() -> dict:
    return {
        "question": {
            "en": "Friction opposes motion between two surfaces in contact.",
            "ar": "الاحتكاك يعاكس الحركة بين سطحين متلامسين.",
        },
        "answer": {
            "en": "True - friction acts against relative motion.",
            "ar": "صح - الاحتكاك يعمل عكس اتجاه الحركة.",
        },
        "marks": 1,
    }


def _mock_gateway_client(handler) -> httpx.Client:
    return httpx.Client(
        base_url="https://ai-gateway.vercel.sh/v1/",
        transport=httpx.MockTransport(handler),
    )


# ---------------------------------------------------------------------------
# 1. src/rag/gateway.py
# ---------------------------------------------------------------------------


def test_gateway_embedder_batches_32_prefixes_document_and_sorts_indices():
    seen_batches: list[list[str]] = []
    seen_models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/embeddings"
        payload = json.loads(request.content)
        seen_models.append(payload["model"])
        batch = payload["input"]
        seen_batches.append(batch)

        # Return items in reverse order to verify sorting by index.
        data = []
        for idx in reversed(range(len(batch))):
            raw_num = float(batch[idx].removeprefix("document: item-"))
            data.append({"index": idx, "embedding": [raw_num, float(idx)]})
        return httpx.Response(200, json={"data": data})

    texts = [f"item-{i}" for i in range(65)]
    with _mock_gateway_client(handler) as client:
        vectors = GatewayEmbedder(client, "google/gemini-embedding-2").encode(texts)

    assert [len(batch) for batch in seen_batches] == [32, 32, 1]
    assert seen_models == ["google/gemini-embedding-2"] * 3
    assert all(text.startswith("document: ") for batch in seen_batches for text in batch)
    assert vectors.dtype == np.float32
    assert vectors.shape == (65, 2)
    assert vectors[:, 0].tolist() == [float(i) for i in range(65)]


def test_gateway_embedder_prefixes_query_for_retrieval_query():
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.5, 0.25]}]})

    with _mock_gateway_client(handler) as client:
        vectors = GatewayEmbedder(client, "google/gemini-embedding-2").encode(
            ["Newton's second law"],
            task_type="RETRIEVAL_QUERY",
        )

    assert captured == [{"model": "google/gemini-embedding-2", "input": ["query: Newton's second law"]}]
    assert np.allclose(vectors, np.array([[0.5, 0.25]], dtype=np.float32))


@pytest.mark.parametrize(
    "responder",
    [
        lambda _req: httpx.Response(502, json={"error": "bad gateway"}),
        lambda _req: httpx.Response(200, content=b"not-json"),
        lambda _req: httpx.Response(
            200,
            json={
                "data": [
                    {"index": 0, "embedding": [1.0, 2.0]},
                    {"index": 2, "embedding": [3.0, 4.0]},
                ]
            },
        ),
        lambda _req: httpx.Response(
            200,
            json={
                "data": [
                    {"index": 0, "embedding": [1.0, 2.0]},
                    {"index": 0, "embedding": [3.0, 4.0]},
                ]
            },
        ),
    ],
    ids=["http_error", "non_json", "skipped_index", "duplicate_index"],
)
def test_gateway_embedder_raises_gateway_error_on_bad_responses(responder):
    with _mock_gateway_client(responder) as client:
        embedder = GatewayEmbedder(client, "google/gemini-embedding-2")
        with pytest.raises(GatewayError):
            embedder.encode(["first", "second"])


def test_gateway_llm_posts_gpt_oss_20b_with_json_object_format():
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/chat/completions"
        captured.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"questions": []}'}}]},
        )

    with _mock_gateway_client(handler) as client:
        content = GatewayLLM(client).generate_json_response(
            "system prompt",
            "user prompt",
            temperature=0.2,
            max_tokens=900,
        )

    assert content == '{"questions": []}'
    assert captured == [
        {
            "model": "openai/gpt-oss-20b",
            "messages": [
                {"role": "system", "content": "system prompt"},
                {"role": "user", "content": "user prompt"},
            ],
            "temperature": 0.2,
            "max_tokens": 900,
            "response_format": {"type": "json_object"},
        }
    ]


@pytest.mark.parametrize(
    "responder",
    [
        lambda _req: httpx.Response(200, json={"choices": [{"message": {"content": ""}}]}),
        lambda _req: httpx.Response(200, json={"choices": [{"message": {"content": None}}]}),
        lambda _req: httpx.Response(500, json={"error": "upstream failure"}),
        lambda _req: httpx.Response(200, content=b"plain text error"),
    ],
    ids=["empty_string", "none_content", "http_error", "non_json"],
)
def test_gateway_llm_raises_gateway_error_on_empty_or_http_error(responder):
    with _mock_gateway_client(responder) as client:
        llm = GatewayLLM(client)
        with pytest.raises(GatewayError):
            llm.generate_json_response("sys", "usr")


# ---------------------------------------------------------------------------
# 2. deploy/vercel-ai/app.py
# ---------------------------------------------------------------------------


@pytest.fixture
def cloud_client():
    with TestClient(cloud_app.app) as client:
        yield client


def _valid_body(**overrides) -> dict:
    payload = {
        "source_url": BLOB_URL,
        "subject": "Physics",
        "difficulty": "Normal",
        "question_types": ["MCQ"],
        "questions_per_type": 1,
    }
    payload.update(overrides)
    return payload


def _install_fake_httpx(monkeypatch, *, blob_handler, gateway_handler):
    seen_clients: list[dict] = []

    def client_factory(**kwargs):
        seen_clients.append(kwargs)
        if kwargs.get("base_url") == "https://ai-gateway.vercel.sh/v1/":
            return httpx.Client(**kwargs, transport=httpx.MockTransport(gateway_handler))
        return httpx.Client(**kwargs, transport=httpx.MockTransport(blob_handler))

    monkeypatch.setattr(
        cloud_app,
        "httpx",
        SimpleNamespace(Client=client_factory, HTTPError=httpx.HTTPError),
    )
    return seen_clients


def test_health_returns_ok(cloud_client):
    response = cloud_client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "EduWise Cloud AI"}


def test_run_exam_auth_required_when_token_missing_or_wrong(cloud_client, monkeypatch):
    monkeypatch.setenv("VERCEL_OIDC_TOKEN", "oidc-token")

    monkeypatch.delenv("EDUWISE_CLOUD_RAG_TOKEN", raising=False)
    missing_env = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer any"},
        json=_valid_body(),
    )
    assert missing_env.status_code == 401
    assert missing_env.json() == {"detail": {"code": "AUTH_REQUIRED"}}

    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "expected-secret")
    missing_header = cloud_client.post(RUN_ENDPOINT, json=_valid_body())
    wrong_header = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer wrong-secret"},
        json=_valid_body(),
    )
    assert missing_header.status_code == 401
    assert missing_header.json() == {"detail": {"code": "AUTH_REQUIRED"}}
    assert wrong_header.status_code == 401
    assert wrong_header.json() == {"detail": {"code": "AUTH_REQUIRED"}}


def test_run_exam_returns_503_when_oidc_token_missing(cloud_client, monkeypatch):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "expected-secret")
    monkeypatch.delenv("VERCEL_OIDC_TOKEN", raising=False)

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer expected-secret"},
        json=_valid_body(),
    )
    assert response.status_code == 503
    assert response.json() == {"detail": {"code": "AI_NOT_CONFIGURED"}}


@pytest.mark.parametrize(
    "payload",
    [
        _valid_body(difficulty="Easy"),
        _valid_body(question_types=["Essay"]),
        _valid_body(question_types=[]),
        _valid_body(subject=""),
        _valid_body(questions_per_type=0),
        _valid_body(questions_per_type=99),
        {"subject": "Physics", "difficulty": "Normal", "question_types": ["MCQ"], "questions_per_type": 1},
    ],
    ids=[
        "invalid_difficulty",
        "invalid_question_type",
        "empty_question_types",
        "empty_subject",
        "count_too_low",
        "count_too_high",
        "missing_source_url",
    ],
)
def test_run_exam_returns_422_invalid_exam_input(cloud_client, monkeypatch, payload):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "expected-secret")
    monkeypatch.setenv("VERCEL_OIDC_TOKEN", "oidc-token")

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer expected-secret"},
        json=payload,
    )
    assert response.status_code == 422
    assert response.json() == {"detail": {"code": "INVALID_EXAM_INPUT"}}


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://store123.private.blob.vercel-storage.com/lesson.pdf",
        "https://user:pass@store123.private.blob.vercel-storage.com/lesson.pdf",
        "https://user@store123.private.blob.vercel-storage.com/lesson.pdf",
        "https://store123.private.blob.vercel-storage.com:8443/lesson.pdf",
        "https://example.com/lesson.pdf",
        "https://store123.public.blob.vercel-storage.com/lesson.pdf",
        "https://private.blob.vercel-storage.com/lesson.pdf",
        "https://nested.store123.private.blob.vercel-storage.com/lesson.pdf",
    ],
    ids=[
        "non_https",
        "userinfo_user_pass",
        "userinfo_user",
        "explicit_port",
        "external_host",
        "public_blob_host",
        "missing_subdomain",
        "nested_subdomain",
    ],
)
def test_download_pdf_rejects_untrusted_urls_before_network(tmp_path, bad_url):
    def fail_if_called(_request: httpx.Request) -> httpx.Response:
        raise AssertionError("network should not be called for invalid URL")

    with httpx.Client(transport=httpx.MockTransport(fail_if_called)) as client:
        with pytest.raises(UploadRejected) as raised:
            cloud_app.download_pdf(client, bad_url, tmp_path / "source.pdf")

    assert raised.value.code == "UPLOAD_MISSING"


def test_download_pdf_rejects_non_200_and_http_errors(tmp_path):
    with httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(404))) as client:
        with pytest.raises(UploadRejected) as raised_404:
            cloud_app.download_pdf(client, BLOB_URL, tmp_path / "a.pdf")
    assert raised_404.value.code == "UPLOAD_MISSING"

    def raise_connect(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection failed", request=request)

    with httpx.Client(transport=httpx.MockTransport(raise_connect)) as client:
        with pytest.raises(UploadRejected) as raised_err:
            cloud_app.download_pdf(client, BLOB_URL, tmp_path / "b.pdf")
    assert raised_err.value.code == "UPLOAD_MISSING"


def test_download_pdf_rejects_oversized_stream_with_pdf_too_large(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud_app, "limits", RagLimits(max_pdf_bytes=64))
    oversized = b"%PDF-" + b"a" * 60

    with httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=oversized))) as client:
        with pytest.raises(UploadRejected) as raised:
            cloud_app.download_pdf(client, BLOB_URL, tmp_path / "big.pdf")

    assert raised.value.code == "PDF_TOO_LARGE"


def test_download_pdf_rejects_non_pdf_header_with_pdf_invalid(tmp_path):
    with httpx.Client(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=b"<html>not a pdf</html>"))
    ) as client:
        with pytest.raises(UploadRejected) as raised:
            cloud_app.download_pdf(client, BLOB_URL, tmp_path / "bad.pdf")

    assert raised.value.code == "PDF_INVALID"


@pytest.mark.parametrize(
    ("source_url", "blob_content", "expected_status", "expected_code"),
    [
        ("https://evil.example.com/lesson.pdf", b"%PDF-1.4", 422, "UPLOAD_MISSING"),
        (BLOB_URL, b"%PDF-" + b"x" * 100, 413, "PDF_TOO_LARGE"),
        (BLOB_URL, b"not-a-pdf-header", 422, "PDF_INVALID"),
    ],
    ids=["upload_missing", "pdf_too_large", "pdf_invalid"],
)
def test_run_exam_maps_download_pdf_rejections_to_http_errors(
    cloud_client,
    monkeypatch,
    source_url,
    blob_content,
    expected_status,
    expected_code,
):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "cloud-secret")
    monkeypatch.setenv("VERCEL_OIDC_TOKEN", "oidc-secret")
    monkeypatch.setattr(cloud_app, "limits", RagLimits(max_pdf_bytes=64))
    _install_fake_httpx(
        monkeypatch,
        blob_handler=lambda _r: httpx.Response(200, content=blob_content),
        gateway_handler=lambda _r: pytest.fail("gateway should not be called when download fails"),
    )

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer cloud-secret"},
        json=_valid_body(source_url=source_url),
    )
    assert response.status_code == expected_status
    assert response.json() == {"detail": {"code": expected_code}}


def _embedding_gateway_response(payload: dict) -> httpx.Response:
    data = []
    for idx, text in enumerate(payload["input"]):
        digest = hashlib.sha256(text.encode()).digest()
        data.append({"index": idx, "embedding": [b / 255 + 0.01 for b in digest[:8]]})
    return httpx.Response(200, json={"data": data})


def test_run_exam_end_to_end_returns_bilingual_en_ar_questions(cloud_client, monkeypatch, tmp_path):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "cloud-secret")
    monkeypatch.delenv("VERCEL_OIDC_TOKEN", raising=False)
    pdf_bytes = _make_pdf_bytes(tmp_path)

    def blob_handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == BLOB_URL
        assert request.headers.get("accept-encoding") == "identity"
        return httpx.Response(200, content=pdf_bytes)

    def gateway_handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("authorization") == "Bearer header-oidc"
        payload = json.loads(request.content)
        if request.url.path == "/v1/embeddings":
            return _embedding_gateway_response(payload)
        assert request.url.path == "/v1/chat/completions"
        system_prompt = payload["messages"][0]["content"]
        assert '"en"' in system_prompt and '"ar"' in system_prompt
        items = [_bilingual_mcq()] if "multiple choice" in system_prompt else [_bilingual_tf()]
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"questions": items}, ensure_ascii=False)}}]},
        )

    seen_clients = _install_fake_httpx(
        monkeypatch,
        blob_handler=blob_handler,
        gateway_handler=gateway_handler,
    )

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={
            "Authorization": "Bearer cloud-secret",
            "x-vercel-oidc-token": "header-oidc",
        },
        json=_valid_body(question_types=["MCQ", "True/False", "MCQ"], questions_per_type=1),
    )

    assert response.status_code == 200
    assert seen_clients[0]["follow_redirects"] is False

    body = response.json()
    assert body["subject"] == "Physics"
    assert body["difficulty"] == "Normal"
    assert [section["type"] for section in body["sections"]] == ["mcq", "true_false"]

    mcq_q = body["sections"][0]["questions"][0]
    assert mcq_q["id"] == "mcq-1"
    assert mcq_q["text"] == ["What does Newton's second law relate?", "بماذا يربط قانون نيوتن الثاني؟"]
    assert mcq_q["answer"] == ["Force, mass, and acceleration", "القوة والكتلة والتسارع"]
    assert mcq_q["correct_choice_id"] == "B"
    assert [choice["id"] for choice in mcq_q["choices"]] == ["A", "B", "C", "D"]
    assert mcq_q["choices"][1]["label"] == ["Force, mass, and acceleration", "القوة والكتلة والتسارع"]

    tf_q = body["sections"][1]["questions"][0]
    assert tf_q["id"] == "true_false-1"
    assert tf_q["correct"] is True
    assert tf_q["text"] == [
        "Friction opposes motion between two surfaces in contact.",
        "الاحتكاك يعاكس الحركة بين سطحين متلامسين.",
    ]
    assert tf_q["answer"] == [
        "True - friction acts against relative motion.",
        "صح - الاحتكاك يعمل عكس اتجاه الحركة.",
    ]


def test_run_exam_maps_gateway_error_to_503_provider_error(cloud_client, monkeypatch, tmp_path):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "cloud-secret")
    monkeypatch.setenv("VERCEL_OIDC_TOKEN", "oidc-secret")
    pdf_bytes = _make_pdf_bytes(tmp_path)

    _install_fake_httpx(
        monkeypatch,
        blob_handler=lambda _r: httpx.Response(200, content=pdf_bytes),
        gateway_handler=lambda _r: httpx.Response(503, json={"error": "gateway down"}),
    )

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer cloud-secret"},
        json=_valid_body(),
    )
    assert response.status_code == 503
    assert response.json() == {"detail": {"code": "PROVIDER_ERROR"}}


def test_run_exam_maps_empty_generated_sections_to_422_no_questions(cloud_client, monkeypatch, tmp_path):
    monkeypatch.setenv("EDUWISE_CLOUD_RAG_TOKEN", "cloud-secret")
    monkeypatch.setenv("VERCEL_OIDC_TOKEN", "oidc-secret")
    pdf_bytes = _make_pdf_bytes(tmp_path)

    def gateway_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/embeddings":
            return _embedding_gateway_response(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"questions": []}'}}]})

    _install_fake_httpx(
        monkeypatch,
        blob_handler=lambda _r: httpx.Response(200, content=pdf_bytes),
        gateway_handler=gateway_handler,
    )

    response = cloud_client.post(
        RUN_ENDPOINT,
        headers={"Authorization": "Bearer cloud-secret"},
        json=_valid_body(),
    )
    assert response.status_code == 422
    assert response.json() == {"detail": {"code": "NO_QUESTIONS"}}
