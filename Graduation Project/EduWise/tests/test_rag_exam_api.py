"""Coverage for bilingual RAG exam generation and its background-job API.

No test calls Gemini or Groq: the embedder and LLM are replaced with fakes.
"""

import dataclasses
import hashlib
import json
from pathlib import Path

import numpy as np
import pymupdf
import pytest
from fastapi.testclient import TestClient

from src.backend.api.v1.rag_endpoints import get_rag_jobs
from src.backend.services.rag_exam_service import (
    ExamRequest,
    RagJobManager,
    RagLimits,
    build_result,
    to_web_question,
)
from src.config.settings import settings
from src.main import app
from src.rag.generation.exam_generator import ExamGenerator
from src.rag.pipeline import DocumentError, generate_exam, run_exam_pipeline
from src.rag.validation.exam_validator import validate_questions

EXAMS = "/api/v1/rag/exams"
AUTH = {"Authorization": "Bearer test-rag"}
FORM = {"subject": "Physics", "difficulty": "Normal", "question_types": ["MCQ", "True/False"], "questions_per_type": "2"}

TEXT = (
    "Newton's second law states that the net force on an object equals its mass times its acceleration. "
    "Friction is a force that opposes motion between two surfaces in contact. "
    "Velocity is the rate of change of displacement, while acceleration is the rate of change of velocity. "
)


def pair(en: str, ar: str) -> dict:
    return {"en": en, "ar": ar}


def mcq(n: int) -> dict:
    return {
        "question": pair(f"What does Newton's second law relate, case {n}?", f"بماذا يربط قانون نيوتن الثاني؟ حالة {n}"),
        "options": {k: pair(f"Option {k}", f"الخيار {k}") for k in "ABCD"},
        "correct_option": "B",
        "answer": pair("Option B", "الخيار B"),
        "marks": 9,
    }


def true_false(n: int) -> dict:
    return {
        "question": pair(f"Friction opposes motion, statement {n}.", f"الاحتكاك يعاكس الحركة، عبارة {n}."),
        "answer": pair("True - friction acts against motion.", "صح - الاحتكاك يعاكس الحركة."),
        "marks": 1,
    }


class FakeLLM:
    """Answers with MCQs or True/False items depending on the prompt."""

    def __init__(self) -> None:
        self.calls = 0

    def generate_json_response(self, system_prompt: str, user_prompt: str, max_tokens: int = 2500, **_):
        self.calls += 1
        # The retrieved PDF text, not just the instruction, reaches the LLM.
        assert "acceleration" in user_prompt.split("context:", 1)[1]
        if "multiple choice" in system_prompt:
            items = [mcq(1), mcq(2), mcq(2)]  # one duplicate to be dropped
        else:
            items = [true_false(1), true_false(2)]
        if '"en"' not in system_prompt:  # monolingual prompt, as the CLI pipeline uses
            items = [
                {"question": i["question"]["en"], "answer": i["answer"]["en"], "marks": 1,
                 **({"options": {k: v["en"] for k, v in i["options"].items()}} if "options" in i else {})}
                for i in items
            ]
            for item in items:
                if "options" in item:
                    item["answer"] = "B - Option B"
        return "```json\n" + json.dumps({"questions": items}, ensure_ascii=False) + "\n```"


class FakeEmbedder:
    def __init__(self) -> None:
        self.document_calls = 0

    def encode(self, texts, task_type="RETRIEVAL_DOCUMENT"):
        if task_type == "RETRIEVAL_DOCUMENT":
            self.document_calls += 1
        rows = []
        for text in texts:
            digest = hashlib.sha256(text.encode()).digest()
            rows.append([b / 255 + 0.01 for b in digest[:8]])
        return np.asarray(rows, dtype=np.float32)


def make_pdf(path: Path, text: str = TEXT, pages: int = 2) -> Path:
    doc = pymupdf.open()
    for _ in range(pages):
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(50, 50, 550, 800), text, fontsize=10)
    doc.save(path)
    doc.close()
    return path


