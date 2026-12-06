import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, applyOperation, minorUnits, chargeBalance, DomainError, can, validateWorkspace } from '../src/domain/workspace.js';
import { applyContent, buildQuestions, examVariant } from '../src/domain/content.js';
import { applyWorkspaceCommand } from '../server/workspace.mjs';
import { createDemoService } from '../src/data/service.js';
import { migrateLegacy, openPersistence, STORAGE_KEY } from '../src/data/persistence.js';
import { buildExamPrintHtml, csvCell, examExportModel } from '../src/exports.js';
const now = '2026-10-21T12:00:00.000Z'; let id = 0;
const ctx = (role = 'admin') => ({ role, now, id: `test-${++id}` });
const state = () => createWorkspace(now);
const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), keys: () => [...m.keys()] }; };
const throwsCode = (fn, code) => assert.throws(fn, e => e instanceof DomainError && e.code === code);
const attendance = { studentId: 'student-1', sessionId: 'session-1', status: 'present' };
test('alert delivery is server-only and stays bound to the approved draft after reload', () => {
  let workspace = applyOperation(state(), 'attendance.record', { ...attendance, status: 'absent' }, ctx());
  workspace = applyContent(workspace, 'automation.configure', { workflowId: 'absence', enabled: true }, ctx());
  workspace = applyContent(workspace, 'automation.run', { workflowId: 'absence', sessionId: 'session-1' }, ctx());
  const { id: draftId, studentId } = workspace.drafts[0];
  workspace = applyContent(workspace, 'automation.review', { draftId }, ctx());
  workspace = applyContent(workspace, 'automation.approve', { draftId }, ctx());
  const rosterId = workspace.students.find(student => student.id === studentId).code;
  const eventId = `alert-${draftId}`;
  const user = { role: 'admin', id: 'user-admin' };
  const write = (status, id = eventId, code = rosterId, serverOnly = true, key = status) => applyWorkspaceCommand(
    workspace, user, 'automation.alert.record', { draftId, status, eventId: id, rosterId: code },
    { expectedRevision: workspace.revision, idempotencyKey: key, serverOnly }
  );

  throwsCode(() => write('dispatching', eventId, rosterId, false), 'FORBIDDEN');
  throwsCode(() => write('dispatching', 'different-event'), 'VALIDATION');
  workspace = write('dispatching');
  throwsCode(() => write('dispatching', eventId, rosterId, false), 'FORBIDDEN');
  assert.equal(write('dispatching'), workspace);
  throwsCode(() => write('telegram_accepted', eventId, 'EF-OTHER'), 'AUTOMATION_ROSTER_CHANGED');
  workspace = write('accepted');
  workspace = write('telegram_accepted');
  assert.equal(write('pending'), workspace);
  assert.equal(write('no_guardian_link', null), workspace);
  assert.equal(write('delivery_unknown'), workspace);
  const restored = validateWorkspace(JSON.parse(JSON.stringify(workspace))).drafts[0];
  assert.deepEqual(restored.alertDelivery, { status: 'telegram_accepted', eventId, rosterId, updatedAt: restored.alertDelivery.updatedAt });
});
test('fresh snapshot validates and student IDs differ from display codes', () => { const s = state(); validateWorkspace(s); assert.notEqual(s.students[0].id, s.students[0].code); });
test('money uses exact integer minor units; malformed / excessive decimals rejected', () => { assert.equal(minorUnits('0.29'), 29); assert.equal(minorUnits('900.10'), 90010); for (const v of ['1.001', '-1', 'NaN', '1e2', '']) throwsCode(() => minorUnits(v), 'MONEY'); });
test('attendance is unique within session, but two sessions on same day work', () => { let s = applyOperation(state(), 'attendance.record', attendance, ctx()); throwsCode(() => applyOperation(s, 'attendance.record', attendance, ctx()), 'DUPLICATE_ATTENDANCE'); s = applyOperation(s, 'session.save', { groupId: 'group-1', date: s.sessions[0].date, startTime: '19:00', title: 'Second' }, ctx()); s = applyOperation(s, 'attendance.record', { ...attendance, sessionId: s.sessions.at(-1).id }, ctx()); assert.equal(s.attendance.length, 2); });
test('attendance eligibility, correction reason, actor and history', () => { throwsCode(() => applyOperation(state(), 'attendance.record', { ...attendance, studentId: 'student-2' }, ctx()), 'NOT_ENROLLED'); let s = applyOperation(state(), 'attendance.record', attendance, ctx()); throwsCode(() => applyOperation(s, 'attendance.record', { ...attendance, status: 'late', expectedUpdatedAt: now }, ctx()), 'VALIDATION'); s = applyOperation(s, 'attendance.record', { ...attendance, status: 'late', expectedUpdatedAt: now, reason: 'Entered late arrival' }, ctx()); assert.equal(s.attendance[0].history[0].status, 'present'); assert.equal(s.attendance[0].actorId, 'user-admin'); });
test('multiple group enrollments and archived codes preserved', () => { let s = applyOperation(state(), 'enrollment.save', { studentId: 'student-1', groupId: 'group-2', startDate: '2026-01-01' }, ctx()); s = applyOperation(s, 'attendance.record', { ...attendance, sessionId: 'session-2' }, ctx()); s = applyOperation(s, 'student.archive', { studentId: 'student-1', reason: 'Left center' }, ctx()); assert.equal(s.attendance.length, 1); throwsCode(() => applyOperation(s, 'student.save', { code: ' ef-1001 ', nameEn: 'Other', nameAr: 'آخر' }, ctx()), 'DUPLICATE_CODE'); });
test('partial payment, explicit discount, refund and void derive balances without erasing receipts', () => { let s = state(), c = s.charges[0]; s = applyOperation(s, 'payment.record', { studentId: c.studentId, chargeId: c.id, amount: '300.25', reference: 'R-1', method: 'cash' }, ctx()); assert.equal(chargeBalance(s, c), 59975); const p = s.payments.at(-1); throwsCode(() => applyOperation(s, 'payment.record', { studentId: c.studentId, chargeId: c.id, amount: '1', reference: 'r-1', method: 'cash' }, ctx()), 'DUPLICATE_REFERENCE'); s = applyOperation(s, 'payment.adjust', { paymentId: p.id, amount: '100', type: 'refund', reason: 'Returned' }, ctx()); assert.equal(chargeBalance(s, c), 69975); s = applyOperation(s, 'payment.adjust', { paymentId: p.id, type: 'void', reason: 'Receipt correction' }, ctx()); assert.equal(chargeBalance(s, c), 90000); assert.equal(s.payments.at(-1).amountMinor, 30025); validateWorkspace(s); s = applyOperation(s, 'charge.create', { studentId: 'student-1', amount: '100', discount: '20', discountReason: 'Sibling', dueDate: '2026-10-21', description: 'Class' }, ctx()); assert.equal(chargeBalance(s, s.charges.at(-1)), 8000); });
test('permission matrix rejects finance for teachers and content for secretaries', () => { assert.equal(can('teacher', 'payments'), false); throwsCode(() => applyOperation(state(), 'payment.record', {}, ctx('teacher')), 'FORBIDDEN'); throwsCode(() => applyContent(state(), 'content.generate', {}, ctx('secretary')), 'FORBIDDEN'); throwsCode(() => applyOperation(state(), 'attendance.record', { studentId: 'student-3', sessionId: 'session-3', status: 'present' }, ctx('teacher')), 'FORBIDDEN'); });
test('legacy values and orphan data survive; unscoped attendance is not fabricated', () => { const legacy = { students: [{ id: 'EF-5', name: ['A', 'أ'], group: 0, present: true, score: 80, payment: 'paid' }], payments: [{ studentId: 'EF-5', amount: 22.35, reference: 'old', date: '2026-01-01' }], exams: [{ id: 'old-exam' }] }; const s = migrateLegacy(legacy, now); assert.equal(s.students[0].legacyObservation.presentUnscoped, true); assert.equal(s.attendance.length, 0); assert.equal(s.payments[0].amountMinor, 2235); assert.deepEqual(s.legacy.data, legacy); assert.equal(s.drafts.length, 0); });
test('malformed persistence recovers only after backup; future schema is never overwritten', () => { const m = storage(); m.setItem(STORAGE_KEY, '{broken'); const r = openPersistence(m, now); assert.equal(r.notice, 'RECOVERED'); assert(m.keys().some(k => k.startsWith('eduflow.recovery.'))); m.setItem(STORAGE_KEY, '{"schemaVersion":99}'); assert.equal(openPersistence(m, now).readOnly, true); assert.equal(m.getItem(STORAGE_KEY), '{"schemaVersion":99}'); });
test('async command retries are idempotent; stale writes rejected; failed requests leave snapshot intact', async () => { const m = storage(), service = createDemoService({ storage: m, now: () => now, uuid: () => `svc-${++id}`, contentOperation: applyContent }); const first = await service.read('admin'); const input = { studentId: 'student-1', chargeId: 'charge-student-1', amount: '100', reference: 'IDEM', method: 'cash' }, options = { role: 'admin', expectedRevision: first.data.revision, idempotencyKey: 'same' }; await Promise.all([service.execute('payment.record', input, options), service.execute('payment.record', input, options)]); const s = (await service.read('admin')).data; assert.equal(s.payments.filter(p => p.reference === 'IDEM').length, 1); await assert.rejects(service.execute('student.archive', { studentId: 'student-1', reason: 'stale' }, { ...options, idempotencyKey: 'new' }), { code: 'CONFLICT' }); service.failNextMutation(); await assert.rejects(service.execute('student.archive', { studentId: 'student-1', reason: 'test' }, { ...options, expectedRevision: s.revision, idempotencyKey: 'failure' }), { code: 'REQUEST_FAILED' }); assert.equal((await service.read('admin')).data.students[0].status, 'active'); assert.equal((await service.read('teacher')).data.payments.length, 0); });
test('PDF metadata is failed/unindexed and cannot generate; invalid header rejected', () => { let s = state(); throwsCode(() => applyContent(s, 'content.material', { name: 'x.pdf', size: 100, header: 'no' }, ctx()), 'PDF_HEADER'); s = applyContent(s, 'content.material', { name: 'x.pdf', size: 100, header: '%PDF-', subject: 'physics', grade: '12' }, ctx()); assert.equal(s.materials[0].status, 'failed'); throwsCode(() => buildQuestions(s, { materialIds: [s.materials[0].id] }), 'NOT_READY'); throwsCode(() => applyContent(s, 'content.material.retry', { materialId: s.materials[0].id }, ctx()), 'INDEXING_UNAVAILABLE'); });
const config = { materialIds: ['m1'], subject: 'physics', grade: '12', topic: 'all', difficulty: 'mixed', questionType: 'mcq', count: 3 };
test('unsupported generation is a visible failed job, never silently reduced', () => { const s = applyContent(state(), 'content.generate', { ...config, count: 99 }, ctx()); assert.equal(s.jobs[0].failure, 'INSUFFICIENT_QUESTIONS'); assert.equal(s.drafts.length, 0); });
test('variants retain correct choice IDs; student export never contains key fields or explanations', () => { let s = applyContent(state(), 'content.generate', config, ctx()); const d = s.drafts[0]; throwsCode(() => examExportModel(d), 'REVIEW_REQUIRED'); s = applyContent(s, 'content.exam.review', { draftId: d.id }, ctx()); const reviewed = s.drafts[0]; for (const variant of ['A', 'B', 'C']) { const qs = examVariant(reviewed.questions, variant); for (const q of qs) assert.deepEqual(q.choices.find(c => c.id === q.correctChoiceId).label, reviewed.questions.find(x => x.id === q.id).choices.find(c => c.id === q.correctChoiceId).label); const student = examExportModel(reviewed, { variant, audience: 'student' }); assert.equal(JSON.stringify(student).includes('correctChoiceId'), false); assert.equal(student.items.some(i => 'answer' in i || 'explanation' in i), false); for (const q of reviewed.questions) assert(!JSON.stringify(student).includes(q.explanation[0])); } assert.equal(examExportModel(reviewed, { audience: 'key' }).items.length, 3); });
test('teacher overrides do not overwrite keyword suggestions', () => { let s = applyContent(state(), 'content.essay', { answer: 'Force and mass and acceleration are words.' }, ctx()); const suggestion = structuredClone(s.drafts[0].suggestion); s = applyContent(s, 'content.essay.override', { draftId: s.drafts[0].id, scores: [0, 0, 0], reason: 'Words without explanation' }, ctx()); assert.deepEqual(s.drafts[0].suggestion, suggestion); assert.deepEqual(s.drafts[0].teacherOverride.scores, [0, 0, 0]); });
test('automation excludes unrecorded, deduplicates triggering event, separates review / approval', () => { let s = applyContent(state(), 'automation.configure', { workflowId: 'absence', enabled: true }, ctx()); s = applyContent(s, 'automation.run', { workflowId: 'absence', sessionId: 'session-1' }, ctx()); assert.equal(s.automationRuns[0].failure, 'NO_EVIDENCE'); s = applyOperation(s, 'attendance.record', { ...attendance, status: 'absent' }, ctx()); s = applyContent(s, 'automation.run', { workflowId: 'absence', sessionId: 'session-1' }, ctx()); const d = s.drafts[0]; assert.equal(s.drafts.length, 1); throwsCode(() => applyContent(s, 'automation.run', { workflowId: 'absence', sessionId: 'session-1' }, ctx()), 'DUPLICATE_EVENT'); throwsCode(() => applyContent(s, 'automation.approve', { draftId: d.id }, ctx()), 'REVIEW_REQUIRED'); s = applyContent(s, 'automation.review', { draftId: d.id }, ctx()); s = applyContent(s, 'automation.approve', { draftId: d.id }, ctx()); assert.equal(s.drafts[0].delivery, 'unavailable'); });
test('CSV escapes formulas, whitespace prefixes, quotes and preserves Arabic', () => { assert.equal(csvCell(' =1+1'), '"\' =1+1"'); assert.equal(csvCell('أحمد "علي"'), '"أحمد ""علي"""'); });
test('v1 keys migrate through persistence and keep their provenance notice after reload', () => { const m = storage(), original = JSON.stringify([{ id: 'MY-1', name: ['Name', 'اسم'], group: 0, present: true }]); m.setItem('eduflow.students.v1', original); const opened = openPersistence(m, now); assert.equal(opened.notice, 'MIGRATED'); assert.equal(m.getItem('eduflow.students.v1'), original); assert.equal(opened.state.students[0].code, 'MY-1'); assert.equal(openPersistence(m, now).notice, 'MIGRATED'); });
test('storage quota failure does not commit a transaction; aborted reads and unknown roles reject', async () => { const m = storage(), service = createDemoService({ storage: m, now: () => now, uuid: () => `quota-${++id}` }); const before = m.getItem(STORAGE_KEY); const originalSet = m.setItem; m.setItem = () => { throw new Error('quota'); }; await assert.rejects(service.execute('student.archive', { studentId: 'student-1', reason: 'test' }, { role: 'admin', expectedRevision: 0, idempotencyKey: 'quota' }), { code: 'STORAGE' }); assert.equal(m.getItem(STORAGE_KEY), before); m.setItem = originalSet; const controller = new AbortController(); const request = service.read('admin', { signal: controller.signal }); controller.abort(); await assert.rejects(request, { name: 'AbortError' }); await assert.rejects(service.read('unknown'), { code: 'FORBIDDEN' }); });
test('malformed nested drafts and financial over-allocation are not accepted', () => { let s = state(); s.drafts.push({ id: 'broken', kind: 'exam', createdAt: now, createdBy: 'user-admin', status: 'draft', title: ['A', 'أ'], questions: [{}] }); throwsCode(() => validateWorkspace(s), 'CORRUPT'); s = state(); s.allocations[0].amountMinor += 1; throwsCode(() => validateWorkspace(s), 'CORRUPT'); throwsCode(() => applyOperation(state(), 'payment.record', { studentId: 'student-1', chargeId: 'charge-student-1', amount: '900.01', reference: 'OVER', method: 'cash' }, ctx()), 'PAYMENT_LIMIT'); });
test('exam editing invalidates review and never trusts caller citation changes', () => { let s = applyContent(state(), 'content.generate', config, ctx()); const d = s.drafts[0]; s = applyContent(s, 'content.exam.review', { draftId: d.id }, ctx()); const edited = structuredClone(d.questions); edited[0].text[0] = 'Edited question'; edited[0].citation = { materialId: 'invented', page: 12 }; s = applyContent(s, 'content.exam.edit', { draftId: d.id, questions: edited }, ctx()); assert.equal(s.drafts[0].status, 'draft'); assert.equal(s.drafts[0].questions[0].citation.materialId, 'm1'); assert.equal(s.drafts[0].questions[0].citation.page, null); throwsCode(() => examExportModel(s.drafts[0]), 'REVIEW_REQUIRED'); });

