import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import riskActionHandler from '../api/risk/[action].js';
import { createHandler } from '../server/http.mjs';
import { callAi } from '../server/lib/aiClient.mjs';
import { studentSnapshot } from '../server/lib/studentSnapshot.mjs';
import { createRiskRoutes, validImprovements } from '../server/routes/risk.mjs';
import vercelHandler from '../server/vercel.mjs';
import { createWorkspace, DomainError, projectWorkspace, requireRule } from '../src/domain/workspace.js';

// Sample workspace: student-1 is in group-1 and student-3 in group-3; the teacher
// sees groups 1 and 2 only. student-1 attended 1 of 4 saved sessions.
function workspaceState() {
  const state = createWorkspace('2026-03-01T10:00:00.000Z');
  const sessions = [1, 2, 3, 4].map(day => ({ id: `past-${day}`, groupId: 'group-1', date: `2026-02-0${day}`, startTime: '16:00', title: ['Review', 'مراجعة'], status: 'scheduled' }));
  state.sessions.push(...sessions);
  state.attendance.push(
    ...sessions.map((s, i) => ({ id: `attendance-${i}`, studentId: 'student-1', sessionId: s.id, status: i === 0 ? 'present' : 'absent' })),
    { id: 'attendance-g3', studentId: 'student-3', sessionId: 'session-3', status: 'present' },
  );
  return state;
}
const SNAPSHOT = { student_id: 'student-1', group_id: 'group-1', attendance_rate: 0.25, missed_sessions_count: 3 };

// What the Python API answers (src/backend/api/v1/risk_endpoints.py).
const EVALUATION = {
  student_id: 'student-1', group_id: 'group-1', model_version: 'academic-risk-v1-test',
  risk_probability: 0.0693, risk_threshold: 0.3695, is_at_risk: false, risk_level: 'low',
  risk_category: { en: 'Safe / Stable', ar: 'مستقر / آمن' },
  top_risk_factors: [{ feature: 'attendance_rate', label: { en: 'Overall Attendance Rate', ar: 'نسبة الحضور الإجمالية' }, impact: 0.161 }],
  top_protective_factors: [{ feature: 'missed_sessions_count', label: { en: 'Missed Sessions Count', ar: 'عدد الحصص الغائبة' }, impact: -0.023 }],
  recommended_actions: { en: ['Ensure consistent attendance.'], ar: ['الالتزام بالحضور.'] },
  inputs: { used: { attendance_rate: 0.25, missed_sessions_count: 3 }, not_recorded: ['homework_completion_rate', 'midterm_score'], not_recorded_impact: -1.73 },
};
const SIMULATION = {
  student_id: 'student-1', model_version: 'academic-risk-v1-test', risk_threshold: 0.3695,
  baseline: { risk_probability: 0.0693, is_at_risk: false, risk_level: 'low' },
  simulated: { risk_probability: 0.0595, is_at_risk: false, risk_level: 'low' },
  probability_change: -0.0098, risk_reduction: 0.0098, rescued_from_risk: false,
  improvements: { attendance_rate: 0.95, missed_sessions_count: 0 },
};

function fakeModel(reply = path => (path.endsWith('/simulate') ? SIMULATION : EVALUATION)) {
  const calls = [];
  const routes = createRiskRoutes({
    env: { EDUWISE_RISK_TOKEN: 'risk-secret' },
    callAi: async (path, options) => { calls.push({ path, ...options }); return structuredClone(reply(path, options)); },
  });
  return { calls, routes };
}

async function call(routes, { route = 'POST /api/risk/evaluate', role = 'admin', body = { studentId: 'student-1' }, state = workspaceState() } = {}) {
  const sent = [];
  const handled = await routes.handle({
    request: {}, response: {}, route, url: new URL(route.split(' ')[1], 'http://localhost'),
    user: { id: `user-${role}`, role },
    workspace: { read: async user => ({ data: projectWorkspace(state, user.role, user.id) }) },
    readBody: async () => JSON.parse(JSON.stringify(body)),
    send: (_response, status, payload) => sent.push({ status, payload }),
    requireRule, DomainError,
  });
  return { handled, sent };
}