@pytest.fixture
def cfg(tmp_path):
    return dataclasses.replace(
        settings,
        groq_api_key="test-groq",
        gemini_api_key="test-gemini",
        vector_indexes_dir=tmp_path / "indexes",
        generated_exams_dir=tmp_path / "exams",
        chunk_size=120,
        chunk_overlap=10,
        top_k_chunks=2,
    )


# Validation and generation


def test_bilingual_validation_requires_both_languages_and_consistent_answers():
    missing_arabic = mcq(1) | {"question": {"en": "Only English?", "ar": " "}}
    bad_letter = mcq(2) | {"correct_option": "E"}
    disagreeing = true_false(1) | {"answer": pair("True - yes.", "خطأ - لا.")}
    one_blank = {"question": pair("Force equals ______ times acceleration.", "القوة تساوي الكتلة في العجلة."),
                 "answer": pair("mass", "الكتلة"), "marks": 1}

    assert validate_questions([mcq(1), missing_arabic, bad_letter], "MCQ", bilingual=True).valid_questions == [mcq(1)]
    assert validate_questions([true_false(1), disagreeing], "True/False", bilingual=True).valid_questions == [true_false(1)]
    assert validate_questions([one_blank], "Fill in the Blanks", bilingual=True).valid_questions == []


def test_generator_dedupes_by_english_text_and_fixes_marks():
    result = ExamGenerator(FakeLLM(), max_retries=0).generate_for_type("Newton context: force and acceleration", "MCQ", "Normal", 3, bilingual=True)

    questions = result["questions"]
    assert len(questions) == 2
    assert all(q["marks"] == 1 for q in questions)


# Pipeline


def test_generate_exam_builds_index_once_then_reuses_it(tmp_path, cfg):
    pdf = make_pdf(tmp_path / "physics.pdf")
    embedder = FakeEmbedder()

    first = generate_exam(pdf, "Normal", ["MCQ", "True/False"], 2, cfg=cfg, rate_limit_sleep=0,
                          bilingual=True, embedder=embedder, llm_client=FakeLLM())
    second = generate_exam(pdf, "Normal", ["MCQ"], 2, cfg=cfg, rate_limit_sleep=0,
                           bilingual=True, embedder=embedder, llm_client=FakeLLM())

    assert embedder.document_calls == 1
    assert first["chunks_count"] == second["chunks_count"] > 1
    assert [len(first["rag_results"][t]) for t in ("MCQ", "True/False")] == [2, 2]
    assert first["metrics"]["retrieval"]["MCQ"]["retrieved_count"] == 2
    assert first["metrics"]["generation_complexity"]["questions_analyzed"] == 4
    assert not list(cfg.vector_indexes_dir.glob("*.tmp"))


@pytest.mark.parametrize(("text", "max_chunks", "code"), [(" ", None, "PDF_NO_TEXT"), (TEXT, 1, "PDF_TOO_LONG")])
def test_generate_exam_reports_unusable_documents(tmp_path, cfg, text, max_chunks, code):
    pdf = make_pdf(tmp_path / "doc.pdf", text=text)

    with pytest.raises(DocumentError) as raised:
        generate_exam(pdf, cfg=cfg, max_chunks=max_chunks, embedder=FakeEmbedder(), llm_client=FakeLLM())

    assert raised.value.code == code


def test_generate_exam_rejects_a_corrupt_pdf(tmp_path, cfg):
    pdf = tmp_path / "broken.pdf"
    pdf.write_bytes(b"%PDF-1.7 not really a pdf")

    with pytest.raises(DocumentError) as raised:
        generate_exam(pdf, cfg=cfg, embedder=FakeEmbedder(), llm_client=FakeLLM())

    assert raised.value.code == "PDF_INVALID"


def test_cli_pipeline_writes_separate_files_per_run(tmp_path, cfg, monkeypatch):
    pdf = make_pdf(tmp_path / "physics.pdf")
    monkeypatch.setattr("src.rag.pipeline.TextEmbedder", lambda model_name: FakeEmbedder())
    monkeypatch.setattr("src.rag.pipeline.GroqLLMClient", FakeLLM)

    runs = [run_exam_pipeline(pdf, question_types=["MCQ"], questions_per_type=2, cfg=cfg, rate_limit_sleep=0)
            for _ in range(2)]

    paths = [set(run["files"].values()) for run in runs]
    assert not paths[0] & paths[1]
    assert all(Path(p).is_file() for run_paths in paths for p in run_paths)


