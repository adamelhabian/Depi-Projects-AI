# EduWise Backend — Setup and Authentication

## Architecture

The API follows this request flow:

`Router -> Dependencies (authentication/authorization) -> Service (business logic) -> SQLAlchemy Model -> Database`

Routers do not own business rules. Services validate ownership, apply business rules, and commit/rollback database transactions.

## Accounts and roles

- **Admin:** created only by `python -m app.database.seed`. Admin does not create Teacher accounts in this workflow.
- **Teacher:** public self-registration at `POST /teachers/register`. The service creates the `User` and `Teacher` profile in one transaction.
- **Secretary:** created only by an authenticated Teacher at `POST /secretaries/`. The service derives the owning `teacher_id` from the authenticated Teacher; clients cannot choose another Teacher.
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
   ADMIN_PASSWORD=12345678
   ADMIN_FULL_NAME=System Administrator
   # Browser origins allowed by CORS (comma-separated). Defaults to the Vite dev server.
   CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
   ```

   Generate `SECRET_KEY` with:

   ```bash
   python -c "import secrets;print(secrets.token_urlsafe(48))"
   ```

   The API refuses to start without a `SECRET_KEY`, with the `.env.example` placeholder, or with a key shorter than 32 characters.

   The supplied Admin password is for local development only. Change it before deployment. Never commit `.env`.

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

`POST /auth/login` accepts only two form fields:

- `username`: account email
- `password`: account password

The response contains `access_token`. Click **Authorize** in Swagger and paste the token. The protected endpoints use HTTP Bearer JWT authentication.

## Teacher onboarding flow

1. `POST /teachers/register` — public Teacher registration; no Admin token.
2. `POST /auth/login` — login with the Teacher email and password.
3. Click **Authorize** and use the returned JWT.
4. `POST /secretaries/` — create a Secretary account owned by this Teacher.
5. `PATCH /secretaries/{secretary_id}/permissions` — grant specific module permissions.

## Authorization rules

- JWT is checked on each protected request. The user is reloaded from the database; inactive users and stale role claims are rejected.
- Teacher and Secretary data access is scoped to the Teacher profile that owns the data.
- A Teacher cannot read or modify another Teacher's students, groups, sessions, attendance, fee policies, payments, homework, exams, or grades through these endpoints.
- Secretary access to each module is denied by default and requires the corresponding permission key to be `true`.
- Secretary permission keys: `students`, `study_groups`, `attendance`, `payments`, `homework`, `exams`, `grades`.
- Teacher-only operations include creating/managing Secretaries and viewing the Teacher dashboard.

## JWT/logout limitation

Access tokens are stateless. `POST /auth/logout` is a client-side logout: discard the token. A copied token remains valid until its expiry or until the user's account is deactivated. A token blacklist/refresh-token workflow is not part of this version.
