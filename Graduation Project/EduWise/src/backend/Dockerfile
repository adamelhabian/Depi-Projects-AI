FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \\
    PYTHONUNBUFFERED=1 \\
    PIP_NO_CACHE_DIR=1 \\
    PYTHONPATH=/app:/app/src/backend

WORKDIR /app

COPY src/backend/requirements.txt /tmp/requirements.txt
RUN python -m pip install --upgrade pip && pip install -r /tmp/requirements.txt

# Keep the complete src package available: the API uses the ML and automation modules.
COPY src/ /app/src/
COPY data/ /app/data/
COPY storage/ /app/storage/

WORKDIR /app/src/backend
RUN chmod +x ./docker-entrypoint.sh

EXPOSE 8000
ENTRYPOINT ["./docker-entrypoint.sh"]
