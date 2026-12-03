"""RAG exam generation routes, called by the website's server with a bearer token."""

import os
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.security import HTTPAuthorizationCredentials

from src.backend.api.v1.automation_endpoints import _require_token, bearer
from src.backend.services.rag_exam_service import (
    DIFFICULTIES,
    QUESTION_TYPES,
    ExamRequest,
    QueueFull,
    RagJobManager,
    UploadRejected,
    save_upload,
)

router = APIRouter(prefix="/api/v1/rag", tags=["rag"])


def require_rag_client(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> None:
    _require_token("EDUWISE_RAG_TOKEN", credentials)


@lru_cache
def get_rag_jobs() -> RagJobManager:
    return RagJobManager()


def _exam_request(subject: str, difficulty: str, question_types: list[str], questions_per_type: int,
                  max_per_type: int) -> ExamRequest:
    subject = subject.strip()
    if not subject or len(subject) > 120:
        raise HTTPException(422, {"code": "INVALID_SUBJECT", "message": "Subject must be 1-120 characters."})
    if difficulty not in DIFFICULTIES:
        raise HTTPException(422, {"code": "INVALID_DIFFICULTY", "message": f"Difficulty must be one of {list(DIFFICULTIES)}."})
    # Keep the caller's order but drop repeats.
    types = list(dict.fromkeys(question_types))
    if not types or any(t not in QUESTION_TYPES for t in types):
        raise HTTPException(422, {"code": "INVALID_QUESTION_TYPES", "message": f"Question types must come from {list(QUESTION_TYPES)}."})
    if not 1 <= questions_per_type <= max_per_type:
        raise HTTPException(422, {"code": "INVALID_COUNT", "message": f"Questions per type must be 1-{max_per_type}."})
    return ExamRequest(subject, difficulty, types, questions_per_type)


@router.post("/exams", status_code=202, dependencies=[Depends(require_rag_client)])
def create_exam_job(
    jobs: Annotated[RagJobManager, Depends(get_rag_jobs)],
    file: Annotated[UploadFile, File(description="The source PDF.")],
    subject: Annotated[str, Form()],
    difficulty: Annotated[str, Form()],
    question_types: Annotated[list[str], Form()],
    questions_per_type: Annotated[int, Form()],
) -> dict:
    if not (os.getenv("GROQ_API_KEY") and os.getenv("GEMINI_API_KEY")):
        raise HTTPException(503, {"code": "RAG_NOT_CONFIGURED", "message": "The RAG model keys are not configured."})
    request = _exam_request(subject, difficulty, question_types, questions_per_type,
                            jobs.limits.max_questions_per_type)
    try:
        pdf_path = save_upload(file.file, jobs.limits)
    except UploadRejected as error:
        status = 413 if error.code == "PDF_TOO_LARGE" else 422
        raise HTTPException(status, {"code": error.code, "message": str(error)}) from error
    try:
        return jobs.submit(pdf_path, request)
    except QueueFull as error:
        raise HTTPException(429, {"code": "QUEUE_FULL", "message": str(error)}, headers={"Retry-After": "30"}) from error


@router.get("/exams/{job_id}", dependencies=[Depends(require_rag_client)])
def get_exam_job(job_id: str, jobs: Annotated[RagJobManager, Depends(get_rag_jobs)]) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, {"code": "JOB_NOT_FOUND", "message": "Unknown or expired job."})
    return job
