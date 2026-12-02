// /api/automation/* routes: guardian Telegram alerts and graded Telegram homework.
// They forward to the Python automation API (src/backend/api/v1/automation_endpoints.py)
// with the operator token, which never reaches the browser. Only whitelisted fields
// come back: no Telegram chat or user IDs, message text or raw upstream bodies.
//
// Student join key: the Python roster (EDUWISE_AUTOMATION_CONFIG) is keyed by its own
// `student_id`. A workspace student maps to the roster entry keyed by the student's
// code exactly as saved in the workspace (for example "EF-1001"). A code that is not a
// valid roster ID falls back to the workspace student ID. See rosterStudentId().
import { callAi as defaultCallAi } from '../lib/aiClient.mjs';
import { studentSnapshot } from '../lib/studentSnapshot.mjs';
import { attendanceSummary } from '../../src/domain/reports.js';
import { can, eligible, requireRule } from '../../src/domain/workspace.js';

const WORKSPACE_KEY = /^[\w-]{1,100}$/; // the Idempotency-Key rule of /api/workspace/commands
const ROSTER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/; // Python `Identifier` (student and event IDs)
const EVENT_ID = /^[A-Za-z0-9][\w-]{0,79}$/; // keys this route accepts; also safe as a path segment
const STUDENT_ID = /^[\w-]{1,100}$/;
const LIMIT = /^\d{1,2}$/;
const CURSOR = /^[1-9]\d{0,18}$/;
const MAX_CURSOR = 2n ** 63n - 1n;
const SQLITE_UTC = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})Z?$/;

/** Delivery states the alert API reports, passed through by name. Anything else becomes `unknown`. */
export const ALERT_STATUSES = Object.freeze([
  'accepted', // n8n acknowledged the event; it will claim and send it
  'pending', // recorded, waiting for n8n to claim it
  'sending', // claimed by n8n, Telegram delivery in progress
  'telegram_accepted', // Telegram accepted the guardian message
  'delivery_unknown', // n8n could not confirm whether Telegram delivered it
  'cancelled', // the guardian link changed before sending; nothing was sent
  'dispatch_unconfirmed', // n8n did not acknowledge; retrying with the same key is safe
  'no_guardian_link', // follow-up was needed but no verified guardian chat exists; nothing was sent
]);
const HOMEWORK_STATUSES = new Set(['provisional', 'needs_review']);
const FEEDBACK_STATUSES = new Set(['pending', 'telegram_accepted', 'delivery_unknown']);
const QUESTION_STATUSES = new Set(['scored', 'unanswered', 'unreadable']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const alertStatus = value => (ALERT_STATUSES.includes(value) ? value : 'unknown');

function isoInstant(value) {
  const match = typeof value === 'string' && value.match(SQLITE_UTC);
  const iso = match && `${match[1]}T${match[2]}Z`;
  return iso && !Number.isNaN(Date.parse(iso)) ? iso : null;
}

/**
 * The roster `student_id` of a workspace student: its code, or its ID when the code is
 * not a valid roster ID (for example a code with spaces or Arabic letters). Null if neither is.
 */
export function rosterStudentId(student) {
  return [student.code, student.id].find(value => typeof value === 'string' && ROSTER_ID.test(value)) ?? null;
}

function visibleStudent(data, studentId) {
  // Workspace data is projected per role, so a teacher only finds students in their groups.
  const student = data.students.find(s => s.id === studentId);
  requireRule(student, 'NOT_FOUND');
  return student;
}

function recordedAbsences(data, studentId) {
  // The model snapshot caps absences at its training range; guardians are told the real count.
  const sessionIds = new Set(data.sessions.filter(s => eligible(data, studentId, s)).map(s => s.id));
  return attendanceSummary(data.attendance.filter(a => a.studentId === studentId && sessionIds.has(a.sessionId))).absent;
}

async function triggerAlert({ request, user, workspace, readBody }, upstream) {
  requireRule(can(user.role, 'automation.write'), 'FORBIDDEN');
  const key = request.headers['idempotency-key'];
  // The key becomes the alert's event ID upstream, so it must also be a roster-style ID.
  requireRule(typeof key === 'string' && WORKSPACE_KEY.test(key) && EVENT_ID.test(key));
  const { studentId, draftId = null } = await readBody(request);
  requireRule(typeof studentId === 'string' && STUDENT_ID.test(studentId));
  requireRule(draftId === null || (typeof draftId === 'string' && draftId.length <= 200));

  const { data } = await workspace.read(user);
  const student = visibleStudent(data, studentId);
  requireRule(student.status === 'active', 'ARCHIVED');
  if (draftId !== null) {
    const draft = data.drafts.find(d => d.id === draftId);
    requireRule(draft, 'NOT_FOUND');
    requireRule(draft.kind === 'automation' && draft.studentId === student.id);
    requireRule(draft.status === 'approved', 'REVIEW_REQUIRED');
  }
  const rosterId = rosterStudentId(student);
  requireRule(rosterId);
  // Features come only from saved workspace records, never from the request body.
  const snapshot = studentSnapshot(data, student.id);
  requireRule(snapshot.attendance_rate !== undefined, 'NO_EVIDENCE');
  const result = await upstream('/api/v1/alerts/trigger-risk-eval', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: {
      student_id: rosterId,
      missed_sessions_count: Math.min(recordedAbsences(data, student.id), 1000),
      student_features: { ...snapshot, student_id: rosterId },
    },
  });

  const dispatch = isObject(result?.dispatch_result) ? result.dispatch_result : null;
  const shouldAlert = result?.should_alert === true;
  const probability = finite(result?.risk_result?.risk_probability);
  const missed = result?.missed_sessions_count;
  return {
    studentId: student.id,
    shouldAlert,
    isAtRisk: typeof result?.is_at_risk === 'boolean' ? result.is_at_risk : null,
    riskProbability: probability !== null && probability >= 0 && probability <= 1 ? probability : null,
    missedSessions: Number.isSafeInteger(missed) && missed >= 0 ? missed : null,
    delivery: {
      // No dispatch result means the evaluation found no reason to contact the guardian.
      status: dispatch ? alertStatus(dispatch.status) : shouldAlert ? 'unknown' : 'not_needed',
      eventId: typeof dispatch?.event_id === 'string' && EVENT_ID.test(dispatch.event_id) ? dispatch.event_id : null,
    },
  };
}

