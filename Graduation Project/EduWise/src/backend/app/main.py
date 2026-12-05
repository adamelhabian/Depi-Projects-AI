import os

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from app.routers import (
    auth, secretaries, teachers, students, study_groups, lesson_sessions,
    attendance, fee_policies, payments, homework, exams, grades, dashboard, admin, automation, rag,
    dropout_endpoints, segmentation_endpoints, revenue_forecast_endpoints,
    risk_endpoints, insights_endpoints, rag_endpoints,
)

app = FastAPI(
    title="EduWise API",
    description="Educational management, academic risk, and automation API.",
    version="1.1.0",
)

cors_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, error: RequestValidationError) -> JSONResponse:
    details = [{"loc": item["loc"], "type": item["type"]} for item in error.errors()]
    return JSONResponse(status_code=422, content={"detail": details})


app.include_router(auth.router)
app.include_router(secretaries.router)
app.include_router(teachers.router)
app.include_router(students.router)
app.include_router(study_groups.router)
app.include_router(lesson_sessions.router)
app.include_router(attendance.router)
app.include_router(fee_policies.router)
app.include_router(payments.router)
app.include_router(homework.router)
app.include_router(exams.router)
app.include_router(grades.router)
app.include_router(dashboard.router)
app.include_router(admin.router)
app.include_router(automation.router)
app.include_router(rag.router)
app.include_router(rag_endpoints.router)
app.include_router(risk_endpoints.router)
app.include_router(insights_endpoints.router)
app.include_router(dropout_endpoints.router)
app.include_router(segmentation_endpoints.router)
app.include_router(revenue_forecast_endpoints.router)


@app.get("/", tags=["Health"])
def root():
    return {"message": "EduWise API is running"}


@app.get("/health", tags=["Health"])
def health_check():
    return {"status": "ok", "service": "EduWise API"}