test('risk routes handle only their POST routes and need a role that can view students', async () => {
  const { calls, routes } = fakeModel();
  assert.equal((await call(routes, { route: 'GET /api/risk/evaluate' })).handled, false);
  assert.equal((await call(routes, { route: 'POST /api/risk/batch' })).handled, false);
  await assert.rejects(call(routes, { role: 'guest' }), { code: 'FORBIDDEN' });
  assert.equal(calls.length, 0);
  for (const role of ['admin', 'teacher', 'secretary']) {
    assert.equal((await call(routes, { role })).sent[0].status, 200);
  }
});

test('unknown, out-of-scope and malformed student IDs never reach the model', async () => {
  const { calls, routes } = fakeModel();
  await assert.rejects(call(routes, { body: { studentId: 'nobody' } }), { code: 'NOT_FOUND' });
  // student-3 exists, but only in a group the teacher does not teach.
  await assert.rejects(call(routes, { role: 'teacher', body: { studentId: 'student-3' } }), { code: 'NOT_FOUND' });
  for (const studentId of [undefined, 42, '', 'x'.repeat(129), ['student-1']]) {
    await assert.rejects(call(routes, { body: { studentId } }), { code: 'VALIDATION' });
  }
  assert.equal(calls.length, 0);
  assert.equal((await call(routes, { body: { studentId: 'student-3' } })).sent[0].status, 200);
});

test('model features come from saved attendance, never from the browser', async () => {
  const { calls, routes } = fakeModel(() => ({ ...EVALUATION, debug: 'upstream trace' }));
  const forged = { studentId: 'student-1', attendance_rate: 1, missed_sessions_count: 0, student: { attendance_rate: 1 }, features: { midterm_score: 100 } };
  const { sent } = await call(routes, { body: forged });
  const state = workspaceState();
  assert.deepEqual(calls, [{ path: '/api/v1/risk/evaluate', token: 'risk-secret', method: 'POST', body: SNAPSHOT, timeoutMs: 8_000 }]);
  assert.deepEqual(studentSnapshot(projectWorkspace(state, 'admin'), 'student-1'), SNAPSHOT);
  assert.deepEqual(sent, [{ status: 200, payload: { evaluation: {
    studentId: 'student-1', probability: 0.0693, atRisk: false, level: 'low', threshold: 0.3695,
    category: { en: 'Safe / Stable', ar: 'مستقر / آمن' },
    riskFactors: EVALUATION.top_risk_factors, protectiveFactors: EVALUATION.top_protective_factors,
    actions: EVALUATION.recommended_actions,
    inputs: { used: { attendance_rate: 0.25, missed_sessions_count: 3 }, notRecorded: ['homework_completion_rate', 'midterm_score'], notRecordedImpact: -1.73 },
    modelVersion: 'academic-risk-v1-test',
  } } }]);
});

test('students without saved attendance are INSUFFICIENT_DATA without a model call', async () => {
  const { calls, routes } = fakeModel();
  await assert.rejects(call(routes, { body: { studentId: 'student-2' } }), { code: 'INSUFFICIENT_DATA' });
  await assert.rejects(call(routes, { route: 'POST /api/risk/simulate', body: { studentId: 'student-2', improvements: { attendance_rate: 0.9 } } }), { code: 'INSUFFICIENT_DATA' });
  assert.equal(calls.length, 0);
});

