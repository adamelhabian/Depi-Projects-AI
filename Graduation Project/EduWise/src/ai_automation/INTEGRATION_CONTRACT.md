# AI automation and risk model: integration contract

How a backend (for example the FastAPI core under `backend/`) calls the EduWise AI API for the academic risk model and guardian alerts. All calls are server to server. Browsers never receive these tokens.

- Production base URL: `https://eduwise-api-production.up.railway.app`
- Health check: `GET /health` returns `{"status": "ok", "service": "EduWise API"}`
- Interactive schema: `GET /docs`
- Every request sends `Authorization: Bearer <token>`. The token for each route is listed below. Tokens are shared privately, never in chat or Git.

| Token | Used by | Routes |
|---|---|---|
| `EDUWISE_RISK_TOKEN` | Backend | `/api/v1/risk/*`, `/api/v1/insights/*` |
| `EDUWISE_AUTOMATION_OPERATOR_TOKEN` | Backend | Alert trigger, alert status, alert retry, homework reads |
| `EDUWISE_AUTOMATION_CALLBACK_TOKEN` | n8n only | `/alerts/claim`, `/alerts/audit-callback`, `/homework/*` writes |

## Student identity

The AI API identifies a student by a stable roster code such as `EF-1001`. The backend keeps its own UUID and stores this code next to it. Guardian alerts only reach students whose code is listed in the automation roster (`EDUWISE_AUTOMATION_CONFIG_JSON` on Railway), which maps the code to the guardian's Telegram chat:

```json
{
  "students": {
    "EF-1001": {
      "student_name": "...",
      "guardian_name": "...",
      "guardian_chat_id": "884290887",
      "student_telegram_id": null,
      "assignments": ["HW-01"]
    }
  },
  "assignments": { "HW-01": { "version": "v1", "questions": [ ... ] } }
}
```

To add a student to alerts, add the code to that JSON on Railway and redeploy.

## Student measurements

Risk routes accept these measurements. Send only what is recorded. At least one attendance or academic value is required.

| Field | Range |
|---|---|
| `student_id`, `group_id` | Identifier strings (required) |
| `attendance_rate`, `homework_completion_rate` | 0 to 1 |
| `average_quiz_score`, `midterm_score`, `participation_score` | 0 to 100 |
| `quiz_oldest`, `quiz_middle`, `quiz_latest` | 0 to 100 |
| `missed_sessions_count` | Integer, 0 to 8 |

Unknown fields are rejected with 422 so a misspelled measurement is never silently dropped.

These fields are shared by the risk and insights routes. The dropout route accepts a few more fields; its section lists them.

## Risk model (`EDUWISE_RISK_TOKEN`)

### `POST /api/v1/risk/evaluate`

Body: one student's measurements.

```json
{ "student_id": "EF-1001", "group_id": "G1", "attendance_rate": 0.5, "missed_sessions_count": 4, "average_quiz_score": 45 }
```

Response (shortened):

```json
{
  "student_id": "EF-1001",
  "model_version": "academic-risk-v1-...",
  "risk_probability": 0.2483,
  "risk_threshold": 0.3695,
  "is_at_risk": false,
  "risk_level": "low",
  "risk_category": { "en": "Safe / Stable", "ar": "مستقر / آمن" },
  "top_risk_factors": [ { "feature": "average_quiz_score", "label": { "en": "...", "ar": "..." }, "impact": 0.734 } ],
  "top_protective_factors": [],
  "recommended_actions": { "en": ["..."], "ar": ["..."] },
  "inputs": { "used": { }, "not_recorded": [ ], "not_recorded_impact": 0.0 }
}
```

`risk_level` is `low`, `moderate` or `high`.

### `POST /api/v1/risk/simulate`

What-If comparison. `improvements` changes one or more measurements. Identity fields cannot change.

```json
{
  "student": { "student_id": "EF-1001", "group_id": "G1", "attendance_rate": 0.5, "missed_sessions_count": 4 },
  "improvements": { "attendance_rate": 0.95, "missed_sessions_count": 0 }
}
```

Response: `baseline` and `simulated` (each `risk_probability`, `is_at_risk`, `risk_level`), `probability_change`, `risk_reduction`, `rescued_from_risk`, `improvements`.

### Errors

422 with `detail.code`: `INVALID_REQUEST`, `INVALID_STUDENT_DATA`, `INSUFFICIENT_DATA`, `INVALID_IMPROVEMENTS`. 503 `MODEL_UNAVAILABLE`. 401 for a missing or wrong token.

## Dropout risk and learner profile (`EDUWISE_RISK_TOKEN`)

Maya's two trained models, served beside the risk routes with the same token and the same 422/503 error bodies. The backend does not load the model files itself.

### `POST /api/v1/insights/dropout`

Logistic regression; the trained decision threshold is about 0.50. Body: the measurements above, plus these optional fields when the backend records them:

| Field | Range |
|---|---|
| `fee_delayed_days`, `days_since_last_login` | Integer, 0 to 3650 |
| `enrollment_months` | Integer, 0 to 120 |
| `support_tickets_count` | Integer, 0 to 100 |

`group_id` is optional here. Response (shortened):

