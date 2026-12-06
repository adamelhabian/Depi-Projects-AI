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
  state = applyContent(state, 'automation.run', { workflowId: 'absence', sessionId: 'session-3' }, as('admin'));
  const otherGroup = state.drafts[0].id;
  for (const command of ['automation.review', 'automation.approve']) state = applyContent(state, command, { draftId: otherGroup }, as('admin'));
  state = applyOperation(state, 'student.archive', { studentId: 'student-7', reason: 'Moved away' }, as('admin'));
  state.students.find(s => s.id === 'student-10').code = 'كود 10';
  return { state, approved: approved.id, unapproved: unapproved.id, otherGroup };
}

const missingEvent = () => { throw new DomainError('NOT_FOUND'); };
const isEventLookup = path => /\/alerts\/events\/[^/]+$/.test(path);
const outcome = (call, status = 'accepted', extra = {}) => ({
  student_id: call.body.student_id, should_alert: true, is_at_risk: true, missed_sessions_count: 9,
  risk_result: { risk_probability: 0.81 },
  dispatch_result: { status, event_id: call.headers['Idempotency-Key'] },
  ...extra,
});

function fakeAi(reply = (_path, options) => outcome(options), lookup = missingEvent) {
  const calls = [];
  return {
    calls,
    callAi: async (path, options) => {
      calls.push({ path, ...options });
      if (isEventLookup(path)) return lookup(path, options);
      return typeof reply === 'function' ? reply(path, options) : structuredClone(reply);
    },
  };
}

function fakeWorkspace(state) {
  return {
    read: async user => workspaceResponse(state, user),
    async execute(user, command, { draftId, ...delivery }, options) {
      assert.equal(command, 'automation.alert.record');
      assert.equal(options.serverOnly, true);
      assert.match(options.idempotencyKey, /^[\w-]+$/);
      if (options.expectedRevision !== state.revision) throw new DomainError('CONFLICT');
      const draft = workspaceResponse(state, user).data.drafts.find(d => d.id === draftId);
      assert.ok(draft);
      assert.equal(draft.status, 'approved');
      draft.alertDelivery = { ...delivery, updatedAt: NOW };
      state.revision++;
      return workspaceResponse(state, user);
    },
  };
}

async function call(handle, state, { user = users.teacher, method = 'GET', path, headers = {}, body = {} }) {
  const url = new URL(path, 'http://localhost');
  const sent = {};
  const handled = await handle({
    request: { method, headers }, response: {}, route: `${method} ${url.pathname}`, url, user,
    workspace: fakeWorkspace(state),
    readBody: async () => structuredClone(body),
    send: (_response, status, payload) => Object.assign(sent, { status, body: payload }),
    requireRule, DomainError,
  });
  return { handled, ...sent };
}

const defaultDraft = state => state.drafts.find(d => d.status === 'approved' && d.studentId === 'student-1');
const trigger = (handle, state, { body = { studentId: 'student-1', draftId: defaultDraft(state).id }, key = alertKeyForDraft(body.draftId ?? defaultDraft(state).id), ...rest } = {}) => call(handle, state, {
  method: 'POST', path: '/api/automation/alerts/trigger', headers: key === null ? {} : { 'idempotency-key': key }, body, ...rest,
});

const routes = ai => createAutomationRoutes({ callAi: ai.callAi, operatorToken: () => 'test-operator' });

test('roster join uses only the exact valid workspace code', () => {
  assert.equal(rosterStudentId({ id: 'student-1', code: 'EF-1001' }), 'EF-1001');
  assert.equal(rosterStudentId({ id: 'student-1', code: 'EF 1001' }), null);
  assert.equal(rosterStudentId({ id: 'student-1', code: 'كود' }), null);
  assert.equal(rosterStudentId({ id: 'EF-1001' }), null);
  assert.equal(rosterStudentId({ id: 'x'.repeat(81), code: '' }), null);
});

test('alerts need automation.write; homework needs student access', async () => {
  const { state } = workspaceState();
  const ai = fakeAi(), handle = routes(ai);
  await assert.rejects(trigger(handle, state, { user: users.secretary }), { code: 'FORBIDDEN' });
  await assert.rejects(call(handle, state, { user: users.secretary, path: '/api/automation/alerts/alert-key-1' }), { code: 'FORBIDDEN' });
  assert.equal(ai.calls.length, 0);

  assert.equal((await trigger(handle, state, { user: users.teacher })).status, 200);
  assert.equal((await trigger(handle, state, { user: users.admin })).status, 200);
  const secretary = fakeAi({ student_id: 'EF-1001', items: [], next_before: null });
  assert.deepEqual((await call(routes(secretary), state, { user: users.secretary, path: '/api/automation/homework/student-1' })).body,
    { studentId: 'student-1', items: [], nextBefore: null });
});

