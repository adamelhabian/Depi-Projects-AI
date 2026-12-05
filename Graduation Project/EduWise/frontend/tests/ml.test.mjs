import assert from 'node:assert/strict';
import test from 'node:test';
import { handle } from '../server/routes/ml.mjs';

function context(action, role, input) {
  return { route: 'POST /api/risk/ml-' + action, user: { role }, readBody: async () => input,
    workspace: { read: async () => ({ data: { students: [], payments: [], adjustments: [] } }) },
    send() { assert.fail('Request should have been rejected before model inference'); } };
}

test('financial simulations enforce payment access even for invented examples', async () => {
  await assert.rejects(handle(context('revenue', 'teacher', { source: 'examples', months: 3, growth: 0 })), { code: 'FORBIDDEN' });
});

test('workspace predictions cannot use a student or history supplied by the browser', async () => {
  await assert.rejects(handle(context('student', 'teacher', { source: 'workspace', studentId: 'ML-01', attendance: 99 })), { code: 'NOT_FOUND' });
  await assert.rejects(handle(context('revenue', 'admin', { source: 'workspace', months: 3, growth: 10,
    history: Array(24).fill({ revenue_egp: 100 }) })), { code: 'INSUFFICIENT_HISTORY' });
});
