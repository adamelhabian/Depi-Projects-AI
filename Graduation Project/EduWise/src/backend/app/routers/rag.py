"""Authenticated API endpoints for retrieval-augmented exam generation."""

from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.dependencies.auth import (
    require_roles,
    require_secretary_permission,
)
from app.models.enums import UserRole
from app.services import rag_service


router = APIRouter(
    prefix="/api/v1/rag",
    tags=["RAG"],
    dependencies=[
        Depends(
            require_roles(
                UserRole.ADMIN,
                UserRole.TEACHER,
                UserRole.SECRETARY,
            )
        ),
        Depends(require_secretary_permission("exams")),
    ],
)


class ExamGenerationRequest(BaseModel):
    document_id: UUID
    subject: str = Field(
        default="Study Material",
        min_length=1,
        max_length=120,
    )
    difficulty: str | None = Field(
        default=None,
        max_length=40,
    )
    question_types: list[str] | None = Field(
        default=None,
        min_length=1,
        max_length=5,
    )
    questions_per_type: int | None = Field(
        default=None,
        ge=1,
        le=30,
    )


@router.get("/health")
def rag_health():
    return {
        "status": "ok",
        "service": "RAG",
    }


# Upload source PDF
@router.post(
    "/documents/upload",
    status_code=status.HTTP_201_CREATED,
)
async def upload_document(
    file: Annotated[UploadFile, File(...)],
):
    if file.filename is None or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(415, "Only PDF files are supported")

    content = await file.read(rag_service.MAX_PDF_BYTES + 1)

    if len(content) > rag_service.MAX_PDF_BYTES:
        raise HTTPException(413, "PDF exceeds the 20 MB upload limit")

    if not content.startswith(b"%PDF-"):
        raise HTTPException(415, "Uploaded file is not a valid PDF")

    from uuid import uuid4

    document_id = str(uuid4())

    return rag_service.save_document(document_id, content)


# List uploaded source documents
@router.get("/documents")
def get_documents():
    return {
        "items": rag_service.list_documents(),
    }


# Ingest source document
@router.post("/documents/{document_id}/ingest")
def ingest_document(document_id: UUID):
    return rag_service.ingest_document(str(document_id))


# Delete source document
@router.delete(
    "/documents/{document_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def remove_document(document_id: UUID):
    rag_service.delete_document(str(document_id))


# Generate exam and return PDF directly
@router.post("/exams/generate")
def generate_rag_exam(request: ExamGenerationRequest):

    result = rag_service.generate_exam(
        document_id=str(request.document_id),
        subject=request.subject,
        difficulty=request.difficulty,
        question_types=request.question_types,
        questions_per_type=request.questions_per_type,
    )

    pdf_path = Path(result["files"]["rag_pdf"])

    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        filename=pdf_path.name,
        headers={
            "X-Exam-ID": result["exam_id"],
        },
    )


# Get all generated exam PDFs
@router.get("/exams/pdfs")
def get_generated_exams():
    return {
        "items": rag_service.list_generated_exams(),
    }


# Download a specific generated exam PDF
@router.get("/exams/pdfs/{filename}")
def download_generated_exam(filename: str):

    pdf_path = rag_service.get_generated_exam_path(filename)

    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        filename=pdf_path.name,
    )