test('the Idempotency-Key header is required, validated and forwarded unchanged', async () => {
  const { state, approved } = workspaceState();
  const ai = fakeAi(), handle = routes(ai);
  for (const key of [null, '', 'has space', 'k'.repeat(101), '_starts-with-underscore', 'k'.repeat(81), 'dots.are.not.allowed', 'alert-chosen-by-browser']) {
    await assert.rejects(trigger(handle, state, { key }), { code: 'VALIDATION' }, String(key));
  }
  assert.equal(ai.calls.length, 0);

  const key = alertKeyForDraft(approved);
  await trigger(handle, state, { key });
  assert.equal(ai.calls.length, 2);
  assert.equal(ai.calls[1].headers['Idempotency-Key'], key);
  assert.equal(ai.calls[1].token, 'test-operator');
  assert.equal(ai.calls[1].method, 'POST');
  assert.equal(ai.calls[1].path, '/api/v1/alerts/trigger-risk-eval');
});

test('the alert payload is built server-side from saved attendance only', async () => {
  const { state, approved } = workspaceState();
  const ai = fakeAi(), handle = routes(ai);
  await trigger(handle, state, { body: {
    studentId: 'student-1', draftId: approved, missed_sessions_count: 0, telegram_chat_id: '999',
    student_features: { attendance_rate: 1, midterm_score: 100 },
  } });
  assert.deepEqual(ai.calls[1].body, {
    student_id: 'EF-1001',
    missed_sessions_count: 9, // the real count; the model features stay within its 0-8 range
    student_features: { student_id: 'EF-1001', group_id: 'group-1', attendance_rate: 0.1, missed_sessions_count: 8 },
  });
});

test('alerts are limited to visible, active students with evidence and an approved draft of theirs', async () => {
  const { state, approved, unapproved, otherGroup } = workspaceState();
  const ai = fakeAi(), handle = routes(ai);
  const rejects = (options, code) => assert.rejects(trigger(handle, state, options), { code });

  await rejects({ body: { studentId: 'student-1' } }, 'VALIDATION');
  await rejects({ body: { studentId: 'student-3', draftId: otherGroup } }, 'NOT_FOUND'); // group-3 is not the teacher's
  await rejects({ body: { studentId: 'nobody', draftId: approved } }, 'NOT_FOUND');
  await rejects({ body: { studentId: 'student-7', draftId: approved }, user: users.admin }, 'ARCHIVED');
  await rejects({ body: { studentId: 'student-1', draftId: unapproved } }, 'REVIEW_REQUIRED');
  await rejects({ body: { studentId: 'student-4', draftId: approved } }, 'VALIDATION');
  await rejects({ body: { studentId: 'student-1', draftId: 'missing' } }, 'NOT_FOUND');
  await rejects({ body: { studentId: 42 } }, 'VALIDATION');
  await rejects({ body: { studentId: 'student-1', draftId: 7 } }, 'VALIDATION');
  const records = state.attendance;
  state.attendance = [];
  await rejects({ body: { studentId: 'student-1', draftId: approved } }, 'NO_EVIDENCE');
  state.attendance = records;
  assert.equal(ai.calls.length, 0);

  assert.equal((await trigger(handle, state, { body: { studentId: 'student-1', draftId: approved } })).status, 200);
  assert.equal((await trigger(handle, state, { body: { studentId: 'student-3', draftId: otherGroup }, user: users.admin })).status, 200);
  assert.equal(ai.calls[3].body.student_id, 'EF-1003');
});

