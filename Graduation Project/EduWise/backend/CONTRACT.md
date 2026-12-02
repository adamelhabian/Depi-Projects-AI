# EduWise workspace to core API mapping

This is the proposed mapping for review with Mina. The authenticated EduFlow app uses the JSON workspace as its source of truth. The FastAPI service under `backend/` exposes the MySQL resources below. A future adapter needs the agreed field and behavior mappings before it can replace any workspace reads or writes.

## Requests and identity

| Workspace request or data | Core API | Mapping and gaps |
|---|---|---|
| `POST /api/session` with `email`, `password` | `POST /auth/login` | Send the same JSON fields. Core also accepts Swagger form fields `username` (the email) and `password`. The response is `access_token` and `token_type: bearer`. The BFF would keep the JWT server-side and issue its existing session cookie. |
| `GET /api/session` | `GET /auth/me` | Bearer-authenticated response contains `id`, `email`, `full_name`, `role`, and `is_active`. |
| `DELETE /api/session` | `POST /auth/logout` | Core returns 204. Access JWTs expire on their own. Protected requests check current account status. |
| `GET /api/workspace` | Resource GET routes in the tables below | The workspace response includes `data`, `questionBankCount`, `notice`, and `readOnly`. Core returns resource records and arrays. A projection across several reads would need its own snapshot rules. |
| `POST /api/workspace/commands` with `command`, `input`, `expectedRevision` and header `Idempotency-Key` | Resource POST, PUT, PATCH, or DELETE routes below | Core PUTs accept partial bodies. The workspace advances `revision` and `updatedAt` on each successful command and deduplicates retries by actor and key. Core has individual database transactions and some unique constraints. Workspace revision checks, command replay and the audit event for each command are gaps. |
| Workspace `users[].id`, `role`, `name` | `UserResponse.id`, `role`, `full_name` | Map workspace IDs to core UUIDs, `admin/teacher/secretary` to `ADMIN/TEACHER/SECRETARY`, and explicitly choose how to preserve both `[en, ar]` name values. `email` and `is_active` are core account fields. |
| Workspace `users[].centerId`, `users[].groupIds`, `center.{id,name,timezone,currency}` | Teacher ownership via `study_groups.teacher_id` and secretary ownership via `secretaries.teacher_id` | The workspace has a center with an admin, assigned groups per teacher, and secretary access across the center. Core has required single-teacher group ownership and teacher-scoped secretaries. Center records and center membership are gaps. |

Core account management uses `POST /teachers/register` for `full_name`, `email`, `password` and optional `specialization`. New teachers start inactive. An admin can use `GET /admin/users` and `PATCH /admin/teachers/{id}/activate` or `/deactivate`. A teacher uses `POST/GET /secretaries/`, `PATCH /secretaries/{id}/permissions`, and `PATCH /secretaries/{id}/status`. These account management operations have no corresponding workspace commands.

The workspace authorizes roster and finance writes for admins and secretaries. Core restricts resource routes to the owning teacher and secretaries with the module permission (`students`, `study_groups`, `attendance`, `payments`, `homework`, `exams`, or `grades`). Core admins manage accounts and read teacher dashboards. Agree on center and ownership rules before translating roles.

Core validation errors use HTTP 422 and `detail`. Authorization uses 401 or 403, resources outside a teacher's scope usually return 404, and conflicting records or state return 409. The BFF would need to translate these to the workspace's `{ error: { code } }` contract and preserve distinctions such as `ARCHIVED`, `DUPLICATE_ENROLLMENT`, and stale revision `CONFLICT`.

## Roster

| Workspace entity and fields | Core counterpart | Mapping and gaps |
|---|---|---|
| Student `id`, `name[en, ar]`, `phone`, `grade`, `guardianName`, `guardianPhone`, `status` | `id`, `full_name`, `phone`, `school_grade`, `parent_name`, `parent_phone`, `is_active` | Map `active/archived` to `true/false`. Core stores one name, with a 150-character limit. Phone columns accept 20 characters, while the workspace can store longer formatted numbers. Agree on lossless name and phone handling. |
| Student `code`, `centerId`, `notes` | No fields | The workspace uses a unique normalized roster code. The automation roster links `student.code` to its own `student_id`. Keep that code distinct from the core student UUID. |
| Group `id`, `name[en, ar]`, `subject`, `grade`, `status`, `teacherId` | `id`, `name`, `subject`, `grade_level`, `is_active`, `teacher_id` | Core stores one name, requires a teacher at creation, and derives the owner from the authenticated scope. The workspace allows a null teacher. Core requires positive `max_students` and supports `description`. Neither field is present in the workspace. Group `centerId` is a gap in core. |
| Enrollment `id`, `studentId`, `groupId`, `startDate`, `endDate`, `status` | The `group_students` row keyed by `student_id` and `group_id` | Core represents current membership. Enrollment ID, effective dates, past periods and status are gaps. Workspace eligibility is checked on the session date. |

