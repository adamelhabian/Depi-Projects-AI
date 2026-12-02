import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callAi } from '../server/lib/aiClient.mjs';
import { createHandler } from '../server/http.mjs';
import { createAutomationRoutes, rosterStudentId } from '../server/routes/automation.mjs';
import { workspaceResponse } from '../server/workspace.mjs';
import { alertKeyForDraft, automationErrorText, pollAlertStatus } from '../src/data/automationApi.js';
import { applyContent } from '../src/domain/content.js';
import { applyOperation, createWorkspace, DomainError, requireRule } from '../src/domain/workspace.js';

// No test reaches a real API, n8n or Telegram: upstream calls go to fakes.
const NOW = '2026-03-01T10:00:00.000Z';
const users = Object.fromEntries(['admin', 'teacher', 'secretary'].map(role => [role, { id: `user-${role}`, role }]));

function workspaceState() {
  let state = createWorkspace(NOW);
  let n = 0;
  const as = role => ({ role, actorId: `user-${role}`, id: `cmd-${++n}`, now: NOW });
  // Ten past group-1 sessions; student-1 (EF-1001, group-1) attended only the first.
  state.sessions.push(...Array.from({ length: 10 }, (_, i) => ({
    id: `past-${i}`, groupId: 'group-1', date: `2026-02-${String(i + 1).padStart(2, '0')}`, startTime: '16:00', title: ['Past', 'سابقة'], status: 'scheduled',
  })));
  for (let i = 0; i < 10; i++) state = applyOperation(state, 'attendance.record', { sessionId: `past-${i}`, studentId: 'student-1', status: i ? 'absent' : 'present' }, as('teacher'));
  state = applyContent(state, 'automation.configure', { workflowId: 'absence', enabled: true }, as('teacher'));
  for (const sessionId of ['past-1', 'past-2']) state = applyContent(state, 'automation.run', { workflowId: 'absence', sessionId }, as('teacher'));
  const [unapproved, approved] = state.drafts;
  for (const command of ['automation.review', 'automation.approve']) state = applyContent(state, command, { draftId: approved.id }, as('teacher'));
  state = applyOperation(state, 'attendance.record', { sessionId: 'session-3', studentId: 'student-3', status: 'absent' }, as('admin'));
  state = applyOperation(state, 'student.archive', { studentId: 'student-7', reason: 'Moved away' }, as('admin'));
  state.students.find(s => s.id === 'student-10').code = 'كود 10'; // not a roster ID: falls back to the workspace ID
  return { state, approved: approved.id, unapproved: unapproved.id };
}

function fakeAi(reply = {}) {
  const calls = [];
  return {
    calls,
    callAi: async (path, options) => {
      calls.push({ path, ...options });
      return typeof reply === 'function' ? reply(path, options) : structuredClone(reply);
    },
  };
}

async function call(handle, state, { user = users.teacher, method = 'GET', path, headers = {}, body = {} }) {
  const url = new URL(path, 'http://localhost');
  const sent = {};
  const handled = await handle({
    request: { method, headers }, response: {}, route: `${method} ${url.pathname}`, url, user,
    workspace: { read: async reader => workspaceResponse(state, reader) },
    readBody: async () => structuredClone(body),
    send: (_response, status, payload) => Object.assign(sent, { status, body: payload }),
    requireRule, DomainError,
  });
  return { handled, ...sent };
}

const trigger = (handle, state, { key = 'alert-key-1', body = { studentId: 'student-1' }, ...rest } = {}) => call(handle, state, {
  method: 'POST', path: '/api/automation/alerts/trigger', headers: key === null ? {} : { 'idempotency-key': key }, body, ...rest,
});

const routes = ai => createAutomationRoutes({ callAi: ai.callAi, operatorToken: () => 'test-operator' });
const accepted = { should_alert: true, is_at_risk: true, missed_sessions_count: 9, risk_result: { risk_probability: 0.81 }, dispatch_result: { status: 'accepted', event_id: 'alert-key-1' } };

test('roster join key is the workspace code, falling back to the workspace ID', () => {
  assert.equal(rosterStudentId({ id: 'student-1', code: 'EF-1001' }), 'EF-1001');
  assert.equal(rosterStudentId({ id: 'student-1', code: 'EF 1001' }), 'student-1');
  assert.equal(rosterStudentId({ id: 'student-1', code: 'كود' }), 'student-1');
  assert.equal(rosterStudentId({ id: 'x'.repeat(81), code: '' }), null);
});