test('What-If improvements are validated before anything is forwarded', async () => {
  const { calls, routes } = fakeModel();
  const simulate = improvements => call(routes, { route: 'POST /api/risk/simulate', body: { studentId: 'student-1', improvements } });
  const invalid = [undefined, null, [], [0.9], {}, 'attendance_rate', { attendance_rate: 1.2 }, { attendance_rate: '0.9' },
    { attendance_rate: -0.1 }, { missed_sessions_count: 2.5 }, { missed_sessions_count: 9 }, { quiz_latest: 101 },
    { group_id: 'group-2' }, { student_id: 'student-2' }, { attendance_rate: 0.9, fee_delayed_days: 0 }, { toString: 1 }];
  for (const improvements of invalid) {
    await assert.rejects(simulate(improvements), { code: 'INVALID_IMPROVEMENTS' }, JSON.stringify(improvements));
  }
  assert.throws(() => validImprovements(JSON.parse('{"__proto__": {"attendance_rate": 1}}')), { code: 'INVALID_IMPROVEMENTS' });
  assert.equal(calls.length, 0);

  const improvements = { attendance_rate: 0.95, missed_sessions_count: 0, homework_completion_rate: 1, quiz_latest: 80 };
  const { sent } = await simulate(improvements);
  assert.deepEqual(calls, [{ path: '/api/v1/risk/simulate', token: 'risk-secret', method: 'POST', body: { student: SNAPSHOT, improvements }, timeoutMs: 8_000 }]);
  assert.deepEqual(sent, [{ status: 200, payload: { simulation: {
    studentId: 'student-1', threshold: 0.3695,
    baseline: { probability: 0.0693, atRisk: false, level: 'low' }, simulated: { probability: 0.0595, atRisk: false, level: 'low' },
    change: -0.0098, rescued: false, improvements: SIMULATION.improvements, modelVersion: 'academic-risk-v1-test',
  } } }]);
});

test('malformed model answers are AI_UNAVAILABLE, not forwarded', async () => {
  const broken = [{}, { ...EVALUATION, risk_probability: 1.5 }, { ...EVALUATION, risk_level: 'severe' },
    { ...EVALUATION, top_risk_factors: [{ feature: 'name', label: { en: 'x', ar: 'x' }, impact: 1 }] },
    { ...EVALUATION, inputs: { ...EVALUATION.inputs, used: { attendance_rate: 80 } } }];
  for (const answer of broken) {
    await assert.rejects(call(fakeModel(() => answer).routes), { code: 'AI_UNAVAILABLE' });
  }
  const simulate = { route: 'POST /api/risk/simulate', body: { studentId: 'student-1', improvements: { attendance_rate: 0.9 } } };
  await assert.rejects(call(fakeModel(() => ({ ...SIMULATION, simulated: null })).routes, simulate), { code: 'AI_UNAVAILABLE' });
});

test('a model that does not answer in time is AI_TIMEOUT', async () => {
  const hanging = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const routes = createRiskRoutes({
    env: { EDUWISE_RISK_TOKEN: 'risk-secret' }, timeoutMs: 20,
    callAi: (path, options) => callAi(path, { ...options, baseUrl: 'http://ai.test', fetchImpl: hanging }),
  });
  await assert.rejects(call(routes), { code: 'AI_TIMEOUT' });
});

function fakeResponse() {
  return {
    status: 0, body: null, text: '',
    writeHead(status) { this.status = status; },
    end(text) { this.text = text; this.body = JSON.parse(text); },
  };
}

