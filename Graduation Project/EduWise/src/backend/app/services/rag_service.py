"""Application service for RAG document ingestion and exam generation."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException

from src.config.settings import settings

MAX_PDF_BYTES = 20 * 1024 * 1024


def _document_path(document_id: str) -> Path:
    try:
        safe_id = str(UUID(str(document_id)))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(422, "Invalid RAG document ID") from None

    return settings.documents_dir / f"{safe_id}.pdf"


def list_documents() -> list[dict[str, Any]]:
    settings.create_storage_directories()

    items = []

    for path in sorted(
        settings.documents_dir.glob("*.pdf"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    ):
        stat = path.stat()

        items.append({
            "document_id": path.stem,
            "filename": path.name,
            "size_bytes": stat.st_size,
            "updated_at": stat.st_mtime,
        })

    return items


def save_document(document_id: str, content: bytes) -> dict[str, Any]:
    if not content:
        raise HTTPException(422, "Uploaded PDF is empty")

    if len(content) > MAX_PDF_BYTES:
        raise HTTPException(413, "PDF exceeds the 20 MB upload limit")

    settings.create_storage_directories()

    path = _document_path(document_id)
    path.write_bytes(content)

    return {
        "document_id": document_id,
        "filename": path.name,
        "size_bytes": len(content),
    }


def delete_document(document_id: str) -> None:
    path = _document_path(document_id)

    if not path.is_file():
        raise HTTPException(404, "RAG document not found")

    path.unlink()

    for index_file in settings.vector_indexes_dir.glob(f"{path.stem}_*.*"):
        if index_file.suffix in {".faiss", ".json"}:
            index_file.unlink(missing_ok=True)


def ingest_document(document_id: str) -> dict[str, Any]:
    path = _document_path(document_id)

    if not path.is_file():
        raise HTTPException(404, "RAG document not found")

    try:
        from src.rag.embeddings.embedder import TextEmbedder
        from src.rag.ingestion.chunker import split_text_into_chunks
        from src.rag.ingestion.pdf_loader import load_pdf_pages
        from src.rag.ingestion.text_cleaner import clean_pages
        from src.rag.vector_store.faiss_store import FaissVectorStore

        raw_pages = load_pdf_pages(path)
        cleaned_text = clean_pages(raw_pages)

        chunks = split_text_into_chunks(
            cleaned_text,
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
        )

        if not chunks:
            raise HTTPException(
                422,
                "No readable text was extracted from this PDF",
            )

        embedder = TextEmbedder(model_name=settings.embedding_model)
        vectors = embedder.encode(chunks)

        store = FaissVectorStore(dimension=vectors.shape[1])
        store.add(vectors, chunks)

        file_hash = hashlib.sha256(path.read_bytes())
        file_hash.update(
            (
                f"{settings.embedding_model}_"
                f"{settings.embedding_dimension}_"
                f"{settings.chunk_size}_"
                f"{settings.chunk_overlap}"
            ).encode()
        )

        index_name = f"{path.stem}_{file_hash.hexdigest()[:16]}"
        store.save(index_name)

        return {
            "document_id": document_id,
            "index_name": index_name,
            "pages_count": len(raw_pages),
            "chunks_count": len(chunks),
        }

    except HTTPException:
        raise

    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc


def generate_exam(
    document_id: str,
    subject: str,
    difficulty: str | None,
    question_types: list[str] | None,
    questions_per_type: int | None,
) -> dict[str, Any]:

    path = _document_path(document_id)

    if not path.is_file():
        raise HTTPException(404, "RAG document not found")

    exam_id = str(uuid4())

    try:
        from src.rag.pipeline import run_exam_pipeline

        result = run_exam_pipeline(
            path,
            subject=subject,
            difficulty=difficulty,
            question_types=question_types,
            questions_per_type=questions_per_type,
            exam_id=exam_id,
        )

        pdf_path = Path(result["files"]["rag_pdf"])

        if not pdf_path.is_file():
            raise HTTPException(
                500,
                "Exam was generated but PDF file was not created",
            )

        return result

    except HTTPException:
        raise

    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc

    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def list_generated_exams() -> list[dict[str, Any]]:
    """Return all generated exam PDFs."""

    settings.create_storage_directories()

    exams_dir = Path(settings.generated_exams_dir)

    if not exams_dir.exists():
        return []

    items = []

    for path in sorted(
        exams_dir.glob("*.pdf"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    ):
        stat = path.stat()

        items.append({
            "filename": path.name,
            "size_bytes": stat.st_size,
            "updated_at": stat.st_mtime,
            "download_url": f"/api/v1/rag/exams/pdfs/{path.name}",
        })

    return items


def get_generated_exam_path(filename: str) -> Path:
    """Resolve a generated PDF safely by filename."""

    if (
        not filename
        or Path(filename).name != filename
        or not filename.lower().endswith(".pdf")
    ):
        raise HTTPException(400, "Invalid PDF filename")

    exams_dir = Path(settings.generated_exams_dir).resolve()
    pdf_path = (exams_dir / filename).resolve()

    if pdf_path.parent != exams_dir or not pdf_path.is_file():
        raise HTTPException(404, "Generated exam PDF not found")

    return pdf_path