test('alerts need automation.write; homework needs student access', async () => {
  const { state } = workspaceState();
  const ai = fakeAi(accepted), handle = routes(ai);
  await assert.rejects(trigger(handle, state, { user: users.secretary }), { code: 'FORBIDDEN' });
  await assert.rejects(call(handle, state, { user: users.secretary, path: '/api/automation/alerts/alert-key-1' }), { code: 'FORBIDDEN' });
  assert.equal(ai.calls.length, 0);

  assert.equal((await trigger(handle, state, { user: users.teacher })).status, 200);
  assert.equal((await trigger(handle, state, { user: users.admin })).status, 200);
  const secretary = fakeAi({ items: [], next_before: null });
  assert.deepEqual((await call(routes(secretary), state, { user: users.secretary, path: '/api/automation/homework/student-1' })).body,
    { studentId: 'student-1', items: [], nextBefore: null });
});

test('the Idempotency-Key header is required, validated and forwarded unchanged', async () => {
  const { state } = workspaceState();
  const ai = fakeAi(accepted), handle = routes(ai);
  for (const key of [null, '', 'has space', 'k'.repeat(101), '_starts-with-underscore', 'k'.repeat(81), 'dots.are.not.allowed']) {
    await assert.rejects(trigger(handle, state, { key }), { code: 'VALIDATION' }, String(key));
  }
  assert.equal(ai.calls.length, 0);

  const key = alertKeyForDraft('8f14e45f-ceea-467f-a0e6-0b5d2b6b9c1e-draft-0');
  await trigger(handle, state, { key });
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].headers['Idempotency-Key'], key);
  assert.equal(ai.calls[0].token, 'test-operator');
  assert.equal(ai.calls[0].method, 'POST');
  assert.equal(ai.calls[0].path, '/api/v1/alerts/trigger-risk-eval');
});

test('the alert payload is built server-side from saved attendance only', async () => {
  const { state } = workspaceState();
  const ai = fakeAi(accepted), handle = routes(ai);
  await trigger(handle, state, { body: {
    studentId: 'student-1', missed_sessions_count: 0, telegram_chat_id: '999',
    student_features: { attendance_rate: 1, midterm_score: 100 },
  } });
  assert.deepEqual(ai.calls[0].body, {
    student_id: 'EF-1001',
    missed_sessions_count: 9, // the real count; the model features stay within its 0-8 range
    student_features: { student_id: 'EF-1001', group_id: 'group-1', attendance_rate: 0.1, missed_sessions_count: 8 },
  });
});

test('alerts are limited to visible, active students with evidence and an approved draft of theirs', async () => {
  const { state, approved, unapproved } = workspaceState();
  const ai = fakeAi(accepted), handle = routes(ai);
  const rejects = (options, code) => assert.rejects(trigger(handle, state, options), { code });

  await rejects({ body: { studentId: 'student-3' } }, 'NOT_FOUND'); // group-3 is not the teacher's
  await rejects({ body: { studentId: 'nobody' } }, 'NOT_FOUND');
  await rejects({ body: { studentId: 'student-7' }, user: users.admin }, 'ARCHIVED');
  await rejects({ body: { studentId: 'student-4' } }, 'NO_EVIDENCE'); // enrolled, nothing recorded
  await rejects({ body: { studentId: 'student-1', draftId: unapproved } }, 'REVIEW_REQUIRED');
  await rejects({ body: { studentId: 'student-4', draftId: approved } }, 'VALIDATION');
  await rejects({ body: { studentId: 'student-1', draftId: 'missing' } }, 'NOT_FOUND');
  await rejects({ body: { studentId: 42 } }, 'VALIDATION');
  await rejects({ body: { studentId: 'student-1', draftId: 7 } }, 'VALIDATION');
  assert.equal(ai.calls.length, 0);

  assert.equal((await trigger(handle, state, { body: { studentId: 'student-1', draftId: approved } })).status, 200);
  assert.equal((await trigger(handle, state, { body: { studentId: 'student-3' }, user: users.admin })).status, 200);
  assert.equal(ai.calls[1].body.student_id, 'EF-1003');
});

