
# Connect the complete RAG workflow

import json
import time
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Any
<<<<<<< HEAD
from uuid import UUID, uuid4
from hashlib import sha256
=======
from uuid import uuid4

import pymupdf

from src.config.settings import RAGSettings, settings
from src.rag.embeddings.embedder import TextEmbedder
from src.rag.evaluation.generation_metrics import measure_complexity
from src.rag.evaluation.retrieval_metrics import summarize_retrieval
from src.rag.export.pdf_generator import format_exam_paper, generate_pdf_exam
from src.rag.generation.exam_generator import ExamGenerator
from src.rag.generation.llm_client import GroqLLMClient
from src.rag.ingestion.chunker import split_text_into_chunks
from src.rag.ingestion.pdf_loader import load_pdf_pages
from src.rag.ingestion.text_cleaner import clean_pages
from src.rag.retrieval.semantic_retriever import SemanticRetriever, join_hits
from src.rag.vector_store.faiss_store import FaissVectorStore
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6

from src.config.settings import RAGSettings, settings
from src.rag.embeddings.embedder import TextEmbedder
from src.rag.evaluation.generation_metrics import measure_complexity
from src.rag.evaluation.retrieval_metrics import evaluate_retrieval_context
from src.rag.export.pdf_generator import format_exam_paper, generate_pdf_exam
from src.rag.generation.exam_generator import ExamGenerator
from src.rag.generation.llm_client import GroqLLMClient
from src.rag.ingestion.chunker import split_text_into_chunks
from src.rag.ingestion.pdf_loader import load_pdf_pages
from src.rag.ingestion.text_cleaner import clean_pages
from src.rag.retrieval.semantic_retriever import SemanticRetriever
from src.rag.vector_store.faiss_store import FaissVectorStore


class DocumentError(ValueError):
    """The PDF itself cannot be used; `code` says why."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _index_name(pdf_file: Path, cfg: RAGSettings) -> str:
    file_hash = sha256()

    with pdf_file.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            file_hash.update(block)

    file_hash.update(
        (
            f"{cfg.embedding_model}_"
            f"{cfg.embedding_dimension}_"
            f"{cfg.chunk_size}_"
            f"{cfg.chunk_overlap}"
        ).encode()
    )

    # The name depends only on the file content, so the same PDF reuses its
    # cached index whatever it was called when it was uploaded.
    return f"doc_{file_hash.hexdigest()[:24]}"


def prepare_vector_store(
    pdf_path: str | Path,
    embedder: TextEmbedder,
    cfg: RAGSettings = settings,
    max_chunks: int | None = None,
) -> FaissVectorStore:
    """Load the cached FAISS index for this PDF, or build and save it."""

    pdf_file = Path(pdf_path)

    if not pdf_file.is_file():
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")

    index_name = _index_name(pdf_file, cfg)
    index_dir = cfg.vector_indexes_dir

    if (index_dir / f"{index_name}.faiss").exists() and (index_dir / f"{index_name}.json").exists():
        return FaissVectorStore.load(index_name, index_dir=index_dir)

    try:
        raw_pages = load_pdf_pages(pdf_file)
    except (pymupdf.FileDataError, RuntimeError) as error:
        raise DocumentError("PDF_INVALID", "The file could not be opened as a PDF.") from error

    try:
        cleaned_text = clean_pages(raw_pages)
    except ValueError as error:
        raise DocumentError("PDF_NO_TEXT", str(error)) from error

    chunks = split_text_into_chunks(
        cleaned_text,
        chunk_size=cfg.chunk_size,
        chunk_overlap=cfg.chunk_overlap,
    )

    if not chunks:
        raise DocumentError("PDF_NO_TEXT", "No text chunks were extracted from the PDF.")

    if max_chunks is not None and len(chunks) > max_chunks:
        raise DocumentError(
            "PDF_TOO_LONG",
            f"The PDF produced {len(chunks)} text chunks; the limit is {max_chunks}.",
        )

    chunk_vectors = embedder.encode(chunks)

    vector_store = FaissVectorStore(dimension=chunk_vectors.shape[1])
    vector_store.add(chunk_vectors, chunks)
    vector_store.save(index_name, index_dir=index_dir)

    return vector_store


def _english_view(sections: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Readability metrics are English-only, so bilingual questions use their English text."""
    view: dict[str, list[dict]] = {}
    for q_type, questions in sections.items():
        view[q_type] = [
            {**q, "question": q["question"].get("en", "")}
            if isinstance(q.get("question"), dict)
            else q
            for q in questions
        ]
    return view


def generate_exam(
    pdf_path: str | Path,
    difficulty: str | None = None,
    question_types: list[str] | None = None,
    questions_per_type: int | None = None,
    cfg: RAGSettings = settings,
    rate_limit_sleep: float = 1.0,
<<<<<<< HEAD
    exam_id: str | None = None,
=======
    bilingual: bool = False,
    max_chunks: int | None = None,
    embedder: TextEmbedder | None = None,
    llm_client: GroqLLMClient | None = None,
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
) -> dict[str, Any]:
    """Run retrieval and generation only, without writing any exam files."""

    cfg.validate(require_groq=llm_client is None, require_gemini=embedder is None)

    active_difficulty = (
        difficulty if difficulty is not None else cfg.default_difficulty
    )

    active_types = (
        question_types if question_types is not None else cfg.question_types
    )

    active_count = (
        questions_per_type
        if questions_per_type is not None
        else cfg.questions_per_type
    )

    if not active_types:
        raise ValueError("At least one question type is required.")

    if active_count <= 0:
        raise ValueError("Questions per type must be positive.")

    embedder = embedder or TextEmbedder(model_name=cfg.embedding_model)

    vector_store = prepare_vector_store(
        pdf_path, embedder=embedder, cfg=cfg, max_chunks=max_chunks
    )
    chunks_count = vector_store._index.ntotal

