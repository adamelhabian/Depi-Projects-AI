"""Background RAG exam jobs for the website's AI studio.

A request uploads a PDF and returns a job id at once; generation runs on one
worker thread (embedding and LLM rate limits make parallel runs pointless) and
the caller polls the job until it succeeds or fails. Jobs live in memory, so a
restart forgets them and the caller sees 404 for an unknown job.
"""

import logging
import os
import shutil
import tempfile
import threading
import time
from collections.abc import Callable
from concurrent.futures import Executor, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO
from uuid import uuid4

logger = logging.getLogger(__name__)

PDF_HEADER = b"%PDF-"

QUESTION_TYPES: dict[str, str] = {
    "MCQ": "mcq",
    "True/False": "true_false",
    "Short Answer": "short_answer",
    "Fill in the Blanks": "fill_blank",
    "Descriptive": "descriptive",
}
DIFFICULTIES = ("Normal", "Difficult", "Nightmare")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return default


@dataclass(frozen=True)
class RagLimits:
    max_pdf_bytes: int = field(default_factory=lambda: _env_int("RAG_MAX_PDF_BYTES", 15 * 1024 * 1024))
    max_chunks: int = field(default_factory=lambda: _env_int("RAG_MAX_CHUNKS", 600))
    max_pending: int = field(default_factory=lambda: _env_int("RAG_MAX_PENDING_JOBS", 3))
    job_ttl_seconds: int = field(default_factory=lambda: _env_int("RAG_JOB_TTL_SECONDS", 3600))
    max_questions_per_type: int = 10


@dataclass(frozen=True)
class ExamRequest:
    subject: str
    difficulty: str
    question_types: list[str]
    questions_per_type: int