# Conversion to the website's shape


def test_questions_convert_to_website_pairs():
    web_mcq = to_web_question(mcq(1) | {"marks": 1}, "MCQ", 1)
    web_tf = to_web_question(true_false(1), "True/False", 1)

    assert web_mcq["id"] == "mcq-1" and web_mcq["type"] == "mcq"
    assert web_mcq["text"] == ["What does Newton's second law relate, case 1?", "بماذا يربط قانون نيوتن الثاني؟ حالة 1"]
    assert [c["id"] for c in web_mcq["choices"]] == list("ABCD") and web_mcq["correct_choice_id"] == "B"
    assert web_tf["correct"] is True and web_tf["answer"][1].startswith("صح")


def test_result_reports_shortfalls():
    request = ExamRequest("Physics", "Normal", ["MCQ", "Descriptive"], 2)
    exam = {"difficulty": "Normal", "questions_per_type": 2, "chunks_count": 3, "metrics": {},
            "rag_results": {"MCQ": [mcq(1) | {"marks": 1}], "Descriptive": []}}

    result = build_result(request, exam)

    assert result["shortfalls"] == {"mcq": 1, "descriptive": 2}
    assert [s["type"] for s in result["sections"]] == ["mcq", "descriptive"]


# API


class InlineExecutor:
    """Runs submitted work immediately so tests see the finished job."""

    def submit(self, fn, *args):
        fn(*args)


@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("EDUWISE_RAG_TOKEN", "test-rag")
    monkeypatch.setenv("GROQ_API_KEY", "test-groq")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini")
    seen = {}

    def runner(pdf_path, request, limits):
        seen["pdf"] = pdf_path
        seen["request"] = request
        assert pdf_path.read_bytes().startswith(b"%PDF-")
        return build_result(request, {"difficulty": request.difficulty, "questions_per_type": 2, "chunks_count": 4,
                                      "metrics": {}, "rag_results": {"MCQ": [mcq(1) | {"marks": 1}]}})

    manager = RagJobManager(limits=RagLimits(max_pdf_bytes=200_000, max_pending=3), runner=runner,
                            executor=InlineExecutor())
    app.dependency_overrides[get_rag_jobs] = lambda: manager
    with TestClient(app) as client:
        yield client, manager, seen
    app.dependency_overrides.clear()


def upload(client, pdf: bytes, headers=AUTH, **form):
    return client.post(EXAMS, headers=headers, data=FORM | form, files={"file": ("lesson.pdf", pdf, "application/pdf")})


def pdf_bytes(tmp_path) -> bytes:
    return make_pdf(tmp_path / "lesson.pdf").read_bytes()


def test_api_runs_a_job_and_cleans_up_the_upload(api, tmp_path):
    client, _, seen = api

    created = upload(client, pdf_bytes(tmp_path), question_types=["MCQ", "True/False", "MCQ"])
    job = client.get(f"{EXAMS}/{created.json()['job_id']}", headers=AUTH).json()

    assert created.status_code == 202 and created.json()["status"] == "queued"
    assert seen["request"].question_types == ["MCQ", "True/False"]
    assert job["status"] == "succeeded"
    assert job["result"]["sections"][0]["questions"][0]["correct_choice_id"] == "B"
    assert job["result"]["shortfalls"] == {"mcq": 1, "true_false": 2}
    assert not seen["pdf"].parent.exists()


