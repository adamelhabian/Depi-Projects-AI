#!/bin/sh
set -eu

# The database service is marked healthy by Compose before this container starts.
# Run migrations before serving requests, then create the initial admin if absent.
alembic upgrade head
python -m app.database.seed

exec uvicorn app.main:app --host 0.0.0.0 --port 8000