test('alert results expose only whitelisted fields and known delivery states', async () => {
  const { state, approved } = workspaceState();
  const eventId = alertKeyForDraft(approved);
  const upstream = {
    student_id: 'EF-1001', should_alert: true, is_at_risk: true, missed_sessions_count: 9,
    risk_result: { risk_probability: 0.81, explanation: { top_risk_factors: [{ label_ar: 'الحضور' }] }, model_version: 'v9' },
    dispatch_result: { status: 'accepted', event_id: eventId, telegram_chat_id: '987654321', message: 'مرحباً', execution: 'internal' },
  };
  const { body } = await trigger(routes(fakeAi(upstream)), state);
  assert.deepEqual(body, {
    studentId: 'student-1', shouldAlert: true, isAtRisk: true, riskProbability: 0.81, missedSessions: 9,
    delivery: { status: 'accepted', eventId, updatedAt: NOW },
  });
  assert.ok(!JSON.stringify(body).includes('987654321'));

  const run = async reply => (await trigger(routes(fakeAi(reply)), workspaceState().state)).body;
  const delivery = async reply => (await run(reply)).delivery;
  assert.deepEqual(await delivery({ ...upstream, dispatch_result: { status: 'no_guardian_link' } }), { status: 'no_guardian_link', eventId: null, updatedAt: NOW });
  assert.equal((await delivery({ ...upstream, dispatch_result: { status: 'dispatch_unconfirmed', event_id: eventId } })).status, 'dispatch_unconfirmed');
  assert.equal((await delivery({ ...upstream, dispatch_result: { status: 'telegram_accepted', event_id: eventId } })).status, 'telegram_accepted');
  assert.deepEqual(await delivery({ ...upstream, should_alert: false, dispatch_result: null }), { status: 'not_needed', eventId: null, updatedAt: NOW });
  await assert.rejects(delivery({ ...upstream, dispatch_result: { status: '<b>new</b>', event_id: '../x' } }), { code: 'AI_UNAVAILABLE' });
  const noisy = await run({ ...upstream, is_at_risk: 1, risk_result: { risk_probability: 7 }, missed_sessions_count: -1 });
  assert.deepEqual([noisy.isAtRisk, noisy.riskProbability, noisy.missedSessions], [null, null, null]);
});

test('alert status requires a visible approved draft and its exact upstream student', async () => {
  const { state, approved, unapproved, otherGroup } = workspaceState();
  const eventId = alertKeyForDraft(approved);
  const event = { event_id: eventId, student_id: 'EF-1001', status: 'telegram_accepted', telegram_message_id: 42, updated_at: '2026-03-01 10:00:05', payload: '{"telegram_chat_id":"123"}' };
  const ai = fakeAi(undefined, () => event);
  const read = (id, user, upstream = ai, data = state) => call(routes(upstream), data, { user, path: `/api/automation/alerts/${id}` });

  for (const bad of ['bad%20id', '_x', '-x', 'a.b', 'a%2F..', 'x'.repeat(81)]) await assert.rejects(read(bad), { code: 'VALIDATION' }, bad);
  await assert.rejects(read('alert-unlinked'), { code: 'NOT_FOUND' });
  await assert.rejects(read(alertKeyForDraft(otherGroup)), { code: 'NOT_FOUND' });
  await assert.rejects(read(alertKeyForDraft(unapproved)), { code: 'REVIEW_REQUIRED' });
  assert.equal(ai.calls.length, 0);

  assert.deepEqual((await read(eventId)).body, { eventId, studentId: 'student-1', status: 'telegram_accepted', updatedAt: NOW });
  assert.deepEqual(ai.calls.map(c => [c.path, c.method, c.token]), [[`/api/v1/alerts/events/${eventId}`, undefined, 'test-operator']]);
  assert.deepEqual((await read(eventId)).body, { eventId, studentId: 'student-1', status: 'telegram_accepted', updatedAt: NOW });
  assert.equal(ai.calls.length, 1);

  const other = fakeAi(undefined, () => ({ ...event, student_id: 'EF-1003' }));
  const fresh = workspaceState().state;
  await assert.rejects(read(eventId, users.teacher, other, fresh), { code: 'NOT_FOUND' });
  await assert.rejects(read(eventId, users.admin, other, fresh), { code: 'NOT_FOUND' });
  const odd = fakeAi(undefined, () => ({ ...event, status: 'hacked', updated_at: 'yesterday' }));
  await assert.rejects(read(eventId, users.teacher, odd, fresh), { code: 'AI_UNAVAILABLE' });
});

test('a partial send records its binding first and can only retry the reserved event', async () => {
  const { state, approved } = workspaceState();
  const eventId = alertKeyForDraft(approved);
  let reserved, evaluations = 0;
  const ai = fakeAi((path, options) => {
    if (path.endsWith('/retry')) {
      assert.equal(path, `/api/v1/alerts/events/${eventId}/retry`);
      assert.deepEqual(options.body, { student_id: 'EF-1001' });
      return { ...reserved, status: 'accepted' };
    }
    evaluations++;
    assert.deepEqual(defaultDraft(state).alertDelivery, { status: 'dispatching', eventId, rosterId: 'EF-1001', updatedAt: NOW });
    reserved = { event_id: eventId, student_id: 'EF-1001', status: 'pending' };
    throw new DomainError('AI_TIMEOUT');
  }, () => reserved ?? missingEvent());
  const handle = routes(ai);
  await assert.rejects(trigger(handle, state), { code: 'AI_TIMEOUT' });

  const student = state.students.find(s => s.id === 'student-1');
  student.code = 'NEW-CODE';
  await assert.rejects(trigger(handle, state), { code: 'AUTOMATION_ROSTER_CHANGED' });
  const status = () => call(handle, state, { path: `/api/automation/alerts/${eventId}` });
  assert.equal((await status()).body.status, 'dispatching');

  student.code = 'EF-1001';
  state.attendance = []; // the retry uses the reservation, even if attendance later changes
  assert.equal((await trigger(handle, state)).body.delivery.status, 'accepted');
  assert.equal((await status()).body.status, 'accepted');
  reserved.status = 'telegram_accepted';
  assert.equal((await status()).body.status, 'telegram_accepted');
  assert.equal((await trigger(handle, state, { user: users.admin })).body.delivery.status, 'telegram_accepted');
  assert.equal(evaluations, 1);
  assert.equal(ai.calls.filter(c => c.path.endsWith('/retry')).length, 1);
});

