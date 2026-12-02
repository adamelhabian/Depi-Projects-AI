# EduWise Backend — Docker + MySQL

## Requirements
- Docker Desktop (with Docker Compose)

## First run
1. Copy `.env.example` to `.env`.
2. Replace `MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `SECRET_KEY`, and `ADMIN_PASSWORD` with strong values. Generate `SECRET_KEY` with `python -c "import secrets;print(secrets.token_urlsafe(48))"`; the API refuses to start with the placeholder or a key shorter than 32 characters.
3. From this directory, run:

   ```bash
   docker compose up --build -d
   ```

4. Open the API documentation at <http://localhost:8000/docs>.

On startup, Compose waits for MySQL to become healthy. The backend then applies the existing Alembic migrations, creates the initial Admin account if it does not exist, and starts FastAPI.

## Frontend connection
For a Vite client that calls the REST API directly, use:

```env
VITE_API_BASE_URL=http://localhost:8000
```

The default CORS origins allow `http://localhost:5173` and `http://127.0.0.1:5173`. Add any other frontend origin to `CORS_ORIGINS` in `.env`, separated by commas, then recreate the backend container:

```bash
docker compose up -d --force-recreate backend
```

If the frontend is also inside Docker Compose, its browser-facing API URL should still be `http://localhost:8000`; server-side container-to-container requests should use `http://backend:8000`.

The EduFlow workspace uses a separate API. See the [workspace contract](CONTRACT.md) for the planned integration.

## Useful commands

```bash
docker compose logs -f backend
docker compose logs -f db
docker compose down                 # stop containers; keep database volume
docker compose down -v              # WARNING: also deletes the MySQL data volume
docker compose up --build -d        # rebuild after code/dependency changes
```

MySQL is exposed on host port `3307` by default for local database tools. The backend connects to the internal Compose hostname `db` on port `3306`.

## Notes
- The existing SQLAlchemy models and Alembic migration are retained; the connection is switched through `DATABASE_URL` to MySQL/PyMySQL.
- The initial admin is seeded from `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_FULL_NAME` only when that email is not already present.
- Do not commit `.env` or share production secrets. Keep the named Docker volume for persistent database data.