<<<<<<< HEAD
    # 4. Semantic Retrieval
=======
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
    semantic_retriever = SemanticRetriever(
        vector_store=vector_store,
        embedder=embedder,
    )

<<<<<<< HEAD
    # 5. LLM Client & Question Generator
    llm_client = GroqLLMClient()

=======
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
    generator = ExamGenerator(
        llm_client=llm_client or GroqLLMClient(),
        marks_per_type=cfg.marks_per_type,
    )

    rag_results: dict[str, list[dict]] = {}
    retrieval_metrics: dict[str, dict[str, Any]] = {}

    for index, q_type in enumerate(active_types):

        query = (
            f"{active_difficulty} level {q_type} questions covering "
            "main concepts, definitions, and key topics"
        )

        # One retrieval call serves both the context and its metrics.
        hits = semantic_retriever.retrieve_hits(
            query=query,
            top_k=cfg.top_k_chunks,
        )
        retrieval_metrics[q_type] = summarize_retrieval(query, hits)

        rag_results[q_type] = generator.generate_for_type(
            context=join_hits(hits),
            q_type=q_type,
            difficulty=active_difficulty,
            count=active_count,
            bilingual=bilingual,
        )["questions"]

        if rate_limit_sleep > 0 and index < len(active_types) - 1:
            time.sleep(rate_limit_sleep)

<<<<<<< HEAD
    # 6. Evaluation
=======
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
    metrics = {
        "retrieval": retrieval_metrics,
        "generation_complexity": measure_complexity(
            {"sections": _english_view(rag_results)}
        ),
    }

<<<<<<< HEAD
    # 7. Export TXT, JSON & PDF
=======
    return {
        "difficulty": active_difficulty,
        "question_types": list(active_types),
        "questions_per_type": active_count,
        "chunks_count": chunks_count,
        "rag_results": rag_results,
        "metrics": metrics,
    }


def run_exam_pipeline(
    pdf_path: str | Path,
    subject: str = "Study Material",
    difficulty: str | None = None,
    question_types: list[str] | None = None,
    questions_per_type: int | None = None,
    cfg: RAGSettings = settings,
    rate_limit_sleep: float = 1.0,
) -> dict[str, Any]:
    """Generate an exam and export it as TXT, JSON and PDF files."""

    exam = generate_exam(
        pdf_path,
        difficulty=difficulty,
        question_types=question_types,
        questions_per_type=questions_per_type,
        cfg=cfg,
        rate_limit_sleep=rate_limit_sleep,
    )
    active_difficulty = exam["difficulty"]
    rag_results = exam["rag_results"]
    metrics = exam["metrics"]

>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
    out_dir = Path(cfg.generated_exams_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Every run gets its own file names, so two runs never overwrite each other.
    diff_slug = active_difficulty.lower().replace(" ", "_")
    run_id = f"{datetime.now(timezone.utc):%Y%m%d_%H%M%S}_{uuid4().hex[:6]}"
    stem = f"exam_paper_RAG_{diff_slug}_{run_id}"

    # Generate a unique ID for every exam
    safe_exam_id = str(UUID(exam_id)) if exam_id else str(uuid4())

    rag_text = format_exam_paper(
        sections=rag_results,
        difficulty=active_difficulty,
        subject=subject,
        source_file=str(pdf_path),
        marks_per_type=cfg.marks_per_type,
        model_name=cfg.groq_model,
    )

<<<<<<< HEAD
    # Unique filenames prevent overwriting previous exams
    file_prefix = f"exam_{safe_exam_id}_{diff_slug}"

    rag_txt_path = out_dir / f"{file_prefix}.txt"
    json_path = out_dir / f"{file_prefix}.json"
    rag_pdf_path = out_dir / f"{file_prefix}.pdf"
=======
    rag_txt_path = out_dir / f"{stem}.txt"
    json_path = out_dir / f"raw_results_{run_id}.json"
    rag_pdf_path = out_dir / f"{stem}.pdf"
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6

    rag_txt_path.write_text(
        rag_text,
        encoding="utf-8",
    )

    json_path.write_text(
        json.dumps(
            {
                "exam_id": safe_exam_id,
                "subject": subject,
                "source_file": str(pdf_path),
                "difficulty": active_difficulty,
                "results": rag_results,
                "metrics": metrics,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    generate_pdf_exam(
        sections=rag_results,
        difficulty=active_difficulty,
        subject=subject,
        source_file=str(pdf_path),
        output_path=str(rag_pdf_path),
        marks_per_type=cfg.marks_per_type,
    )

    return {
<<<<<<< HEAD
        "exam_id": safe_exam_id,
        "chunks_count": chunks_count,
=======
        "chunks_count": exam["chunks_count"],
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6
        "rag_results": rag_results,
        "metrics": metrics,
        "files": {
            "rag_txt": str(rag_txt_path),
            "raw_json": str(json_path),
            "rag_pdf": str(rag_pdf_path),
        },
    }