async function readAlert({ user, workspace }, upstream, eventId) {
  requireRule(can(user.role, 'automation.write'), 'FORBIDDEN');
  requireRule(EVENT_ID.test(eventId));
  const [event, { data }] = await Promise.all([upstream(`/api/v1/alerts/events/${eventId}`), workspace.read(user)]);
  // Only events about a student this account can see; others look missing.
  const student = typeof event?.student_id === 'string' && data.students.find(s => rosterStudentId(s) === event.student_id);
  requireRule(student, 'NOT_FOUND');
  return { eventId, studentId: student.id, status: alertStatus(event.status), updatedAt: isoInstant(event.updated_at) };
}

function homeworkItem(item) {
  if (!isObject(item) || !Number.isSafeInteger(item.seq) || item.seq < 1) return null;
  return {
    // The upstream submission ID embeds the student's Telegram user ID; the row sequence does not.
    id: String(item.seq),
    assignmentCode: text(item.assignment_code, 48),
    status: HOMEWORK_STATUSES.has(item.status) ? item.status : 'unknown',
    score: finite(item.score),
    maxScore: finite(item.max_score),
    percentage: finite(item.percentage),
    passed: typeof item.passed === 'boolean' ? item.passed : null,
    feedbackAr: text(item.feedback_ar, 700),
    feedbackDelivery: FEEDBACK_STATUSES.has(item.feedback_status) ? item.feedback_status : 'unknown',
    gradedAt: isoInstant(item.created_at),
    model: text(item.model, 80),
    questions: (Array.isArray(item.questions) ? item.questions : []).filter(isObject).slice(0, 20).map(question => ({
      questionId: text(question.question_id, 80),
      status: QUESTION_STATUSES.has(question.status) ? question.status : 'unknown',
      earnedScore: finite(question.earned_score),
      maxScore: finite(question.max_score),
      studentAnswer: text(question.student_answer, 700),
      explanationAr: text(question.explanation_ar, 700),
    })),
  };
}

async function studentHomework({ url, user, workspace }, upstream, studentId) {
  requireRule(can(user.role, 'students'), 'FORBIDDEN');
  requireRule(STUDENT_ID.test(studentId));
  const limit = url.searchParams.get('limit') ?? '20';
  requireRule(LIMIT.test(limit) && Number(limit) >= 1 && Number(limit) <= 50);
  const before = url.searchParams.get('before');
  requireRule(before === null || (CURSOR.test(before) && BigInt(before) <= MAX_CURSOR));

  const { data } = await workspace.read(user);
  const rosterId = rosterStudentId(visibleStudent(data, studentId));
  requireRule(rosterId);
  const query = new URLSearchParams({ limit: String(Number(limit)), ...(before !== null && { before }) });
  const page = await upstream(`/api/v1/homework/students/${encodeURIComponent(rosterId)}/submissions?${query}`);
  const next = page?.next_before;
  return {
    studentId,
    items: (Array.isArray(page?.items) ? page.items : []).slice(0, 50).map(homeworkItem).filter(Boolean),
    nextBefore: Number.isSafeInteger(next) && next > 0 ? String(next) : null,
  };
}

/**
 * @param {{ callAi?: typeof defaultCallAi, operatorToken?: () => string | undefined }} [options]
 *   Inject `callAi` in tests; the token is read per request from EDUWISE_AUTOMATION_OPERATOR_TOKEN.
 * @returns {(ctx: object) => Promise<false | void>} A route module `handle` (see README.md here).
 */
export function createAutomationRoutes({ callAi = defaultCallAi, operatorToken = () => process.env.EDUWISE_AUTOMATION_OPERATOR_TOKEN } = {}) {
  const upstream = (path, options = {}) => callAi(path, { ...options, token: operatorToken() });
  return async function handle(ctx) {
    const { request: { method }, url: { pathname }, response, send } = ctx;
    if (pathname === '/api/automation/alerts/trigger') {
      return method === 'POST' ? send(response, 200, await triggerAlert(ctx, upstream)) : false;
    }
    const alert = pathname.match(/^\/api\/automation\/alerts\/([^/]+)$/);
    if (alert && method === 'GET') return send(response, 200, await readAlert(ctx, upstream, alert[1]));
    const homework = pathname.match(/^\/api\/automation\/homework\/([^/]+)$/);
    if (homework && method === 'GET') return send(response, 200, await studentHomework(ctx, upstream, homework[1]));
    return false;
  };
}

export const handle = createAutomationRoutes();
