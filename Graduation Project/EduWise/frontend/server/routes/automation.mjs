// /api/automation/* routes: guardian Telegram alerts and graded Telegram homework.
// They forward to the Python automation API (src/backend/api/v1/automation_endpoints.py)
// with the operator token, which never reaches the browser. Only whitelisted fields
// come back: no Telegram chat or user IDs, message text or raw upstream bodies.
//
// Student join key: the Python roster (EDUWISE_AUTOMATION_CONFIG) is keyed by its own
// `student_id`. A workspace student maps to the roster entry keyed by the student's
// code exactly as saved in the workspace (for example "EF-1001").
import { randomUUID } from 'node:crypto';
import { callAi as defaultCallAi } from '../lib/aiClient.mjs';
import { studentSnapshot } from '../lib/studentSnapshot.mjs';
import { attendanceSummary } from '../../src/domain/reports.js';
import { can, eligible, requireRule } from '../../src/domain/workspace.js';

const ROSTER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/; // Python `Identifier` (student and event IDs)
const EVENT_ID = /^[A-Za-z0-9][\w-]{0,79}$/; // keys this route accepts; also safe as a path segment
const ALERT_KEY_PREFIX = 'alert-';
const STUDENT_ID = /^[\w-]{1,100}$/;
const LIMIT = /^\d{1,2}$/;
const CURSOR = /^[1-9]\d{0,18}$/;
const MAX_CURSOR = 2n ** 63n - 1n;
const SQLITE_UTC = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})Z?$/;