test('homework pages forward the cursor and return only the fields the profile shows', async () => {
  const { state } = workspaceState();
  const submission = {
    seq: 17, submission_id: 'telegram:222333:15', student_id: 'EF-1001', assignment_code: 'HW-01', rubric_version: 'v1', model: 'gemini-3.6-flash',
    status: 'provisional', score: 3, max_score: 5, percentage: 60, passed: true, feedback_ar: 'راجع ترتيب الخطوات.', feedback_status: 'telegram_accepted',
    created_at: '2026-03-01T09:00:00Z',
    questions: [{ question_id: '1', status: 'scored', earned_score: 1, max_score: 1, student_answer: '2', explanation_ar: 'صحيح', correct_solution_ar: 'الحل المعتمد' }],
  };
  const ai = fakeAi({ student_id: 'EF-1001', items: [submission, { ...submission, seq: 18, student_id: 'EF-1003' }, { seq: 'x', student_id: 'EF-1001' }], next_before: 17 }), handle = routes(ai);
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

  await assert.rejects(call(handle, state, { path: '/api/automation/homework/student-10' }), { code: 'AUTOMATION_ROSTER_CODE' });
  for (const query of ['limit=0', 'limit=51', 'limit=x', 'limit=', 'limit=1.5', 'before=0', 'before=-1', 'before=abc', `before=${'9'.repeat(20)}`, 'before=9223372036854775808']) {
    await assert.rejects(call(handle, state, { path: `/api/automation/homework/student-1?${query}` }), { code: 'VALIDATION' }, query);
  }
  await assert.rejects(call(handle, state, { path: '/api/automation/homework/student-3' }), { code: 'NOT_FOUND' });
  await assert.rejects(call(handle, state, { path: '/api/automation/homework/bad%20id' }), { code: 'VALIDATION' });
  assert.equal(ai.calls.length, 1);
  await assert.rejects(call(routes(fakeAi({ student_id: 'EF-1003', items: [submission] })), state, {
    path: '/api/automation/homework/student-1',
  }), { code: 'AI_UNAVAILABLE' });
});

test('upstream failures become BFF error codes without leaking bodies', async () => {
  const { state, approved } = workspaceState();
  const key = alertKeyForDraft(approved);
  const seen = [];
  const via = (status, payload) => createAutomationRoutes({
    operatorToken: () => 'secret-token',
    callAi: (path, options) => callAi(path, { ...options, baseUrl: 'http://ai.test', fetchImpl: async (url, init) => {
      seen.push({ url: String(url), init });
      if (init.method === 'GET') return new Response(null, { status: 404 });
      return new Response(JSON.stringify(payload), { status });
    } }),
  });

  await trigger(via(200, outcome({ body: { student_id: 'EF-1001' }, headers: { 'Idempotency-Key': key } })), state);
  const { url, init } = seen[1];
  assert.equal(url, 'http://ai.test/api/v1/alerts/trigger-risk-eval');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer secret-token');
  assert.equal(init.headers['Idempotency-Key'], key);
  assert.equal(JSON.parse(init.body).student_id, 'EF-1001');

  const cases = [
    [409, { detail: 'Idempotency key is already bound to another risk evaluation' }, 'CONFLICT'],
    [422, { detail: [{ loc: ['body'], type: 'missing' }] }, 'VALIDATION'],
    [401, { detail: 'Invalid API credentials' }, 'AI_NOT_CONFIGURED'],
    [503, { detail: 'Automation roster or rubrics are unavailable' }, 'AI_UNAVAILABLE'],
    [500, { detail: 'Traceback /srv/secret.py' }, 'AI_UNAVAILABLE'],
  ];
  for (const [status, payload, code] of cases) await assert.rejects(trigger(via(status, payload), workspaceState().state), { code }, String(status));
  await assert.rejects(call(via(404, { detail: 'Alert event not found' }), workspaceState().state, { path: `/api/automation/alerts/${key}` }), { code: 'NOT_FOUND' });
  const missingToken = createAutomationRoutes({ operatorToken: () => undefined, callAi: (path, options) => callAi(path, { ...options, baseUrl: 'http://ai.test', fetchImpl: () => assert.fail('no request without a token') }) });
  await assert.rejects(trigger(missingToken, state), { code: 'AI_NOT_CONFIGURED' });
});

