# EduWise Backend — Setup and Authentication

## Architecture

The API follows this request flow:

`Router -> Dependencies (authentication/authorization) -> Service (business logic) -> SQLAlchemy Model -> Database`

Routers do not own business rules. Services validate ownership, apply business rules, and commit/rollback database transactions.

## Accounts and roles

- **Admin:** created only by `python -m app.database.seed`. Admin does not create Teacher accounts in this workflow.
- **Teacher** accounts are created through public self-registration at `POST /teachers/register`. The service creates an inactive `User` and its `Teacher` profile in one transaction.
- **Secretary** accounts are created by an authenticated Teacher at `POST /secretaries/`. The service derives the owning `teacher_id` from the authenticated Teacher.
- **Secretary permissions:** initially empty. The Teacher explicitly grants module permissions through `PATCH /secretaries/{secretary_id}/permissions`.

## Setup

1. Install dependencies:

   ```bash
   pip install -r requirements.txt
   ```

2. Create `.env` in the backend folder. Example:

   ```env
   DATABASE_URL=mysql+pymysql://USER:PASSWORD@HOST:3306/DATABASE
   SECRET_KEY=paste-the-generated-key-here
   JWT_ALGORITHM=HS256
   ACCESS_TOKEN_EXPIRE_MINUTES=30
   ADMIN_EMAIL=admin@example.com
   ADMIN_PASSWORD=replace-with-a-strong-password
   ADMIN_FULL_NAME=System Administrator
   # Browser origins allowed by CORS (comma-separated). Defaults to the Vite dev server.
   CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
   ```

   Generate `SECRET_KEY` with:

   ```bash
   python -c "import secrets;print(secrets.token_urlsafe(48))"
   ```

   The API refuses to start without a `SECRET_KEY`, with the `.env.example` placeholder, or with a key shorter than 32 characters.

   Set the local Admin password before seeding. Keep `.env` out of Git.

3. Apply the existing schema migration:

   ```bash
   alembic upgrade head
   ```

   No new migration is required for this service/router integration: the existing SQLAlchemy models and database tables are used without changing their columns or relationships.

4. Create the initial Admin (safe to rerun):

   ```bash
   python -m app.database.seed
   ```

5. Run the API:

   ```bash
   uvicorn app.main:app --reload
   ```

6. Open `http://127.0.0.1:8000/docs`.

## Login and Swagger

`POST /auth/login` accepts JSON with `email` and `password`. In Swagger, choose `application/x-www-form-urlencoded` and enter the email in `username` and the account password in `password`. Multipart form clients can send the same fields.

The response contains `access_token` and `token_type`. Click **Authorize** in Swagger and paste the token. The protected endpoints use HTTP Bearer JWT authentication.

## Teacher onboarding flow

1. Register the Teacher using `POST /teachers/register`. The response includes the new account ID and `is_active: false`.
2. Log in as the Admin. Use `GET /admin/users` to locate the account and `PATCH /admin/teachers/{teacher_id}/activate` to approve it.
3. Log in as the Teacher and authorize with the returned JWT.
4. Create a Secretary using `POST /secretaries/` and grant module permissions using `PATCH /secretaries/{secretary_id}/permissions`.

An Admin can disable a Teacher account using `PATCH /admin/teachers/{teacher_id}/deactivate`. While inactive, the Teacher cannot log in and protected requests using an issued JWT return 401.

## Authorization rules

- JWT is checked on each protected request. The user is reloaded from the database; inactive users and stale role claims are rejected.
- Teacher and Secretary data access is scoped to the Teacher profile that owns the data.
- A Teacher cannot read or modify another Teacher's students, groups, sessions, attendance, fee policies, payments, homework, exams, or grades through these endpoints.
- Secretary access to each module is denied by default and requires the corresponding permission key to be `true`.
- Secretary permission keys: `students`, `study_groups`, `attendance`, `payments`, `homework`, `exams`, `grades`.
- Teacher-only operations include creating/managing Secretaries and viewing the Teacher dashboard.

## JWT/logout limitation

Access tokens are stateless. On `POST /auth/logout`, discard the token on the client. Protected requests validate expiry and the current account status, so a token that has yet to expire can be used if its account is active again.