| Workspace command and input | Core request | Behavior to reconcile |
|---|---|---|
| `student.save` with optional `studentId`, `code`, `nameEn`, `nameAr`, `phone`, `guardianName`, `guardianPhone`, `grade`, `notes` | `POST /students/` or `PUT /students/{id}` | Use the student fields above. Fetch with `GET /students/` or `GET /students/{id}`. Preserve roster-code uniqueness in the authoritative store. |
| `student.archive` with `studentId` and `reason` | `PATCH /students/{id}/archive` | Core sets `is_active=false` and then blocks payment, enrollment and attendance writes for the student. The workspace also ends open enrollment periods and records the reason. Core membership rows stay in place and the reason has no field. |
| `group.save` with `nameEn`, `nameAr`, `subject`, `grade` | `POST /study-groups/` | Add the agreed owner and capacity. Group reads are `GET /study-groups/` and `GET /study-groups/{id}`. |
| `group.archive` with `groupId` and `reason` | `PUT /study-groups/{id}` with `is_active:false` | Core changes the flag. Ending enrollment periods, auditing the reason and blocking subsequent work on the group require matching workspace rules. |
| `enrollment.save` with `studentId`, `groupId`, `startDate`, optional `endDate` | `POST /study-groups/{groupId}/students/{studentId}` | Core checks teacher scope, active student, duplicates and capacity. `GET /study-groups/{groupId}/students` reads current members. `DELETE` on a member removes it, so it cannot represent ending a dated enrollment and preserving history. |

## Sessions and attendance

| Workspace entity and fields | Core counterpart | Mapping and gaps |
|---|---|---|
| Session `id`, `groupId`, `date`, `startTime`, `title[en, ar]`, `status` | `id`, `study_group_id`, `start_time`, `title`, `status` | Combine the workspace date and clock in `Africa/Cairo` before converting to UTC. Core requires `end_time` after `start_time`, has one title, and accepts optional `topic` and `notes`. Agree on session duration and daylight-saving edge cases. Statuses map to `SCHEDULED/COMPLETED/CANCELLED` when present. |
| Attendance `id`, `studentId`, `sessionId`, `status`, `updatedAt`, `reason`, `actorId`, `history` | `id`, `student_id`, `lesson_session_id`, `status`, `recorded_at`, `behavior_note` | Map `present/late/absent` to `PRESENT/LATE/ABSENT`. Handle workspace `excused` as a mapping gap. `recorded_at` is creation time and `behavior_note` is free text. The correction reason, current updater, correction history and update precondition are gaps. |

| Workspace command and input | Core request | Behavior to reconcile |
|---|---|---|
| `session.save` with `groupId`, `date`, `startTime`, `title` | `POST /lesson-sessions/groups/{groupId}` | Supply UTC start and end and a single title. Read group sessions with GET on the same URL. The workspace prevents duplicate group/date/start entries. Core also offers `PUT/DELETE /lesson-sessions/{id}`, with deletion cascading to attendance. |
| `attendance.record` with `sessionId`, `studentId`, `status` and, on correction, `reason`, `expectedUpdatedAt` | `POST /attendance/sessions/{sessionId}` or `PUT /attendance/{recordId}` | Lookup via `GET /attendance/?session_id=…&student_id=…`. Core checks current membership on creation and rejects both creation and correction for archived students. The workspace checks dated eligibility and can correct historical records with a matching update timestamp and reason. |

Core timestamps use ISO 8601 UTC with a trailing `Z`. Incoming offsets are converted to UTC and offset-free inputs are interpreted as UTC. Historical MySQL values from before offset normalization are read as UTC. Any offset lost when an older caller originally wrote a value can only be recovered from a source that kept it.

## Finance

| Workspace entity and fields | Core counterpart | Mapping and gaps |
|---|---|---|
| Charge `id`, `studentId`, `centerId`, `description[en, ar]`, `grossMinor`, `discountMinor`, `discountReason`, `currency`, `dueDate`, `createdAt`, `createdBy`, optional `origin` | No charge entity | `FeePolicy` describes recurring or one-time pricing, and a student policy assignment links the pricing to a student. A bill with its own amount, discount, balance, origin and due date needs a charge record. |
| Payment `id`, `studentId`, `amountMinor`, `reference`, `method` | `id`, `student_id`, `amount`, `reference`, `payment_method` | Convert integer minor units to a decimal string by dividing by 100 exactly. Core uses `Numeric(10,2)`. Map `cash/card/transfer` to `CASH/CARD/TRANSFER`. Workspace references are required and unique after normalization. Core references are nullable and have no uniqueness rule. |
| Payment `createdAt`, `createdBy`, `centerId`, `currency`, optional `origin` | `recorded_at` and `recorded_by` | Core assigns the record time and actor. It also returns `status` (`PENDING/PAID/CANCELLED`) and `paid_at`. Workspace payments represent money already received and use EGP. Center, currency and origin fields are gaps. |
| Allocation `id`, `paymentId`, `chargeId`, `amountMinor` | No entity | The workspace currently allocates each payment in full to one charge and tracks its remaining balance. |
| Adjustment `id`, `paymentId`, `amountMinor`, `type`, `reason`, `createdAt`, `createdBy` | No entity | A workspace refund or void is an auditable ledger event. Core payment status `CANCELLED` has no associated refund or void record. |