test('alert results expose only whitelisted fields and known delivery states', async () => {
  const { state } = workspaceState();
  const upstream = {
    student_id: 'EF-1001', should_alert: true, is_at_risk: true, missed_sessions_count: 9,
    risk_result: { risk_probability: 0.81, explanation: { top_risk_factors: [{ label_ar: 'الحضور' }] }, model_version: 'v9' },
    dispatch_result: { status: 'accepted', event_id: 'alert-key-1', telegram_chat_id: '987654321', message: 'مرحباً', execution: 'internal' },
  };
  const { body } = await trigger(routes(fakeAi(upstream)), state);
  assert.deepEqual(body, {
    studentId: 'student-1', shouldAlert: true, isAtRisk: true, riskProbability: 0.81, missedSessions: 9,
    delivery: { status: 'accepted', eventId: 'alert-key-1' },
  });
  assert.ok(!JSON.stringify(body).includes('987654321'));

  const outcome = async reply => (await trigger(routes(fakeAi(reply)), state)).body.delivery;
  assert.deepEqual(await outcome({ ...upstream, dispatch_result: { status: 'no_guardian_link' } }), { status: 'no_guardian_link', eventId: null });
  assert.deepEqual(await outcome({ ...upstream, dispatch_result: { status: 'dispatch_unconfirmed', event_id: 'alert-key-1' } }), { status: 'dispatch_unconfirmed', eventId: 'alert-key-1' });
  assert.deepEqual(await outcome({ ...upstream, dispatch_result: { status: 'telegram_accepted', event_id: 'alert-key-1' } }), { status: 'telegram_accepted', eventId: 'alert-key-1' });
  assert.deepEqual(await outcome({ ...upstream, should_alert: false, dispatch_result: null }), { status: 'not_needed', eventId: null });
  assert.deepEqual(await outcome({ ...upstream, dispatch_result: { status: '<b>new</b>', event_id: '../x' } }), { status: 'unknown', eventId: null });
  const noisy = (await trigger(routes(fakeAi({ ...upstream, is_at_risk: 1, risk_result: { risk_probability: 7 }, missed_sessions_count: -1 })), state)).body;
  assert.deepEqual([noisy.isAtRisk, noisy.riskProbability, noisy.missedSessions], [null, null, null]);
});

test('alert status is validated, scoped to visible students and stripped of Telegram data', async () => {
  const { state } = workspaceState();
  const event = { event_id: 'alert-key-1', student_id: 'EF-1001', status: 'telegram_accepted', telegram_message_id: 42, updated_at: '2026-03-01 10:00:05', payload: '{"telegram_chat_id":"123"}' };
  const ai = fakeAi(event), handle = routes(ai);
  const read = (eventId, user) => call(handle, state, { user, path: `/api/automation/alerts/${eventId}` });

  assert.deepEqual((await read('alert-key-1')).body, { eventId: 'alert-key-1', studentId: 'student-1', status: 'telegram_accepted', updatedAt: '2026-03-01T10:00:05Z' });
  assert.deepEqual(ai.calls.map(c => [c.path, c.method, c.token]), [['/api/v1/alerts/events/alert-key-1', undefined, 'test-operator']]);
  for (const bad of ['bad%20id', '_x', '-x', 'a.b', 'a%2F..', 'x'.repeat(81)]) await assert.rejects(read(bad), { code: 'VALIDATION' }, bad);
  assert.equal(ai.calls.length, 1);

  const other = routes(fakeAi({ ...event, student_id: 'EF-1003' }));
  await assert.rejects(call(other, state, { path: '/api/automation/alerts/alert-key-1' }), { code: 'NOT_FOUND' });
  assert.equal((await call(other, state, { user: users.admin, path: '/api/automation/alerts/alert-key-1' })).body.studentId, 'student-3');
  const odd = await call(routes(fakeAi({ ...event, status: 'hacked', updated_at: 'yesterday' })), state, { path: '/api/automation/alerts/alert-key-1' });
  assert.deepEqual([odd.body.status, odd.body.updatedAt], ['unknown', null]);
});