def test_api_requires_its_own_token(api, tmp_path):
    client, _, _ = api

    assert upload(client, pdf_bytes(tmp_path), headers={}).status_code == 401
    assert upload(client, pdf_bytes(tmp_path), headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get(f"{EXAMS}/abc", headers={}).status_code == 401


def test_api_reports_missing_model_keys(api, tmp_path, monkeypatch):
    client, _, _ = api
    monkeypatch.delenv("GROQ_API_KEY")

    response = upload(client, pdf_bytes(tmp_path))

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "RAG_NOT_CONFIGURED"


@pytest.mark.parametrize(("content", "status", "code"), [
    (b"hello, not a pdf", 422, "PDF_INVALID"),
    (b"", 422, "PDF_EMPTY"),
    (b"%PDF-" + b"0" * 300_000, 413, "PDF_TOO_LARGE"),
])
def test_api_rejects_bad_uploads(api, content, status, code):
    client, _, _ = api

    response = upload(client, content)

    assert response.status_code == status and response.json()["detail"]["code"] == code


@pytest.mark.parametrize(("field", "value", "code"), [
    ("difficulty", "Easy", "INVALID_DIFFICULTY"),
    ("question_types", ["Essay"], "INVALID_QUESTION_TYPES"),
    ("questions_per_type", "11", "INVALID_COUNT"),
    ("subject", "  ", "INVALID_SUBJECT"),
])
def test_api_validates_the_request(api, tmp_path, field, value, code):
    client, _, _ = api

    response = upload(client, pdf_bytes(tmp_path), **{field: value})

    assert response.status_code == 422 and response.json()["detail"]["code"] == code


def test_api_limits_pending_jobs(monkeypatch, tmp_path):
    monkeypatch.setenv("EDUWISE_RAG_TOKEN", "test-rag")
    monkeypatch.setenv("GROQ_API_KEY", "k")
    monkeypatch.setenv("GEMINI_API_KEY", "k")

    class HoldingExecutor:
        def submit(self, fn, *args):
            pass  # never runs, so jobs stay queued

    manager = RagJobManager(limits=RagLimits(max_pending=1), executor=HoldingExecutor())
    app.dependency_overrides[get_rag_jobs] = lambda: manager
    try:
        with TestClient(app) as client:
            assert upload(client, pdf_bytes(tmp_path)).status_code == 202
            full = upload(client, pdf_bytes(tmp_path))
    finally:
        app.dependency_overrides.clear()

    assert full.status_code == 429 and full.headers["Retry-After"] == "30"


def test_job_failures_hide_provider_details_but_explain_document_problems(tmp_path):
    def provider_failure(*_):
        raise type("APIError", (Exception,), {"__module__": "google.genai.errors"})("secret quota details")

    def document_failure(*_):
        raise DocumentError("PDF_NO_TEXT", "Insufficient selectable text extracted from PDF.")

    def empty(_, request, __):
        return build_result(request, {"difficulty": "Normal", "questions_per_type": 1, "chunks_count": 1,
                                      "metrics": {}, "rag_results": {}})

    request = ExamRequest("Physics", "Normal", ["MCQ"], 1)
    errors = []
    for runner in (provider_failure, document_failure, empty):
        manager = RagJobManager(runner=runner, executor=InlineExecutor())
        folder = tmp_path / runner.__name__
        folder.mkdir()
        (folder / "source.pdf").write_bytes(b"%PDF-")
        job = manager.submit(folder / "source.pdf", request)
        errors.append(manager.get(job["job_id"])["error"])
        assert not folder.exists()

    assert errors[0] == {"code": "PROVIDER_ERROR", "message": "Exam generation failed."}
    assert errors[1]["code"] == "PDF_NO_TEXT" and "selectable text" in errors[1]["message"]
    assert errors[2]["code"] == "NO_QUESTIONS"


def test_finished_jobs_expire(tmp_path):
    now = [1000.0]
    manager = RagJobManager(limits=RagLimits(job_ttl_seconds=60), executor=InlineExecutor(), clock=lambda: now[0],
                            runner=lambda _p, r, _l: build_result(r, {"difficulty": "Normal", "questions_per_type": 1,
                                                                      "chunks_count": 1, "metrics": {},
                                                                      "rag_results": {"MCQ": [mcq(1)]}}))
    (tmp_path / "source.pdf").write_bytes(b"%PDF-")
    job = manager.submit(tmp_path / "source.pdf", ExamRequest("Physics", "Normal", ["MCQ"], 1))

    now[0] += 59
    assert manager.get(job["job_id"])["status"] == "succeeded"
    now[0] += 2
    assert manager.get(job["job_id"]) is None