| Workspace command and input | Core request | Behavior to reconcile |
|---|---|---|
| `charge.create` with `studentId`, `amount`, `discount`, `discountReason`, `description`, `dueDate` | No endpoint | Core fee rules are available via `POST/GET /fee-policies/`, `PUT /fee-policies/{id}`, and `POST /fee-policies/{id}/students/{studentId}` with optional `custom_amount`. They expose policy `name`, `policy_type`, `amount`, `description`, `teacher_id`, and assignment `id`, `student_id`, `fee_policy_id`, `assigned_at`, `custom_amount`, `is_active`. |
| `payment.record` with `studentId`, `chargeId`, `amount`, `reference`, `method` | `POST /payments/` with `student_id`, `amount`, `reference`, `payment_method`, and optional `status` (defaults to `PAID`) | This covers receipt recording. Creating the allocation, preventing duplicate references and validating the charge balance are gaps. Core blocks payment writes for archived students. `GET /payments/?student_id=…` lists receipts and `GET /payments/{id}` reads one. |
| Pending payment confirmation, a core-only operation | `PATCH /payments/{id}` with `{"status":"PAID"}` or an empty body | Sets `paid_at` on confirmation and returns the same recorded timestamp on replay. Cancelled payments and archived students give 409. The recorded actor stays the original creator. |
| `payment.adjust` with `paymentId`, `type`, `amount`, `reason` | No endpoint | A future API needs transactional balance and allocation updates for refunds and voids. |

## Content, grades and other workspace data

| Workspace data and fields | Core counterpart |
|---|---|
| Materials `id`, bilingual `title/subtitle`, `pages`, `type`, `date`, `cover`, `source`, `bytes`, `storage`, `status`, `failure`, `subject`, `grade`, `topic`, `citationType`, `createdAt` | No material or storage record. |
| Jobs `id`, `kind`, `status`, `source`, `request`, `createdAt`, `completedAt`, `createdBy`, `failure` and upstream job data | No job record. RAG jobs are handled by the separate AI API. |
| Drafts `id`, `kind`, `status`, `createdAt`, `createdBy`, review metadata and provenance, with exam questions and citations, lesson sections, essay rubrics or automation content | No draft record. Core `Exam` is the scheduled assessment metadata and has no questions, review or provenance fields. Core `HomeworkAssignment` is an assignment tied to a group and has no lesson or draft content. |
| Workflows `id`, `enabled`, `delivery`, `scheduling` | No workflow record. |
| Automation runs `id`, `workflowId`, `eventKey`, `sessionId`, `startedAt`, `completedAt`, `status`, `failure`, `createdBy`, `mode`, `draftIds` and delivery status | No run or delivery record. Attendance can be input to automation. |
| Audit `id`, `command`, `actorId`, `at`, `targetId`, `reason` | No audit stream. |
| Workspace metadata `schemaVersion`, `revision`, `updatedAt`, `idempotency`, `legacy` | No workspace metadata. Individual database records have their own fields, and Alembic tracks database structure separately. |

Workspace commands `content.material`, `content.material.retry`, `content.generate`, `content.exam.edit`, `content.exam.review`, `content.lesson`, `content.essay`, `content.essay.override`, and the server-side `content.rag.start`, `content.rag.complete`, and `content.rag.fail` have no core routes. The same applies to `automation.configure`, `automation.run`, `automation.edit`, `automation.review`, `automation.approve`, and delivery operations. Exam and homework grades in core are separate from these commands.

Core exposes `POST /exams/groups/{groupId}`, `GET /exams/?group_id=…`, and `PUT /exams/{id}` for `title`, `exam_type`, `exam_date`, `total_marks`, `id`, and `study_group_id`. Homework uses the same route pattern under `/homework` for `title`, `description`, `due_date`, `assigned_at`, `max_marks`, `is_active`, `id`, and `study_group_id`. Grades use `POST /grades/`, `GET /grades/?student_id=…` and `PUT /grades/{id}`, with `id`, `student_id`, exactly one of `exam_id` or `homework_id`, `marks_obtained`, optional `homework_status` for homework and optional `note`. Existing grades establish the floor for any new assessment maximum. The workspace has no grade collection and essay feedback stays in its drafts.

`GET /dashboard/teacher` and `GET /admin/teachers/dashboards` expose active student and group counts, total paid receipts and attendance counts by status. Workspace reports also depend on dated enrollment, charge balances, allocations and adjustments. Those reports need their source records even if core dashboard totals are displayed.

## Options for Mina

1. Keep the JSON workspace authoritative for all commands. Use core through a separately authenticated staff workflow while validating ownership, ID crosswalks, roster codes and bilingual fields against representative data.
2. Move roster and attendance first after agreeing on center roles, dated enrollment, session duration, archive behavior and correction history. Introduce stable UUID crosswalks and validate the rebuilt projection before switching writes.
3. Move finances only after adding charges, allocations and adjustments to a transactional ledger. Add persistent actor-scoped idempotency, revision checks and audit events wherever core eventually owns workspace commands. Keep AI and automation data under their current services until their own storage and delivery contracts are agreed.
