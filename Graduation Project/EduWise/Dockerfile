# EduWise API image for Railway or Render. Build from this folder:
#   docker build -t eduwise-api .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements-api.txt .
RUN pip install -r requirements-api.txt

COPY src ./src
COPY storage ./storage

# Run as an unprivileged user; it owns only the folders the app writes to.
RUN useradd --create-home --uid 10001 eduwise \
    && mkdir -p var storage/documents storage/generated_exams storage/vector_indexes \
    && chown -R eduwise:eduwise var storage
USER eduwise

# Railway and Render set PORT; 8000 is the local default.
CMD ["sh", "-c", "uvicorn src.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