```json
{
  "student_id": "EF-1001",
  "model_version": "dropout-risk-v1-...",
  "dropout_probability": 0.0456,
  "dropout_threshold": 0.4971,
  "likely_to_drop_out": false,
  "dropout_level": "low",
  "dropout_category": { "en": "Low dropout risk", "ar": "خطر انسحاب منخفض" },
  "top_risk_factors": [ { "feature": "attendance", "label": { "en": "Attendance & absences", "ar": "الحضور والغياب" }, "impact": 0.91 } ],
  "top_protective_factors": [],
  "recommended_action": { "en": "...", "ar": "..." },
  "inputs": { "used": { }, "not_recorded": [ ] }
}
```

`dropout_level` is `low`, `moderate` (from 0.15) or `high` (at or above the threshold). Attendance rate, missed sessions and the ratios built from them are reported as one `attendance` factor.

### `POST /api/v1/insights/segment`

K-means with three learner profiles. Body: the measurements above, with `group_id` required, plus optional `fee_delayed_days`. Response:

```json
{
  "student_id": "EF-1001",
  "model_version": "student-segmentation-v1",
  "segment": 2,
  "matched_on": "recorded measurements only",
  "label": { "en": "Needs support", "ar": "يحتاجون دعماً" },
  "description": { "en": "...", "ar": "..." },
  "share": 0.4123,
  "profile": { "attendance_rate": 0.64, "average_quiz_score": 54.17 },
  "inputs": { "used": { }, "not_recorded": [ ] }
}
```

Labels are `Engaged achievers`, `Steady middle` and `Needs support`. When every base measurement is recorded the full model decides (`matched_on: "all measurements"`). Otherwise the student is matched to the nearest trained profile on what was recorded.

## Guardian alerts (`EDUWISE_AUTOMATION_OPERATOR_TOKEN`)

### `POST /api/v1/alerts/trigger-risk-eval`

Evaluates the student and, when needed, sends the guardian a Telegram message through n8n. An alert is sent when the model flags risk or `missed_sessions_count >= 3`.

Headers: `Idempotency-Key: <unique id>`. The key becomes the alert `event_id`, and a retry with the same key and body never sends twice.

```json
{
  "student_id": "EF-1001",
  "missed_sessions_count": 4,
  "weak_topics": ["Algebra"],
  "student_features": { "student_id": "EF-1001", "group_id": "G1", "attendance_rate": 0.5, "missed_sessions_count": 4, "average_quiz_score": 40 }
}
```

Instead of `student_features`, a precomputed `direct_risk_result` may be sent. Do not send both.

Response: `should_alert`, `is_at_risk`, `missed_sessions_count`, `risk_result`, and `dispatch_result`:

| `dispatch_result` | Meaning |
|---|---|
| `null` | No alert needed |
| `{"status": "no_guardian_link"}` | The code is not in the roster or has no guardian chat |
| `{"status": "accepted", "event_id": "..."}` | n8n accepted the alert |

409 means the same `Idempotency-Key` was reused with a different body.

### `GET /api/v1/alerts/events/{event_id}`

Returns `event_id`, `student_id`, `status`, `telegram_message_id`, `updated_at`. Status moves from `pending` to `sending` (n8n claimed it), then to `telegram_accepted` or `delivery_unknown`. `cancelled` means the guardian link was removed before n8n claimed the alert.

### `POST /api/v1/alerts/events/{event_id}/retry`

Body `{"student_id": "EF-1001"}`. Hands the same stored alert back to n8n. Recipient and text never change.

### Delivery flow

```
Backend --trigger-risk-eval--> AI API --event_id--> n8n webhook
n8n --/alerts/claim--> AI API (returns chat ID and message text)
n8n --sendMessage--> Telegram guardian
n8n --/alerts/audit-callback--> AI API (telegram_accepted or delivery_unknown)
```

n8n receives only the `event_id` in the webhook. It reads the message from `/alerts/claim` with the callback token, so the webhook body carries no personal data.

## Homework grading

Students send a homework photo to the Telegram bot. The n8n workflow "Vision AI Homework and Quiz Assistant" grades it with Gemini Vision and replies. For a sheet captioned `#HW-01`, once the reply is sent, the workflow saves the grade with `POST /api/v1/homework/submissions` and then confirms delivery with `POST /api/v1/homework/feedback-callback` (callback token). The roster's `HW-01` rubric (version `v2`, four questions worth one mark each) must match the answer key in the workflow. Sheets sent without a code are practice and are not saved. A save failure never blocks the student's reply.

Backend reads:

- `GET /api/v1/homework/students/{student_id}/submissions?limit=20&before=<cursor>` (operator token): graded submissions, newest first, with `next_before` for the next page.
- `GET /api/v1/homework/submissions/{submission_id}` (operator token): one submission.

## Checklist for the backend

1. Store the roster code (`EF-1001`) on each student record.
2. Build the measurements above from attendance, quizzes and homework.
3. Keep the tokens in server environment variables.
4. Call risk routes for dashboards and What-If. Call `trigger-risk-eval` with a unique `Idempotency-Key` for alerts.
5. Keep teacher authorization in the backend. The AI API trusts its caller and has no per-teacher scope.
