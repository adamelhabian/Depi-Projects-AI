# EduWise operations runbook

How to run, test, deploy and recover the EduWise AI and automation stack. It lists where each secret is kept, never its value.

## What runs where

| Part | Host | Address | Source |
|---|---|---|---|
| Website and its server routes | Vercel project `eduflow-ai-brand` | https://eduflow-ai-brand.vercel.app | `frontend/` |
| AI API (risk, insights, RAG exams, alerts, homework) | Railway project `eduwise-ai`, service `eduwise-api` | https://eduwise-api-production.up.railway.app | `src/`, `Dockerfile` |
| Automation | n8n cloud | https://yousseff7.app.n8n.cloud | exports in `data/n8n/` |
| Telegram bot | Telegram | the bot linked to the "Telegram account" credential in n8n | n8n workflows |

Data flow:

1. The browser only talks to the website's server routes (`frontend/server/routes/*.mjs`).
2. Those routes call the AI API with server-side tokens.
3. The AI API calls n8n to send guardian alerts. n8n calls back to the API to claim each alert and report its delivery.
4. Students send homework photos to the Telegram bot. n8n grades each photo with Gemini and replies to the student. For `#HW-01` sheets it also saves the grade to the API, and the grade then shows in the student's profile on the site.

## Secrets (names only)

**Railway, service `eduwise-api`:**

| Variable | Used for |
|---|---|
| `EDUWISE_RISK_TOKEN` | `/api/v1/risk/*` and `/api/v1/insights/*` |
| `EDUWISE_DROPOUT_TOKEN`, `EDUWISE_SEGMENTATION_TOKEN`, `EDUWISE_REVENUE_TOKEN` | Individual model API credentials, also needed by the Vercel server for the Machine learning panel |
| `EDUWISE_RAG_TOKEN` | `/api/v1/rag/*` (PDF upload and exam jobs) |
| `EDUWISE_AUTOMATION_OPERATOR_TOKEN` | Alert trigger, status and retry; homework reads |
| `EDUWISE_AUTOMATION_CALLBACK_TOKEN` | Calls from n8n only: alert claim and audit callback, homework writes |
| `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_TOKEN` | Where the API sends guardian alerts, and the header token n8n checks |
| `EDUWISE_AUTOMATION_CONFIG_JSON` | Student roster (Telegram IDs, guardian chats) and homework rubrics. `HW-01` is version `v2` with four questions and must match the answer key in the n8n homework workflow. |
| `EDUWISE_AUTOMATION_DB` | SQLite file for alerts and homework. It lives on the Railway volume `eduwise-var` mounted at `/app/var`, so it survives redeploys. |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | RAG exam generation |

**Vercel, project `eduflow-ai-brand`:**
- `EDUWISE_AI_API_URL`: the Railway URL.
- The API tokens the server routes forward: `EDUWISE_RISK_TOKEN`, `EDUWISE_RAG_TOKEN` and `EDUWISE_AUTOMATION_OPERATOR_TOKEN`.
- Optional, for the cloud exam runner: `EDUWISE_CLOUD_AI_URL` and `EDUWISE_CLOUD_RAG_TOKEN`.
- `EDUFLOW_AUTH`, `EDUFLOW_ORIGIN`, `EDUFLOW_SECURE_COOKIE`: sign-in settings.
- `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN`: PDF uploads.

See `.env.example` and `frontend/docs/VERCEL-DEPLOYMENT.md`.

**n8n credentials:**

| Credential | Type | Value comes from |
|---|---|---|
| Telegram account | Telegram API | The bot token from @BotFather |
| Google Gemini(PaLM) Api account | Google Gemini | A Gemini API key |
| EduWise Automation Callback | Bearer Auth | `EDUWISE_AUTOMATION_CALLBACK_TOKEN` |
| EduWise Webhook Auth | Header Auth | `N8N_WEBHOOK_TOKEN` |

Read a Railway value without printing it to the screen:

```sh
npx --yes @railway/cli variables --service eduwise-api --json
```

Pipe the output into a script. Never paste token values into chat, commits or docs.

## Run the tests

Run these from this folder.

**Python:**

```sh
.venv/Scripts/python.exe -m pytest tests -q -p no:cacheprovider --basetemp <any writable temp folder>
```

On Windows, give `--basetemp` a folder you own. The default temp folder can raise `PermissionError`.

