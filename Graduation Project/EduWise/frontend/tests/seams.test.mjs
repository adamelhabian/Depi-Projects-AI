import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callAi } from '../server/lib/aiClient.mjs';
import { studentSnapshot } from '../server/lib/studentSnapshot.mjs';
import { createHandler } from '../server/http.mjs';

function fakeResponse() {
  return {
    status: 0, body: null,
    writeHead(status) { this.status = status; },
    end(text) { this.body = JSON.parse(text); },
  };
}

test('feature routes require a session and answer 404 until a module handles them', async () => {
  const user = { id: 'user-teacher', role: 'teacher' };
  const handler = createHandler({
    accounts: [], origin: 'http://localhost',
    workspace: { getUser: id => (id === user.id ? user : undefined) },
    sessions: { get: token => (token === 'a'.repeat(64) ? { userId: user.id, expiresAt: Date.now() + 60_000 } : undefined) },
  });
  const call = async cookie => {
    const response = fakeResponse();
    await handler({ method: 'GET', url: '/api/rag/exams/x', headers: { host: 'localhost', ...(cookie && { cookie }) } }, response);
    return response;
  };

  assert.deepEqual(await call().then(r => [r.status, r.body]), [401, { error: { code: 'AUTH_REQUIRED' } }]);
  assert.deepEqual(await call(`eduflow_session=${'a'.repeat(64)}`).then(r => [r.status, r.body]), [404, { error: { code: 'NOT_FOUND' } }]);
});

test('student snapshots use saved attendance only and map it to model ranges', () => {
  const data = {
    students: [{ id: 's1' }, { id: 's2' }],
    enrollments: [{ studentId: 's1', groupId: 'g1', startDate: '2026-01-01', endDate: null }],
    sessions: Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, groupId: 'g1', date: `2026-02-${String(i + 1).padStart(2, '0')}` })),
    attendance: Array.from({ length: 10 }, (_, i) => ({ studentId: 's1', sessionId: `t${i}`, status: i < 1 ? 'present' : 'absent' })),
  };

  assert.deepEqual(studentSnapshot(data, 's1'), { student_id: 's1', group_id: 'g1', attendance_rate: 0.1, missed_sessions_count: 8 });
  assert.deepEqual(studentSnapshot(data, 's2'), { student_id: 's2', group_id: 'unassigned' });
  assert.throws(() => studentSnapshot(data, 'nobody'), { code: 'NOT_FOUND' });
});

test('AI client sends the bearer token and hides upstream failures', async () => {
  const seen = [];
  const reply = (status, body) => async (url, init) => { seen.push([String(url), init.headers.Authorization]); return new Response(JSON.stringify(body), { status }); };
  const options = { token: 'secret', baseUrl: 'http://ai.test' };

  assert.deepEqual(await callAi('/api/v1/x', { ...options, fetchImpl: reply(200, { ok: 1 }) }), { ok: 1 });
  assert.deepEqual(seen[0], ['http://ai.test/api/v1/x', 'Bearer secret']);
  await assert.rejects(callAi('/x', { ...options, fetchImpl: reply(422, { detail: { code: 'PDF_INVALID', message: 'm' } }) }), { code: 'PDF_INVALID' });
  await assert.rejects(callAi('/x', { ...options, fetchImpl: reply(401, { detail: 'bad token' }) }), { code: 'AI_NOT_CONFIGURED' });
  await assert.rejects(callAi('/x', { ...options, fetchImpl: reply(500, { detail: 'trace' }) }), { code: 'AI_UNAVAILABLE' });
  await assert.rejects(callAi('/x', { ...options, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), { code: 'AI_UNAVAILABLE' });
  await assert.rejects(callAi('/x', { baseUrl: 'http://ai.test' }), { code: 'AI_NOT_CONFIGURED' });
});
