# EduWise cleanup and verification report

## Changes made

- Consolidated all FastAPI routers under `src/backend/app/routers/`.
- Moved the n8n/academic-risk automation endpoints into `app/routers/automation.py`.
- Consolidated backend service modules under `src/backend/app/services/`, including `academic_risk_service.py`.
- Updated the automation service imports and test/documentation references after the moves.
- Mounted the automation router in the same canonical FastAPI application as the management/authentication routers.
- Kept `src/main.py` as a compatibility entry point to the canonical application.
- Made backend `.env` loading independent of the current working directory.
- Configured CORS from `CORS_ORIGINS`.
- Added `/health` to the canonical application.
- Updated Docker build context so the complete `src` package, ML artifact, and data files are present in the container.
- Set the Docker base image to Python 3.13, matching the saved ML artifact's Python runtime.
- Pinned the ML artifact's exact library versions in backend dependencies.
- Merged backend and platform dependencies into the root `requirements.txt`.
- Removed local virtual environments, Git metadata, bytecode caches, and local `.env` secrets from the delivered package.

## Verification performed

| Check | Result |
|---|---:|
| Python compile check (`src/`) | Passed |
| SQLAlchemy mapper configuration | Passed; 15 tables registered |
| FastAPI OpenAPI generation | Passed; 52 paths / 63 operations |
| API route reachability smoke test | Passed; all 63 operations registered and reachable without 404/405/5xx |
| API registration + RAG + automation regression tests | 23 passed (one ML inference test excluded from this focused run) |
| ML inference against shipped model | Blocked by runtime-version mismatch; see caveat below |
| n8n workflow Node tests | 33 passed |

The route reachability test sends requests without credentials and verifies that every declared method/path is mounted and does not return 404, 405, or 5xx. It does not replace end-to-end CRUD testing against a live MySQL database.

## Environment limitation

The current execution environment does not match the shipped ML model artifact. The artifact metadata requires:

- Python 3.13
- NumPy 2.5.5
- pandas 3.1.1
- scikit-learn 1.9.1
- XGBoost 3.4.1
- joblib 1.6.0
- SciPy 1.18.1

The local environment has different versions of these libraries, so the strict model loader correctly refuses to load the artifact. These exact versions are pinned in `src/backend/requirements.txt`, and the Docker image now uses Python 3.13. The full ML inference test must be rerun after installing the pinned dependencies.

The local runner also lacked `pwdlib`; focused HTTP regression tests used a temporary test-only password-hasher stub. The production dependency remains declared as `pwdlib[argon2]`. The RAG HTTP routes were registration/authentication tested, but actual PDF embedding and LLM exam generation were not executed because the required API keys and compatible external dependencies were not available in this runner.

Docker itself was not available in the execution environment, so an actual image build / container startup was not run. The Dockerfile and Compose paths were reviewed and updated.

## Run locally

1. Copy `src/backend/.env.example` to `src/backend/.env` and set database credentials, a strong `SECRET_KEY`, admin credentials, and the operator/callback tokens.
2. Copy the root `.env.example` to `.env` and set `GROQ_API_KEY` and `GEMINI_API_KEY` for RAG.
3. Install dependencies with `python -m pip install -r requirements.txt`.
4. From the project root, run `uvicorn src.main:app --reload`.
5. Run the focused API tests with `python -m pytest -q tests/test_api_registration.py tests/test_rag_routes.py tests/test_n8n_automation.py -k "not real_ml_inference"`; run the n8n workflow tests with `node --test tests/n8n_workflows.test.cjs`.

For Docker, run `docker compose -f src/backend/compose.yaml up --build` from the project root, or run `docker compose up --build` from `src/backend/`.

## RAG and AI Automation API integration (final pass)

- Added the authenticated RAG router at `/api/v1/rag` and registered it in the canonical FastAPI application.
- Added RAG document upload/list/ingest/delete, exam generation, and health endpoints.
- Added `app/services/rag_service.py` as the HTTP-to-RAG service boundary. It uses the existing `src/rag` ingestion, embedding, FAISS, and exam pipeline modules.
- Aligned RAG index naming between explicit ingestion and exam generation so a previously ingested document reuses its matching FAISS index.
- Canonicalized internal RAG imports to `src.config` / `src.rag` so imports work through the `src.main` application entry point.
- Added `app/services/automation_service.py` as the service boundary for the existing alert/homework automation workflows and persistence; the automation router now imports these through the service layer.
- Added route registration/authentication regression tests for RAG and AI Automation.

### RAG endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/rag/health` | RAG API health |
| POST | `/api/v1/rag/documents/upload` | Upload a PDF (max 20 MB) |
| GET | `/api/v1/rag/documents` | List uploaded PDFs |
| POST | `/api/v1/rag/documents/{document_id}/ingest` | Extract, chunk, embed, and save FAISS index |
| POST | `/api/v1/rag/exams/generate` | Generate exam via existing RAG pipeline |
| DELETE | `/api/v1/rag/documents/{document_id}` | Delete an uploaded PDF |

All RAG endpoints require an authenticated ADMIN, TEACHER, or SECRETARY account; SECRETARY accounts must also have the `exams` permission.

### Verification caveats

- Python compileall passed.
- Focused API registration, RAG route, and automation regression tests: 23 passed.
- n8n workflow tests: 33 passed.
- The full ML test group remains blocked in this runner because installed scikit-learn/XGBoost versions do not match the serialized model's pinned versions. The model loader rejects incompatible artifacts intentionally; install the exact pinned versions before expecting the ML inference tests to pass.
- Full live RAG ingestion/generation requires configured `GEMINI_API_KEY` and `GROQ_API_KEY`, plus the pinned FAISS/PyMuPDF/Google GenAI dependencies. No external LLM calls were made in this runner.
- Full CRUD testing against a configured MySQL instance and a Docker image build remain environment-dependent.