const EVENT_STATES = new Set(['accepted', 'pending', 'sending', 'telegram_accepted', 'delivery_unknown', 'cancelled', 'dispatch_unconfirmed']);
const RETRYABLE = new Set(['dispatching', 'dispatch_unconfirmed', 'pending']);
const SETTLED = new Set(['telegram_accepted', 'delivery_unknown', 'cancelled']);
const HOMEWORK_STATUSES = new Set(['provisional', 'needs_review']);
const FEEDBACK_STATUSES = new Set(['pending', 'telegram_accepted', 'delivery_unknown']);
const QUESTION_STATUSES = new Set(['scored', 'unanswered', 'unreadable']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function isoInstant(value) {
  const match = typeof value === 'string' && value.match(SQLITE_UTC);
  const iso = match && `${match[1]}T${match[2]}Z`;
  return iso && !Number.isNaN(Date.parse(iso)) ? iso : null;
}

export function rosterStudentId(student) {
  return typeof student.code === 'string' && ROSTER_ID.test(student.code) ? student.code : null;
}

function visibleStudent(data, studentId) {
  // Workspace data is projected per role, so a teacher only finds students in their groups.
  const student = data.students.find(s => s.id === studentId);
  requireRule(student, 'NOT_FOUND');
  return student;
}

function approvedDraft(data, draftId) {
  const draft = data.drafts.find(d => d.id === draftId && d.kind === 'automation' && d.studentId);
  requireRule(draft, 'NOT_FOUND');
  requireRule(draft.status === 'approved', 'REVIEW_REQUIRED');
  return draft;
}

function publicDelivery({ status, eventId, updatedAt }) {
  return { status, eventId, updatedAt };
}

async function recordDelivery({ workspace, user }, data, draftId, { status, eventId, rosterId }) {
  const input = { draftId, status, eventId, rosterId };
  const idempotencyKey = randomUUID();
  for (let attempt = 0; ; attempt++) {
    const draft = approvedDraft(data, draftId);
    const saved = draft.alertDelivery;
    if (saved?.status === status && saved.eventId === eventId && saved.rosterId === rosterId) return saved;
    try {
      const written = await workspace.execute(user, 'automation.alert.record', input, {
        expectedRevision: data.revision, idempotencyKey, serverOnly: true,
      });
      return approvedDraft(written.data, draftId).alertDelivery;
    } catch (error) {
      if (error.code !== 'CONFLICT' || attempt === 3) throw error;
      ({ data } = await workspace.read(user));
    }
  }
}

async function findEvent(upstream, eventId, rosterId) {
  let event;
  try {
    event = await upstream(`/api/v1/alerts/events/${eventId}`, { timeoutMs: 8000 });
  } catch (error) {
    if (error.code === 'NOT_FOUND') return null;
    throw error;
  }
  requireRule(event?.event_id === eventId && event.student_id === rosterId, 'NOT_FOUND');
  requireRule(EVENT_STATES.has(event.status), 'AI_UNAVAILABLE');
  return event;
}

async function saveEvent(ctx, data, draft, event, rosterId) {
  const saved = draft.alertDelivery;
  // SQLite can still say pending after n8n has acknowledged receipt or its receipt is uncertain.
  if (event.status === 'pending' && saved?.eventId === event.event_id && ['accepted', 'dispatch_unconfirmed', 'dispatching'].includes(saved.status)) return saved;
  return recordDelivery(ctx, data, draft.id, { status: event.status, eventId: event.event_id, rosterId });
}

async function retryEvent(upstream, eventId, rosterId) {
  const reply = await upstream(`/api/v1/alerts/events/${eventId}/retry`, { method: 'POST', body: { student_id: rosterId } });
  requireRule(reply?.event_id === eventId && EVENT_STATES.has(reply.status), 'AI_UNAVAILABLE');
  return { ...reply, student_id: rosterId };
}

function recordedAbsences(data, studentId) {
  // The model snapshot caps absences at its training range; guardians are told the real count.
  const sessionIds = new Set(data.sessions.filter(s => eligible(data, studentId, s)).map(s => s.id));
  return attendanceSummary(data.attendance.filter(a => a.studentId === studentId && sessionIds.has(a.sessionId))).absent;
}

async function triggerAlert(ctx, upstream) {
  const { request, user, workspace, readBody } = ctx;
  requireRule(can(user.role, 'automation.write', user), 'FORBIDDEN');
  const key = request.headers['idempotency-key'];
  requireRule(typeof key === 'string' && EVENT_ID.test(key));
  const { studentId, draftId } = await readBody(request);
  requireRule(typeof studentId === 'string' && STUDENT_ID.test(studentId));
  requireRule(typeof draftId === 'string' && draftId && key === ALERT_KEY_PREFIX + draftId);

  const { data } = await workspace.read(user);
  const student = visibleStudent(data, studentId);
  requireRule(student.status === 'active', 'ARCHIVED');
  const draft = approvedDraft(data, draftId);
  requireRule(draft.studentId === student.id);
  const prior = draft.alertDelivery;
  const reply = (delivery, evaluation = {}) => ({ studentId, ...evaluation, delivery: publicDelivery(delivery) });
  if (prior?.eventId && SETTLED.has(prior.status)) return reply(prior);

  const rosterId = rosterStudentId(student);
  requireRule(!prior || prior.rosterId === rosterId, 'AUTOMATION_ROSTER_CHANGED');
  requireRule(rosterId, 'AUTOMATION_ROSTER_CODE');
  const snapshot = studentSnapshot(data, student.id);
  if (!prior?.eventId) requireRule(snapshot.attendance_rate !== undefined, 'NO_EVIDENCE');

  // Recover the event first. A timeout can leave an upstream reservation without a recorded result.
  let event = await findEvent(upstream, key, rosterId);
  if (event) {
    if (event.status === 'pending' && RETRYABLE.has(prior?.status)) event = await retryEvent(upstream, key, rosterId);
    return reply(await saveEvent(ctx, data, draft, event, rosterId));
  }
  if (prior?.eventId && prior.status !== 'dispatching') return reply(prior);

  requireRule(snapshot.attendance_rate !== undefined, 'NO_EVIDENCE');
  const started = await recordDelivery(ctx, data, draftId, { status: 'dispatching', eventId: key, rosterId });
  requireRule(started.rosterId === rosterId, 'AUTOMATION_ROSTER_CHANGED');
  if (started.status !== 'dispatching') return reply(started);

  let result;
  try {
    const studentPhone = String(student.phone || '').trim();
    const guardianPhone = String(student.guardianPhone || '').trim();
    const guardianName = String(student.guardianName || '').trim();
    const studentName = String(student.nameAr || student.nameEn || '').trim();
    const body = {
      student_id: rosterId,
      missed_sessions_count: Math.min(recordedAbsences(data, student.id), 1000),
      student_features: { ...snapshot, student_id: rosterId },
    };
    if (studentPhone.length >= 5 && studentPhone.length <= 32) body.student_phone = studentPhone;
    if (guardianPhone.length >= 5 && guardianPhone.length <= 32) body.guardian_phone = guardianPhone;
    if (studentPhone || guardianPhone || guardianName || rosterId !== 'EF-1001') {
      if (studentName) body.student_name = studentName.slice(0, 120);
      if (guardianName) body.guardian_name = guardianName.slice(0, 120);
    }
    result = await upstream('/api/v1/alerts/trigger-risk-eval', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body,
    });
  } catch (error) {
    if (error.code !== 'CONFLICT') throw error;
    event = await findEvent(upstream, key, rosterId);
    if (!event) throw error;
    return reply(await saveEvent(ctx, data, draft, event, rosterId));
  }

  requireRule(result?.student_id === rosterId && typeof result.should_alert === 'boolean', 'AI_UNAVAILABLE');
  const dispatch = result.dispatch_result;
  let status, eventId;
  if ((!result.should_alert && dispatch === null) || (result.should_alert && dispatch?.status === 'no_guardian_link' && dispatch.event_id == null)) {
    status = result.should_alert ? 'no_guardian_link' : 'not_needed';
    eventId = null;
  } else {
    requireRule(result.should_alert && dispatch?.event_id === key && EVENT_STATES.has(dispatch.status), 'AI_UNAVAILABLE');
    status = dispatch.status;
    eventId = key;
  }
  const probability = finite(result.risk_result?.risk_probability);
  const missed = result.missed_sessions_count;
  const recorded = await recordDelivery(ctx, data, draftId, { status, eventId, rosterId });
  return reply(recorded, {
    shouldAlert: result.should_alert,
    isAtRisk: typeof result.is_at_risk === 'boolean' ? result.is_at_risk : null,
    riskProbability: probability !== null && probability >= 0 && probability <= 1 ? probability : null,
    missedSessions: Number.isSafeInteger(missed) && missed >= 0 ? missed : null,
  });
}

