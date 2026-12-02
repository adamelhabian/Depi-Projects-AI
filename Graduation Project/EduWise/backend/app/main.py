from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import CORS_ORIGINS
from app.core.errors import register_database_error_handlers
from app.routers import (
    auth, secretaries, teachers, students, study_groups, lesson_sessions,
    attendance, fee_policies, payments, homework, exams, grades, dashboard, admin,
)

app = FastAPI(
    title="EduWise API",
    description="Teacher Management System API",
    version="1.0.0",
)

if CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

register_database_error_handlers(app)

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


@app.get("/", tags=["Health"])
def root():
    return {"message": "EduWise API is running"}
