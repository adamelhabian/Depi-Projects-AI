"""FastAPI application entry point for the EduWise platform."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from src.backend.api.v1.automation_endpoints import router as automation_router
from src.backend.api.v1.insights_endpoints import router as insights_router
from src.backend.api.v1.rag_endpoints import router as rag_router
from src.backend.api.v1.risk_endpoints import router as risk_router

app = FastAPI(
    title="EduWise Platform API",
    description="Academic risk, dropout risk, student segments, n8n automation and RAG exam generation.",
    version="1.1.0",
)


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, error: RequestValidationError) -> JSONResponse:
    details = [{"loc": item["loc"], "type": item["type"]} for item in error.errors()]
    return JSONResponse(status_code=422, content={"detail": details})


app.include_router(automation_router)
app.include_router(rag_router)
app.include_router(risk_router)
app.include_router(insights_router)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok", "service": "EduWise API"}