async function readAlert(ctx, upstream, eventId) {
  const { user, workspace } = ctx;
  requireRule(can(user.role, 'automation.write', user), 'FORBIDDEN');
  requireRule(EVENT_ID.test(eventId));
  requireRule(eventId.startsWith(ALERT_KEY_PREFIX), 'NOT_FOUND');
  const { data } = await workspace.read(user);
  const draft = approvedDraft(data, eventId.slice(ALERT_KEY_PREFIX.length));
  const student = visibleStudent(data, draft.studentId);
  const saved = draft.alertDelivery;
  if (SETTLED.has(saved?.status)) return { studentId: student.id, ...publicDelivery(saved) };
  const rosterId = saved?.rosterId ?? rosterStudentId(student);
  requireRule(rosterId, 'AUTOMATION_ROSTER_CODE');
  const event = await findEvent(upstream, eventId, rosterId);
  const delivery = event ? await saveEvent(ctx, data, draft, event, rosterId) : saved;
  requireRule(delivery, 'NOT_FOUND');
  return { studentId: student.id, ...publicDelivery(delivery) };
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
  requireRule(can(user.role, 'students', user), 'FORBIDDEN');
  requireRule(STUDENT_ID.test(studentId));
  const limit = url.searchParams.get('limit') ?? '20';
  requireRule(LIMIT.test(limit) && Number(limit) >= 1 && Number(limit) <= 50);
  const before = url.searchParams.get('before');
  requireRule(before === null || (CURSOR.test(before) && BigInt(before) <= MAX_CURSOR));

  const { data } = await workspace.read(user);
  const rosterId = rosterStudentId(visibleStudent(data, studentId));
  requireRule(rosterId, 'AUTOMATION_ROSTER_CODE');
  const query = new URLSearchParams({ limit: String(Number(limit)), ...(before !== null && { before }) });
  const page = await upstream(`/api/v1/homework/students/${encodeURIComponent(rosterId)}/submissions?${query}`);
  requireRule(page?.student_id === rosterId && Array.isArray(page.items), 'AI_UNAVAILABLE');
  const next = page?.next_before;
  return {
    studentId,
    items: page.items.filter(item => item?.student_id === rosterId).slice(0, Number(limit)).map(homeworkItem).filter(Boolean),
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