**Website:**

```sh
cd frontend && npm test && npm run build
```

**n8n workflow logic (runs the Code nodes from the exports):**

```sh
node --test tests/n8n_workflows.test.cjs
```

## Deploy

**AI API to Railway**, from this folder:

```sh
npx --yes @railway/cli up . --path-as-root --service eduwise-api --detach -m "<message>"
```

- `.railwayignore` re-includes `storage/models/*.joblib`. Without those model files the insights routes answer `503 MODEL_UNAVAILABLE`.
- Changing a Railway variable restarts the API.
- RAG exam jobs live in memory, so a restart drops jobs that are still running. Don't redeploy during a demo.

**Website to Vercel**, from `frontend/`:

```sh
VERCEL_ORG_ID=<team id> VERCEL_PROJECT_ID=<project id> npx --yes vercel@latest deploy --prod --yes
```

The Vercel project is also connected to GitHub. A failed Git build never replaces production. After a push, check that `eduflow-ai-brand.vercel.app` still serves the deployment you expect.

**n8n:**
- Edit the workflow in the n8n editor, save it, then press **Publish**. Saving alone does not change the live version.
- After any change, export the workflow into `data/n8n/` and run the n8n tests.

## n8n workflows

| Workflow | ID | Trigger | Export |
|---|---|---|---|
| Vision AI Homework and Quiz Assistant | `U0KUH311xbf2GLmZ` | Telegram messages to the bot | `eduflow_vision_homework_grader.json` |
| Dispatch Parent Telegram Alert | `iMeEVD8Ocaq87YKF` | Webhook `eduwise-alert-dispatch`, called by the API | `eduflow_parent_alert_dispatch_workflow.json` |
| Smart Parental Intervention Alert | `C04gl8dLAMCxy4Zm` | Bot commands `/parent_risk`, `/parent_absence` and `/parent_ok` (demo) | `eduflow_student_alert_workflow.json` |

`7BtxIhQB3GtRHMhG` and `LrT1MYW9DrMnN1mn` are old inactive copies.

Execution history is turned off: success and error runs are not saved. To trace a run, turn it on in the workflow settings, publish, reproduce the run, then turn it off again.

### Move n8n to another account

1. Sign in to the new account and import the three JSON files from `data/n8n/`.
2. Create the four credentials above with the same names, and select them in each node that uses them.
3. Activate the workflows. Telegram delivers a bot's messages to one webhook only, so activating the homework workflow in the new account takes the bot away from the old one. Keep the backup copies inactive until you switch.
4. Set `N8N_WEBHOOK_URL` on Railway to the new account's webhook URL for `eduwise-alert-dispatch`.
5. Check that the URLs in the HTTP Request nodes still point to the Railway API.

## Demo checklist

For a local ML discussion, run `npm run demo:ml` from `frontend/` after installing the project dependencies. Open the printed local URL and use the disposable account in the printed login file. Under **Insights & reports → Machine learning**, choose the four discussion samples or the signed-in account's workspace records. The local launcher uses the real FastAPI models and an isolated workspace. Revenue forecasting on workspace records requires 13 consecutive completed months of positive net receipts.

- **Warm up first.** The first API calls after a quiet period take 3 to 8 seconds; after that they take about 0.3 seconds. A few minutes before the demo, open `/health`, then open one student profile on the site so the risk, dropout and segment calls run once.

- **Homework.** Send a photo of the HW-01 sheet to the bot with the caption exactly `#HW-01`. The four questions are:
  1. 2x + 6 = 14
  2. The derivative of 3x² + 5x − 7
  3. The area of a circle with r = 7
  4. The angle θ when tan θ = 1

  A photo without the code is graded as practice and is not saved.
- **Guardian alerts.** They only reach the chats listed in the roster. Today that is the developer's own chat.
- **Risk, dropout and learner profile.** These need attendance recorded for the student. Without it the card says to record attendance first.
- **RAG.** Upload a text PDF, not a scanned one. An exam job takes about 10 seconds.

## Known limits

- RAG exam jobs are kept in memory only.
- The homework answer key is written in two places: the n8n Code node "Build Gemini Vision Request" and the `HW-01` rubric in `EDUWISE_AUTOMATION_CONFIG_JSON`. Change both together.
- AI homework grades are provisional until a teacher reviews them.