test('branded exam print HTML includes EduFlow logo, theme tokens, student box, and escapes center name without leaking answers', () => {
  let s = applyContent(state(), 'content.generate', config, ctx());
  const d = s.drafts[0];
  s = applyContent(s, 'content.exam.review', { draftId: d.id }, ctx());
  const reviewed = s.drafts[0];
  const studentModel = examExportModel(reviewed, { lang: 'en', variant: 'A', audience: 'student' });
  const studentHtml = buildExamPrintHtml(studentModel, { centerName: 'Nile <Center>' });
  assert.match(studentHtml, /viewBox="7 13 79 70"/);
  assert.match(studentHtml, /Nile &lt;Center&gt;/);
  assert.match(studentHtml, /--ef-primary:\s*#315DA8/);
  assert.match(studentHtml, /class="student-box"/);
  assert.match(studentHtml, /id="print"/);
  assert.equal(studentHtml.includes('class="key-box"'), false);
  for (const q of reviewed.questions) assert.equal(studentHtml.includes(q.explanation[0]), false);

  const keyModel = examExportModel(reviewed, { lang: 'ar', variant: 'B', audience: 'key' });
  const keyHtml = buildExamPrintHtml(keyModel, { centerName: 'مركز النيل' });
  assert.match(keyHtml, /dir="rtl"/);
  assert.match(keyHtml, /class="key-box"/);
  assert.match(keyHtml, /مركز النيل/);
  assert.equal(keyHtml.includes('class="student-box"'), false);
});
