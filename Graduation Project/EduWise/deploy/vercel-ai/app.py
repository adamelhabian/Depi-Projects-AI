import logging
import os
from pathlib import Path
from secrets import compare_digest
import shutil
import tempfile
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
import httpx
from pydantic import BaseModel, Field

from src.backend.app.services.rag_exam_service import (
    DIFFICULTIES, QUESTION_TYPES, ExamRequest, RagLimits, UploadRejected, build_result,
)

# Vercel Functions only allow writes under /tmp. Each request uses its own index.
os.environ.setdefault("EDUWISE_STORAGE_ROOT", os.path.join(tempfile.gettempdir(), "eduwise-storage"))
from src.rag.gateway import GatewayEmbedder, GatewayError, GatewayLLM
from src.rag.pipeline import DocumentError, generate_exam
from src.config.settings import settings

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
logger = logging.getLogger(__name__)
limits = RagLimits()


class ExamInput(BaseModel):
    source_url: str = Field(max_length=8192)
    subject: str = Field(min_length=1, max_length=120)
    difficulty: str
    question_types: list[str] = Field(min_length=1, max_length=len(QUESTION_TYPES))
    questions_per_type: int = Field(ge=1, le=limits.max_questions_per_type)


def error(status: int, code: str) -> HTTPException:
    return HTTPException(status, detail={"code": code})


@app.exception_handler(RequestValidationError)
async def invalid_input(_request: Request, _error: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": {"code": "INVALID_EXAM_INPUT"}})


@app.get("/health")
def health():
    return {"status": "ok", "service": "EduWise Cloud AI"}


def download_pdf(client: httpx.Client, source_url: str, target: Path) -> None:
    from re import fullmatch
    url = urlsplit(source_url)
    host = url.hostname or ""
    if (
        url.scheme != "https" or url.netloc != host
        or not fullmatch(r"[a-z0-9]+\.private\.blob\.vercel-storage\.com", host)
    ):
        raise UploadRejected("UPLOAD_MISSING", "Expected a private Vercel Blob source.")
    try:
        with client.stream("GET", source_url, headers={"Accept-Encoding": "identity"}) as response:
            if response.status_code != 200:
                raise UploadRejected("UPLOAD_MISSING", "The PDF could not be read.")
            with target.open("wb") as output:
                size = 0
                for chunk in response.iter_bytes(chunk_size=64 * 1024):
                    size += len(chunk)
                    if size > limits.max_pdf_bytes:
                        raise UploadRejected("PDF_TOO_LARGE", "The PDF exceeds the upload limit.")
                    output.write(chunk)
        with target.open("rb") as stored:
            if stored.read(5) != b"%PDF-":
                raise UploadRejected("PDF_INVALID", "Expected a PDF.")
    except httpx.HTTPError as exc:
        raise UploadRejected("UPLOAD_MISSING", "The PDF could not be read.") from exc


@app.post("/api/v1/rag/exams/run")
def run_exam(body: ExamInput, request: Request):
    expected = os.getenv("EDUWISE_CLOUD_RAG_TOKEN", "")
    supplied = request.headers.get("authorization", "").encode()
    if not expected or not compare_digest(supplied, f"Bearer {expected}".encode()):
        raise error(401, "AUTH_REQUIRED")
    oidc = request.headers.get("x-vercel-oidc-token") or os.getenv("VERCEL_OIDC_TOKEN")
    if not oidc:
        raise error(503, "AI_NOT_CONFIGURED")
    if body.difficulty not in DIFFICULTIES or any(q not in QUESTION_TYPES for q in body.question_types):
        raise error(422, "INVALID_EXAM_INPUT")

    job = ExamRequest(body.subject, body.difficulty, list(dict.fromkeys(body.question_types)), body.questions_per_type)
    scratch = Path(tempfile.mkdtemp(prefix="eduwise-cloud-rag-"))
    try:
        with httpx.Client(timeout=22, follow_redirects=False) as downloader, httpx.Client(
            base_url="https://ai-gateway.vercel.sh/v1/",
            headers={"Authorization": f"Bearer {oidc}"},
            timeout=22,
        ) as gateway:
            pdf = scratch / "source.pdf"
            download_pdf(downloader, body.source_url, pdf)
            from dataclasses import replace
            cfg = replace(settings, vector_indexes_dir=scratch, embedding_model="google/gemini-embedding-2")
            generated = generate_exam(
                pdf, difficulty=job.difficulty, question_types=job.question_types,
                questions_per_type=job.questions_per_type, cfg=cfg, rate_limit_sleep=0,
                bilingual=True, max_chunks=limits.max_chunks,
                embedder=GatewayEmbedder(gateway, cfg.embedding_model),
                llm_client=GatewayLLM(gateway),
            )
            result = build_result(job, generated)
            if not any(section["questions"] for section in result["sections"]):
                raise error(422, "NO_QUESTIONS")
            return result
    except (UploadRejected, DocumentError) as exc:
        code = exc.code
        raise error(413 if code == "PDF_TOO_LARGE" else 422, code) from exc
    except GatewayError as exc:
        raise error(503, "PROVIDER_ERROR") from exc
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