test('homework pages forward the cursor and return only the fields the profile shows', async () => {
  const { state } = workspaceState();
  const submission = {
    seq: 17, submission_id: 'telegram:222333:15', student_id: 'EF-1001', assignment_code: 'HW-01', rubric_version: 'v1', model: 'gemini-3.6-flash',
    status: 'provisional', score: 3, max_score: 5, percentage: 60, passed: true, feedback_ar: 'راجع ترتيب الخطوات.', feedback_status: 'telegram_accepted',
    created_at: '2026-03-01T09:00:00Z',
    questions: [{ question_id: '1', status: 'scored', earned_score: 1, max_score: 1, student_answer: '2', explanation_ar: 'صحيح', correct_solution_ar: 'الحل المعتمد' }],
  };
  const ai = fakeAi({ student_id: 'EF-1001', items: [submission, { seq: 'x' }], next_before: 17 }), handle = routes(ai);
  const page = await call(handle, state, { path: '/api/automation/homework/student-1?limit=2&before=18&studentId=ignored' });
  assert.equal(ai.calls[0].path, '/api/v1/homework/students/EF-1001/submissions?limit=2&before=18');
  assert.deepEqual(page.body, {
    studentId: 'student-1', nextBefore: '17',
    items: [{
      id: '17', assignmentCode: 'HW-01', status: 'provisional', score: 3, maxScore: 5, percentage: 60, passed: true,
      feedbackAr: 'راجع ترتيب الخطوات.', feedbackDelivery: 'telegram_accepted', gradedAt: '2026-03-01T09:00:00Z', model: 'gemini-3.6-flash',
      questions: [{ questionId: '1', status: 'scored', earnedScore: 1, maxScore: 1, studentAnswer: '2', explanationAr: 'صحيح' }],
    }],
  });
  assert.ok(!JSON.stringify(page.body).includes('222333'));

  await call(handle, state, { path: '/api/automation/homework/student-10' });
  assert.equal(ai.calls[1].path, '/api/v1/homework/students/student-10/submissions?limit=20');
  for (const query of ['limit=0', 'limit=51', 'limit=x', 'limit=', 'limit=1.5', 'before=0', 'before=-1', 'before=abc', `before=${'9'.repeat(20)}`, 'before=9223372036854775808']) {
    await assert.rejects(call(handle, state, { path: `/api/automation/homework/student-1?${query}` }), { code: 'VALIDATION' }, query);
  }
  await assert.rejects(call(handle, state, { path: '/api/automation/homework/student-3' }), { code: 'NOT_FOUND' });
  await assert.rejects(call(handle, state, { path: '/api/automation/homework/bad%20id' }), { code: 'VALIDATION' });
  assert.equal(ai.calls.length, 2);
});

test('upstream failures become BFF error codes without leaking bodies', async () => {
  const { state } = workspaceState();
  const seen = [];
  const via = (status, payload) => createAutomationRoutes({
    operatorToken: () => 'secret-token',
    callAi: (path, options) => callAi(path, { ...options, baseUrl: 'http://ai.test', fetchImpl: async (url, init) => {
      seen.push({ url: String(url), init });
      return new Response(JSON.stringify(payload), { status });
    } }),
  });

  await trigger(via(200, accepted), state, { key: 'alert-key-9' });
  const { url, init } = seen[0];
  assert.equal(url, 'http://ai.test/api/v1/alerts/trigger-risk-eval');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer secret-token');
  assert.equal(init.headers['Idempotency-Key'], 'alert-key-9');
  assert.equal(JSON.parse(init.body).student_id, 'EF-1001');

  const cases = [
    [409, { detail: 'Idempotency key is already bound to another risk evaluation' }, 'CONFLICT'],
    [422, { detail: [{ loc: ['body'], type: 'missing' }] }, 'VALIDATION'],
    [401, { detail: 'Invalid automation credentials' }, 'AI_NOT_CONFIGURED'],
    [503, { detail: 'Automation roster or rubrics are unavailable' }, 'AI_UNAVAILABLE'],
    [500, { detail: 'Traceback /srv/secret.py' }, 'AI_UNAVAILABLE'],
  ];
  for (const [status, payload, code] of cases) await assert.rejects(trigger(via(status, payload), state), { code }, String(status));
  await assert.rejects(call(via(404, { detail: 'Alert event not found' }), state, { path: '/api/automation/alerts/alert-key-1' }), { code: 'NOT_FOUND' });
  const missingToken = createAutomationRoutes({ operatorToken: () => undefined, callAi: (path, options) => callAi(path, { ...options, baseUrl: 'http://ai.test', fetchImpl: () => assert.fail('no request without a token') }) });
  await assert.rejects(trigger(missingToken, state), { code: 'AI_NOT_CONFIGURED' });
});