test('the server routes /api/automation/* to this module and maps its errors', async t => {
  const saved = ['EDUWISE_AI_API_URL', 'EDUWISE_AUTOMATION_OPERATOR_TOKEN'].map(name => [name, process.env[name]]);
  for (const [name] of saved) delete process.env[name]; // never reach a configured API from tests
  t.after(() => { for (const [name, value] of saved) if (value !== undefined) process.env[name] = value; });
  const logged = t.mock.method(console, 'error', () => {}); // the server logs every 5xx

  const { state, approved } = workspaceState();
  const path = `/api/automation/alerts/${alertKeyForDraft(approved)}`;
  const tokens = { ['a'.repeat(64)]: users.teacher, ['b'.repeat(64)]: users.secretary };
  const handler = createHandler({
    accounts: [], origin: 'http://localhost',
    workspace: { getUser: id => Object.values(users).find(u => u.id === id), read: async user => workspaceResponse(state, user) },
    sessions: { get: token => tokens[token] && { userId: tokens[token].id, expiresAt: Date.now() + 60_000 } },
  });
  const get = async (path, token = 'a'.repeat(64), headers = {}) => {
    const response = { writeHead(status) { this.status = status; }, end(text) { this.body = JSON.parse(text); } };
    await handler({ method: 'GET', url: path, headers: { host: 'localhost', cookie: `eduflow_session=${token}`, ...headers } }, response);
    return [response.status, response.body];
  };

  assert.deepEqual(await get(path, ''), [401, { error: { code: 'AUTH_REQUIRED' } }]);
  assert.deepEqual(await get(path, undefined, { 'x-workspace-account': users.admin.id }), [401, { error: { code: 'AUTH_REQUIRED' } }]);
  assert.deepEqual(await get(path, undefined, { origin: 'http://different.invalid' }), [403, { error: { code: 'FORBIDDEN' } }]);
  assert.deepEqual(await get(path), [503, { error: { code: 'AI_NOT_CONFIGURED' } }]);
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

test('automation errors describe unknown send results without claiming delivery was stopped', () => {
  const unavailable = { code: 'AI_UNAVAILABLE' };
  assert.equal(automationErrorText(unavailable, 'en'), 'The automation service is unavailable. Try again shortly.');
  assert.equal(automationErrorText(unavailable, 'en', { sending: true }), 'The automation service is unavailable. Try again shortly. Retrying never sends twice.');
  assert.equal(automationErrorText({ code: 'AI_NOT_CONFIGURED' }, 'ar', { sending: true }), 'أتمتة تليجرام غير مهيأة على السيرفر بعد.');
  assert.equal(automationErrorText({ code: 'QUEUE_FULL' }, 'ar', { sending: true }), 'خدمة الأتمتة مشغولة. جرّب بعد دقيقة.');
  for (const error of [{ code: 'FORBIDDEN' }, null, undefined]) assert.equal(automationErrorText(error, 'en', { sending: true }), null);
});

test('trigger forwards saved student and guardian phones and names for dynamic Telegram resolution', async () => {
  const { state } = workspaceState();
  const student = state.students.find(s => s.id === 'student-1');
  student.code = 'EF-9090';
  student.nameAr = 'سيف خالد';
  student.phone = '01012345678';
  student.guardianName = 'خالد محمود';
  student.guardianPhone = '01099887766';
  const ai = fakeAi({ student_id: 'EF-9090', should_alert: false, is_at_risk: false, risk_result: { risk_probability: 0.2 }, missed_sessions_count: 9, dispatch_result: null });
  await trigger(routes(ai), state);
  const evalCall = ai.calls.find(c => c.path === '/api/v1/alerts/trigger-risk-eval');
  assert.equal(evalCall.body.student_id, 'EF-9090');
  assert.equal(evalCall.body.student_phone, '01012345678');
  assert.equal(evalCall.body.guardian_phone, '01099887766');
  assert.equal(evalCall.body.student_name, 'سيف خالد');
  assert.equal(evalCall.body.guardian_name, 'خالد محمود');
});