class UploadRejected(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class QueueFull(RuntimeError):
    pass


def save_upload(source: BinaryIO, limits: RagLimits) -> Path:
    """Copy an uploaded PDF to a private temp folder, enforcing size and header."""
    folder = Path(tempfile.mkdtemp(prefix="eduwise-rag-"))
    target = folder / "source.pdf"
    written = 0
    try:
        with target.open("wb") as out:
            while block := source.read(1024 * 1024):
                written += len(block)
                if written > limits.max_pdf_bytes:
                    raise UploadRejected("PDF_TOO_LARGE", f"The PDF is larger than {limits.max_pdf_bytes} bytes.")
                out.write(block)
        if written == 0:
            raise UploadRejected("PDF_EMPTY", "The uploaded file is empty.")
        with target.open("rb") as check:
            if check.read(len(PDF_HEADER)) != PDF_HEADER:
                raise UploadRejected("PDF_INVALID", "The uploaded file is not a PDF.")
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return target


def _pair(value: Any) -> list[str]:
    return [value["en"].strip(), value["ar"].strip()]


def to_web_question(question: dict, q_type: str, number: int) -> dict:
    """Convert one validated bilingual question to the website's [en, ar] shape."""
    type_id = QUESTION_TYPES[q_type]
    item: dict[str, Any] = {
        "id": f"{type_id}-{number}",
        "type": type_id,
        "marks": question["marks"],
        "text": _pair(question["question"]),
        "answer": _pair(question["answer"]),
    }
    if q_type == "MCQ":
        item["choices"] = [
            {"id": key, "label": _pair(question["options"][key])} for key in ("A", "B", "C", "D")
        ]
        item["correct_choice_id"] = question["correct_option"]
    elif q_type == "True/False":
        item["correct"] = item["answer"][0].lower().startswith("true")
    return item


def build_result(request: ExamRequest, exam: dict) -> dict:
    sections = []
    shortfalls = {}
    for q_type in request.question_types:
        questions = exam["rag_results"].get(q_type, [])
        sections.append({
            "type": QUESTION_TYPES[q_type],
            "label": q_type,
            "questions": [to_web_question(q, q_type, i + 1) for i, q in enumerate(questions)],
        })
        missing = request.questions_per_type - len(questions)
        if missing > 0:
            shortfalls[QUESTION_TYPES[q_type]] = missing
    return {
        "subject": request.subject,
        "difficulty": exam["difficulty"],
        "questions_per_type": exam["questions_per_type"],
        "chunks_count": exam["chunks_count"],
        "sections": sections,
        "shortfalls": shortfalls,
        "metrics": exam["metrics"],
    }


def default_runner(pdf_path: Path, request: ExamRequest, limits: RagLimits) -> dict:
    # Imported here so the API starts even before the RAG keys are set.
    from src.rag.pipeline import generate_exam

    exam = generate_exam(
        pdf_path,
        difficulty=request.difficulty,
        question_types=request.question_types,
        questions_per_type=request.questions_per_type,
        bilingual=True,
        max_chunks=limits.max_chunks,
    )
    return build_result(request, exam)


def classify_error(error: Exception) -> str:
    from src.rag.pipeline import DocumentError

    if isinstance(error, DocumentError):
        return error.code
    module = type(error).__module__
    if module.startswith(("google.genai", "groq", "httpx")):
        return "PROVIDER_ERROR"
    return "INTERNAL_ERROR"


Runner = Callable[[Path, ExamRequest, RagLimits], dict]


class RagJobManager:
    def __init__(
        self,
        limits: RagLimits | None = None,
        runner: Runner = default_runner,
        executor: Executor | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.limits = limits or RagLimits()
        self._runner = runner
        self._executor = executor or ThreadPoolExecutor(max_workers=1, thread_name_prefix="rag-exam")
        self._clock = clock
        self._jobs: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def _purge(self) -> None:
        cutoff = self._clock() - self.limits.job_ttl_seconds
        for job_id in [
            job_id for job_id, job in self._jobs.items()
            if job["finished_at"] is not None and job["finished_at"] < cutoff
        ]:
            del self._jobs[job_id]

    def submit(self, pdf_path: Path, request: ExamRequest) -> dict:
        with self._lock:
            self._purge()
            pending = sum(job["status"] in ("queued", "running") for job in self._jobs.values())
            if pending >= self.limits.max_pending:
                shutil.rmtree(pdf_path.parent, ignore_errors=True)
                raise QueueFull("Too many exams are being generated; try again shortly.")
            job_id = uuid4().hex
            self._jobs[job_id] = {
                "job_id": job_id,
                "status": "queued",
                "created_at": self._clock(),
                "started_at": None,
                "finished_at": None,
                "result": None,
                "error": None,
            }
            snapshot = self._snapshot(job_id)
        self._executor.submit(self._run, job_id, pdf_path, request)
        return snapshot

    def _update(self, job_id: str, **changes: Any) -> None:
        with self._lock:
            if job_id in self._jobs:
                self._jobs[job_id].update(changes)

    def _run(self, job_id: str, pdf_path: Path, request: ExamRequest) -> None:
        self._update(job_id, status="running", started_at=self._clock())
        try:
            result = self._runner(pdf_path, request, self.limits)
            if not any(section["questions"] for section in result["sections"]):
                self._update(job_id, status="failed", finished_at=self._clock(),
                             error={"code": "NO_QUESTIONS", "message": "No valid questions were generated."})
            else:
                self._update(job_id, status="succeeded", finished_at=self._clock(), result=result)
        except Exception as error:
            code = classify_error(error)
            logger.exception("RAG exam job %s failed with %s.", job_id, code)
            # Document problems are safe to show; provider and internal errors are not.
            message = str(error) if code.startswith("PDF_") else "Exam generation failed."
            self._update(job_id, status="failed", finished_at=self._clock(),
                         error={"code": code, "message": message})
        finally:
            shutil.rmtree(pdf_path.parent, ignore_errors=True)

    def _snapshot(self, job_id: str) -> dict:
        job = dict(self._jobs[job_id])
        if job["result"] is None:
            job.pop("result")
        if job["error"] is None:
            job.pop("error")
        return job

    def get(self, job_id: str) -> dict | None:
        with self._lock:
            self._purge()
            return self._snapshot(job_id) if job_id in self._jobs else None
