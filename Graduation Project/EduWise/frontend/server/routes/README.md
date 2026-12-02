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