test('through the server, upstream failures become BFF codes and the token stays server-side', async t => {
  const saved = { url: process.env.EDUWISE_AI_API_URL, token: process.env.EDUWISE_RISK_TOKEN };
  t.after(() => {
    for (const [key, value] of [['EDUWISE_AI_API_URL', saved.url], ['EDUWISE_RISK_TOKEN', saved.token]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  t.mock.method(console, 'error', () => {}); // http.mjs logs 5xx answers
  process.env.EDUWISE_AI_API_URL = 'http://ai.test';
  process.env.EDUWISE_RISK_TOKEN = 'risk-secret';

  const state = workspaceState(), user = { id: 'user-teacher', role: 'teacher' }, session = 'c'.repeat(64);
  const handler = createHandler({
    accounts: [], origin: 'http://localhost',
    workspace: { getUser: id => (id === user.id ? user : undefined), read: async u => ({ data: projectWorkspace(state, u.role, u.id) }) },
    sessions: { get: token => (token === session ? { userId: user.id, expiresAt: Date.now() + 60_000 } : undefined) },
  });
  let reply;
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => { seen.push({ url: String(url), init }); return reply(); });
  async function post(path, body) {
    const payload = Buffer.from(JSON.stringify(body));
    const request = Object.assign(Readable.from([payload]), {
      method: 'POST', url: path,
      headers: { host: 'localhost', cookie: `eduflow_session=${session}`, 'content-type': 'application/json', 'content-length': String(payload.length) },
    });
    const response = fakeResponse();
    await handler(request, response);
    assert.ok(!response.text.includes('risk-secret'));
    return [response.status, response.body];
  }
  const json = (status, body) => () => new Response(JSON.stringify(body), { status });

  reply = json(200, { ...EVALUATION, debug: 'trace' });
  const [status, body] = await post('/api/risk/evaluate', { studentId: 'student-1' });
  assert.equal(status, 200);
  assert.equal(body.evaluation.probability, 0.0693);
  assert.ok(!JSON.stringify(body).includes('trace'));
  assert.equal(seen[0].url, 'http://ai.test/api/v1/risk/evaluate');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer risk-secret');
  assert.deepEqual(JSON.parse(seen[0].init.body), SNAPSHOT);

  const cases = [
    [json(422, { detail: { code: 'INSUFFICIENT_DATA', message: 'm' } }), 422, 'INSUFFICIENT_DATA'],
    [json(503, { detail: { code: 'MODEL_UNAVAILABLE', message: 'm' } }), 503, 'AI_UNAVAILABLE'],
    [json(401, { detail: 'Invalid API credentials' }), 503, 'AI_NOT_CONFIGURED'],
    [json(404, { detail: 'Not Found' }), 503, 'AI_UNAVAILABLE'],
    [json(200, { risk_probability: 'high' }), 503, 'AI_UNAVAILABLE'],
    [() => { throw new TypeError('fetch failed'); }, 503, 'AI_UNAVAILABLE'],
  ];
  for (const [answer, expectedStatus, code] of cases) {
    reply = answer;
    assert.deepEqual(await post('/api/risk/evaluate', { studentId: 'student-1' }), [expectedStatus, { error: { code } }]);
  }
  reply = json(200, SIMULATION);
  assert.equal((await post('/api/risk/simulate', { studentId: 'student-1', improvements: { attendance_rate: 0.95 } }))[0], 200);
  assert.deepEqual(await post('/api/risk/simulate', { studentId: 'student-1', improvements: { group_id: 'g' } }), [422, { error: { code: 'INVALID_IMPROVEMENTS' } }]);
  assert.deepEqual(await post('/api/risk/evaluate', { studentId: 'student-3' }), [404, { error: { code: 'NOT_FOUND' } }]);

  delete process.env.EDUWISE_RISK_TOKEN;
  const calls = seen.length;
  assert.deepEqual(await post('/api/risk/evaluate', { studentId: 'student-1' }), [503, { error: { code: 'AI_NOT_CONFIGURED' } }]);
  assert.deepEqual(await post('/api/risk/unknown', { studentId: 'student-1' }), [404, { error: { code: 'NOT_FOUND' } }]);
  assert.equal(seen.length, calls);
});

test('api/risk/[action].js re-exports the Vercel handler for evaluate and simulate', async t => {
  assert.equal(typeof riskActionHandler, 'function');
  assert.equal(riskActionHandler, vercelHandler);

  const saved = {
    auth: process.env.EDUFLOW_AUTH,
    previewAuth: process.env.EDUFLOW_PREVIEW_AUTH,
    blobToken: process.env.BLOB_READ_WRITE_TOKEN,
    blobStore: process.env.BLOB_STORE_ID,
  };
  t.after(() => {
    for (const [key, value] of [
      ['EDUFLOW_AUTH', saved.auth],
      ['EDUFLOW_PREVIEW_AUTH', saved.previewAuth],
      ['BLOB_READ_WRITE_TOKEN', saved.blobToken],
      ['BLOB_STORE_ID', saved.blobStore],
    ]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  delete process.env.EDUFLOW_AUTH;
  delete process.env.EDUFLOW_PREVIEW_AUTH;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;

  for (const path of ['/api/risk/evaluate', '/api/risk/simulate']) {
    const request = Object.assign(Readable.from([]), {
      method: 'POST',
      url: path,
      headers: { host: 'localhost' },
    });
    const response = fakeResponse();
    await riskActionHandler(request, response);
    assert.deepEqual([response.status, response.body], [503, { error: { code: 'API_UNAVAILABLE' } }]);
  }
});

// What the Python insights routes answer (src/backend/api/v1/insights_endpoints.py).
const DROPOUT = {
  student_id: 'student-1', model_version: 'dropout-risk-v1-test', dropout_probability: 0.0456, dropout_threshold: 0.4971,
  likely_to_drop_out: false, dropout_level: 'low', dropout_category: { en: 'Low dropout risk', ar: 'خطر انسحاب منخفض' },
  top_risk_factors: [{ feature: 'engagement_index', label: { en: 'Engagement', ar: 'الالتزام' }, impact: 0.409 }],
  top_protective_factors: [{ feature: 'absence_ratio', label: { en: 'Absence ratio', ar: 'نسبة الغياب' }, impact: -0.116 }],
  recommended_action: { en: 'Keep the regular follow-up.', ar: 'الاستمرار في المتابعة المعتادة.' },
  inputs: { used: { attendance_rate: 0.25, missed_sessions_count: 3 }, not_recorded: ['fee_delayed_days'] },
};
const SEGMENT = {
  student_id: 'student-1', model_version: 'student-segmentation-v1-test', segment: 2,
  label: { en: 'Needs support', ar: 'يحتاجون دعماً' }, description: { en: 'Plan extra follow-up.', ar: 'متابعة إضافية.' },
  share: 0.412, profile: { attendance_rate: 0.61, average_quiz_score: 52.3 },
  inputs: { used: { attendance_rate: 0.25, missed_sessions_count: 3 }, not_recorded: ['fee_delayed_days'] },
};

test('dropout and segment send the saved snapshot to the insights routes and reshape the answer', async () => {
  const { calls, routes } = fakeModel(path => (path.endsWith('/dropout') ? { ...DROPOUT, debug: 'x' } : SEGMENT));
  const forged = { studentId: 'student-1', attendance_rate: 1 };
  const dropout = (await call(routes, { route: 'POST /api/risk/dropout', body: forged })).sent[0];
  assert.equal(dropout.status, 200);
  assert.equal(dropout.payload.dropout.probability, 0.0456);
  assert.equal(dropout.payload.dropout.level, 'low');
  assert.equal(dropout.payload.dropout.riskFactors[0].feature, 'engagement_index');
  assert.equal(dropout.payload.dropout.debug, undefined);
  const limited = fakeModel(() => ({ ...DROPOUT, dropout_level: 'insufficient', dropout_category: { en: 'Not enough data for a dropout estimate', ar: 'بيانات غير كافية لتقدير خطر الانسحاب' } }));
  assert.equal((await call(limited.routes, { route: 'POST /api/risk/dropout' })).sent[0].payload.dropout.level, 'insufficient');
  const segment = (await call(routes, { route: 'POST /api/risk/segment' })).sent[0];
  assert.deepEqual(segment.payload.segment.label, SEGMENT.label);
  assert.equal(segment.payload.segment.share, 0.412);
  assert.deepEqual(calls.map(c => [c.path, c.body]), [['/api/v1/insights/dropout', SNAPSHOT], ['/api/v1/insights/segment', SNAPSHOT]]);
  assert.ok(calls.every(c => c.token === 'risk-secret'));
});

test('dropout and segment reject malformed upstream answers and students without records', async () => {
  const bad = { route: 'POST /api/risk/dropout' };
  await assert.rejects(call(fakeModel(() => ({ ...DROPOUT, dropout_level: 'severe' })).routes, bad), { code: 'AI_UNAVAILABLE' });
  await assert.rejects(call(fakeModel(() => ({ ...SEGMENT, share: 7 })).routes, { route: 'POST /api/risk/segment' }), { code: 'AI_UNAVAILABLE' });
  await assert.rejects(call(fakeModel().routes, { route: 'POST /api/risk/segment', body: { studentId: 'student-2' } }), { code: 'INSUFFICIENT_DATA' });
});