test('the server routes /api/automation/* to this module and maps its errors', async t => {
  const saved = ['EDUWISE_AI_API_URL', 'EDUWISE_AUTOMATION_OPERATOR_TOKEN'].map(name => [name, process.env[name]]);
  for (const [name] of saved) delete process.env[name]; // never reach a configured API from tests
  t.after(() => { for (const [name, value] of saved) if (value !== undefined) process.env[name] = value; });
  const logged = t.mock.method(console, 'error', () => {}); // the server logs every 5xx

  const { state } = workspaceState();
  const tokens = { ['a'.repeat(64)]: users.teacher, ['b'.repeat(64)]: users.secretary };
  const handler = createHandler({
    accounts: [], origin: 'http://localhost',
    workspace: { getUser: id => Object.values(users).find(u => u.id === id), read: async user => workspaceResponse(state, user) },
    sessions: { get: token => tokens[token] && { userId: tokens[token].id, expiresAt: Date.now() + 60_000 } },
  });
  const get = async (path, token = 'a'.repeat(64)) => {
    const response = { writeHead(status) { this.status = status; }, end(text) { this.body = JSON.parse(text); } };
    await handler({ method: 'GET', url: path, headers: { host: 'localhost', cookie: `eduflow_session=${token}` } }, response);
    return [response.status, response.body];
  };

  assert.deepEqual(await get('/api/automation/alerts/alert-key-1'), [503, { error: { code: 'AI_NOT_CONFIGURED' } }]);
  assert.equal(logged.mock.callCount(), 1);
  assert.deepEqual(await get('/api/automation/alerts/alert-key-1', 'b'.repeat(64)), [403, { error: { code: 'FORBIDDEN' } }]);
  assert.deepEqual(await get('/api/automation/alerts/trigger'), [404, { error: { code: 'NOT_FOUND' } }]);
  assert.deepEqual(await get('/api/automation/unknown'), [404, { error: { code: 'NOT_FOUND' } }]);
  assert.deepEqual(await get('/api/automation/homework/student-1?limit=99'), [422, { error: { code: 'VALIDATION' } }]);
});

test('alert polling backs off, stops when delivery settles, caps, and honours aborts', async () => {
  const delays = [];
  const sleep = async ms => { delays.push(ms); };
  const replies = statuses => { const queue = [...statuses]; return async () => { const next = queue.shift(); if (next instanceof Error) throw next; return { status: next }; }; };

  const updates = [];
  const settled = await pollAlertStatus(replies(['pending', 'sending', 'telegram_accepted', 'pending']), { sleep, delays: [1, 2, 4, 8], onUpdate: s => updates.push(s.status) });
  assert.deepEqual([settled, updates, delays], [{ status: 'telegram_accepted' }, ['pending', 'sending', 'telegram_accepted'], [1, 2, 4]]);

  const capped = await pollAlertStatus(replies(['pending', 'pending']), { sleep, delays: [1, 1] });
  assert.equal(capped.status, 'pending');

  const flaky = await pollAlertStatus(replies([Object.assign(new Error(), { code: 'AI_UNAVAILABLE' }), 'delivery_unknown']), { sleep, delays: [1, 1, 1] });
  assert.equal(flaky.status, 'delivery_unknown');
  await assert.rejects(pollAlertStatus(replies([Object.assign(new Error(), { code: 'FORBIDDEN' })]), { sleep, delays: [1] }), { code: 'FORBIDDEN' });

  const controller = new AbortController();
  let loads = 0;
  const pending = pollAlertStatus(async () => { loads++; return { status: 'pending' }; }, { signal: controller.signal, delays: [60_000] });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(loads, 0);
});

test('automation error text only promises "nothing was sent" for alert sends', () => {
  const unavailable = { code: 'AI_UNAVAILABLE' };
  assert.equal(automationErrorText(unavailable, 'en'), 'The automation service is unavailable. Try again shortly.');
  assert.equal(automationErrorText(unavailable, 'en', { sending: true }), 'The automation service is unavailable. Try again shortly. Retrying never sends twice.');
  assert.match(automationErrorText({ code: 'AI_NOT_CONFIGURED' }, 'ar', { sending: true }), /لم يتم إرسال أي شيء\.$/);
  assert.equal(automationErrorText({ code: 'QUEUE_FULL' }, 'ar', { sending: true }), 'خدمة الأتمتة مشغولة. جرّب بعد دقيقة.');
  for (const error of [{ code: 'FORBIDDEN' }, null, undefined]) assert.equal(automationErrorText(error, 'en', { sending: true }), null);
});
