# Feature route modules

`server/http.mjs` sends every request under `/api/rag/`, `/api/risk/` and
`/api/automation/` to the matching module here, after it has checked the
session and the same-origin rules. Unauthenticated requests never reach a
module.

Each module exports `handle(ctx)`. Return `false` when the route is not yours
(the server then answers 404); otherwise write the response with `ctx.send`.

`ctx` holds:

| Field | Meaning |
|---|---|
| `request`, `response` | Raw Node objects. The body is unread, so uploads can stream. |
| `route`, `url` | `"POST /api/rag/exams"` and the parsed `URL`. |
| `user` | `{ id, role, ... }` of the signed-in account. |
| `workspace` | `read(user)` and `execute(user, command, input, { expectedRevision, idempotencyKey })`. |
| `readBody` | Parses a JSON body up to 512 KB. |
| `send(response, status, body, headers)` | Writes a JSON response. |
| `requireRule(condition, code)`, `DomainError` | Throw `{ error: { code } }` responses (see `statusCodes` in `http.mjs`). |

Shared helpers live in `server/lib/`: `aiClient.mjs` calls the Python AI API
and `studentSnapshot.mjs` builds model features from workspace records.

On Vercel, add a thin file under `api/<prefix>/...` that re-exports
`server/vercel.mjs`, like `api/workspace/commands.js`.

| Website route | Purpose |
| --- | --- |
| `GET /api/rag/config` | Select the local multipart or private Blob upload flow. |
| `POST /api/rag/upload-token` | Issue a scoped PDF upload token for the private Blob store. |
| `POST /api/rag/materials` | Save a local multipart upload or register an uploaded private Blob as a material. |
| `POST /api/rag/exams` | Start an exam generation job using a stored PDF. |
| `GET /api/rag/exams/:jobId` | Read job progress and save a completed bilingual draft. |
| `POST /api/risk/evaluate` | Evaluate saved attendance with XGBoost and explain the recorded factors with TreeSHAP. |
| `POST /api/risk/simulate` | Compare the recorded baseline with hypothetical measurements. |
| `POST /api/automation/alerts/trigger` | Evaluate the student on an approved draft and, if needed, request guardian delivery. Requires `Idempotency-Key`. |
| `GET /api/automation/alerts/:eventId` | Read the delivery state for an accessible draft's event. |
| `GET /api/automation/homework/:studentId` | List graded Telegram homework for a visible workspace student. Supports cursor pagination. |

Feature handlers that persist results use the workspace command store. Alert delivery updates are accepted only from the automation handler and are tied to the approved draft and original roster code.
