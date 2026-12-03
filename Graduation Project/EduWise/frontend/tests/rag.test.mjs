import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setupAccounts } from '../server/accounts.mjs';
import { createRagRoutes, uploadMode } from '../server/routes/rag.mjs';
import { applyWorkspaceCommand, freshWorkspace, workspaceResponse, workspaceUser } from '../server/workspace.mjs';
import { commitWorkspaceCommand } from '../src/data/commands.js';
import { blobFileName } from '../src/data/ragApi.js';
import { RAG_DIFFICULTIES, RAG_QUESTION_TYPES, applyContent, examVariant, ragRequest, ragResultQuestions, serverInput } from '../src/domain/content.js';
import { DomainError, MAX_PDF_BYTES, createWorkspace, requireRule, validateWorkspace } from '../src/domain/workspace.js';
import { examExportModel } from '../src/utils/exports.js';

const now = '2026-11-02T09:00:00.000Z';
let sequence = 0;
const ctx = (role = 'teacher') => ({ id: `id-${++sequence}`, now, role, actorId: `user-${role}` });
const throwsCode = (fn, code) => assert.throws(fn, error => error.code === code, `expected ${code}`);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const UPSTREAM = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const LOCAL_PATH = 'uploads/local/user-teacher/source-1.pdf';

// The shape the Python API returns (src/backend/services/rag_exam_service.py: to_web_question).
function aiResult() {
  const pair = (en, ar) => [en, ar];
  return {
    subject: 'Physics', difficulty: 'Normal', questions_per_type: 2, chunks_count: 4,
    sections: [
      { type: 'mcq', label: 'MCQ', questions: [
        { id: 'mcq-1', type: 'mcq', marks: 2, text: pair('What does Newton’s second law relate?', 'بماذا يربط قانون نيوتن الثاني؟'), answer: pair('Option B', 'الخيار B'), choices: ['A', 'B', 'C', 'D'].map(k => ({ id: k, label: pair(`Option ${k}`, `الخيار ${k}`) })), correct_choice_id: 'B' },
        { id: 'mcq-2', type: 'mcq', marks: 1, text: pair('Broken', 'مكسور'), answer: pair('A', 'A'), choices: [{ id: 'A', label: pair('Only one', 'واحد') }], correct_choice_id: 'A' },
      ] },
      { type: 'true_false', label: 'True/False', questions: [
        { id: 'true_false-1', type: 'true_false', marks: 1, text: pair('Friction opposes motion.', 'الاحتكاك يعاكس الحركة.'), answer: pair('True - friction acts against motion.', 'صح - الاحتكاك يعاكس الحركة.'), correct: true },
      ] },
      { type: 'short_answer', label: 'Short Answer', questions: [
        { id: 'short_answer-1', type: 'short_answer', marks: 3, text: pair('Define velocity.', 'عرّف السرعة المتجهة.'), answer: pair('Rate of change of displacement.', 'معدل تغير الإزاحة.') },
      ] },
      { type: 'fill_blank', label: 'Fill in the Blanks', questions: [
        { id: 'fill_blank-1', type: 'fill_blank', marks: 1, text: pair('Force equals mass times ____.', 'القوة تساوي الكتلة في ____.'), answer: pair('acceleration', 'العجلة') },
      ] },
      { type: 'descriptive', label: 'Descriptive', questions: [
        { id: 'descriptive-1', type: 'descriptive', marks: 5, text: pair('Explain inertia with an example.', 'اشرح القصور الذاتي بمثال.'), answer: pair('Objects keep their state of motion unless a net force acts.', 'يحتفظ الجسم بحالته الحركية ما لم تؤثر عليه قوة محصلة.') },
      ] },
    ],
    shortfalls: { true_false: 1 },
    metrics: { generated: 6 },
  };
}
const examRequest = { difficulty: 'challenge', questionTypes: ['descriptive', 'mcq', 'true_false', 'short_answer', 'fill_blank'], count: 2, subject: 'Physics' };
const canonicalRequest = ragRequest(examRequest);

function storedMaterial(state, role = 'teacher', path = LOCAL_PATH) {
  return applyContent(state, 'content.material.stored', serverInput({ storage: 'local', path, size: PDF.length, name: 'Motion notes.pdf', subject: 'physics', grade: '12' }), ctx(role));
}
function ragDraftState() {
  let s = storedMaterial(createWorkspace(now));
  const materialId = s.materials[0].id;
  const jobId = `rag-${UPSTREAM}`;
  s = applyContent(s, 'content.rag.start', serverInput({ materialId, request: examRequest, jobId }), ctx());
  s = applyContent(s, 'content.rag.submitted', serverInput({ jobId, upstreamJobId: UPSTREAM }), ctx());
  s = applyContent(s, 'content.rag.complete', serverInput({ jobId }, { result: aiResult() }), ctx());
  return { s, materialId, draft: s.drafts[0] };
}

test('difficulty and question types map to the AI API labels; requests are validated and canonical', () => {
  assert.deepEqual(RAG_DIFFICULTIES, { foundation: 'Normal', mixed: 'Difficult', challenge: 'Nightmare' });
  assert.deepEqual(Object.values(RAG_QUESTION_TYPES), ['MCQ', 'True/False', 'Short Answer', 'Fill in the Blanks', 'Descriptive']);
  assert.deepEqual(ragRequest({ ...examRequest, subject: '  Physics ' }), { difficulty: 'challenge', questionTypes: ['mcq', 'true_false', 'short_answer', 'fill_blank', 'descriptive'], count: 2, subject: 'Physics' });
  for (const bad of [{ difficulty: 'hard' }, { questionTypes: [] }, { questionTypes: ['essay'] }, { count: 0 }, { count: 11 }, { count: 2.5 }]) throwsCode(() => ragRequest({ ...examRequest, ...bad }), 'UNSUPPORTED_REQUEST');
  throwsCode(() => ragRequest({ ...examRequest, subject: ' ' }), 'VALIDATION');
  throwsCode(() => ragRequest({ ...examRequest, subject: 'x'.repeat(121) }), 'VALIDATION');
});

test('AI results become typed draft questions; malformed and missing items are shortfalls', () => {
  const { questions, shortfalls } = ragResultQuestions(aiResult(), canonicalRequest);
  assert.deepEqual(questions.map(q => [q.id, q.type, q.marks]), [['question-1', 'mcq', 2], ['question-2', 'true_false', 1], ['question-3', 'short_answer', 3], ['question-4', 'fill_blank', 1], ['question-5', 'descriptive', 5]]);
  assert.equal(questions[0].correctChoiceId, 'B');
  assert.deepEqual(questions[0].choices.map(c => c.id), ['A', 'B', 'C', 'D']);
  assert.equal('answer' in questions[0], false);
  assert.equal(questions[1].correct, true);
  assert.deepEqual(questions[2].answer, ['Rate of change of displacement.', 'معدل تغير الإزاحة.']);
  assert.deepEqual(shortfalls, { mcq: 1, true_false: 1, short_answer: 1, fill_blank: 1, descriptive: 1 });
  const noMarks = aiResult(); delete noMarks.sections[4].questions[0].marks;
  assert.equal(ragResultQuestions(noMarks, canonicalRequest).questions.at(-1).marks, 5);
  const oneMcq = { questionTypes: ['mcq'], count: 1 };
  assert.deepEqual(ragResultQuestions({ sections: 'nope' }, oneMcq), { questions: [], shortfalls: { mcq: 1 } });
  assert.deepEqual(ragResultQuestions(null, oneMcq), { questions: [], shortfalls: { mcq: 1 } });
  assert.deepEqual(ragResultQuestions(aiResult(), oneMcq), { questions: [questions[0]], shortfalls: {} });
});

test('drafts validate all five question types and keep legacy multiple choice working', () => {
  const { s } = ragDraftState();
  validateWorkspace(JSON.parse(JSON.stringify(s)));
  const broken = [
    q => { q.type = 'essay'; }, q => { q.marks = 0; }, q => { q.marks = 1.5; }, q => { q.text = ['only one']; },
    q => { q.text[0] = ' '; }, q => { q.citation.materialId = 'm1'; }, q => { q.citation.verification = 'demo-only'; },
  ];
  for (const mutate of broken) { const copy = structuredClone(s); mutate(copy.drafts[0].questions[2]); throwsCode(() => validateWorkspace(copy), 'CORRUPT'); }
  const byType = {
    mcq: q => { q.choices.pop(); }, true_false: q => { q.correct = 'true'; }, short_answer: q => { delete q.answer; },
    fill_blank: q => { q.answer = ['x']; }, descriptive: q => { q.answer = 'x'; },
  };
  for (const [type, mutate] of Object.entries(byType)) {
    const copy = structuredClone(s); mutate(copy.drafts[0].questions.find(q => q.type === type));
    throwsCode(() => validateWorkspace(copy), 'CORRUPT');
  }
  // Questions saved before typed questions existed have no type and are multiple choice.
  let legacy = applyContent(createWorkspace(now), 'content.generate', { materialIds: ['m1'], subject: 'physics', grade: '12', topic: 'all', difficulty: 'mixed', questionType: 'mcq', count: 3, purpose: 'exam' }, ctx());
  assert.equal(legacy.drafts[0].questions.some(q => 'type' in q || 'marks' in q), false);
  validateWorkspace(legacy);
  const edited = structuredClone(legacy.drafts[0].questions); edited[0].explanation[0] = 'Edited explanation';
  legacy = applyContent(legacy, 'content.exam.edit', { draftId: legacy.drafts[0].id, questions: edited }, ctx());
  assert.deepEqual(Object.keys(legacy.drafts[0].questions[0]).sort(), ['choices', 'citation', 'correctChoiceId', 'explanation', 'id', 'text']);
  assert.equal(legacy.drafts[0].questions[0].explanation[0], 'Edited explanation');
  const noExplanation = structuredClone(legacy); delete noExplanation.drafts[0].questions[0].explanation;
  validateWorkspace(noExplanation);
});

test('variants reverse order for B and C and rotate options only for multiple choice', () => {
  const { draft } = ragDraftState();
  const a = examVariant(draft.questions, 'A'), b = examVariant(draft.questions, 'B'), c = examVariant(draft.questions, 'C');
  assert.deepEqual(a, draft.questions);
  assert.deepEqual(b.map(q => q.id), draft.questions.map(q => q.id).reverse());
  const mcqB = b.find(q => q.type === 'mcq'), mcqC = c.find(q => q.type === 'mcq');
  assert.deepEqual(mcqB.choices.map(x => x.id), ['B', 'C', 'D', 'A']);
  assert.deepEqual(mcqC.choices.map(x => x.id), ['C', 'D', 'A', 'B']);
  assert.equal(mcqB.correctChoiceId, 'B');
  for (const variant of [b, c]) for (const q of variant.filter(x => x.type !== 'mcq')) assert.deepEqual(q, draft.questions.find(x => x.id === q.id));
  assert.throws(() => examVariant(draft.questions, 'D'));
});

test('edits are validated per type and never trust client types, IDs or citations', () => {
  const { s, draft, materialId } = ragDraftState();
  const edit = (change, state = s) => {
    const questions = structuredClone(draft.questions); change(questions);
    return applyContent(state, 'content.exam.edit', { draftId: draft.id, questions }, ctx());
  };
  const next = edit(qs => {
    qs[0].text[0] = 'Edited stem'; qs[0].correctChoiceId = 'D'; qs[0].marks = 4; qs[0].citation = { materialId: 'invented', verification: 'verified' };
    qs[1].correct = false; qs[1].answer[0] = 'False - edited.';
    qs[2].type = 'mcq'; qs[2].answer[1] = 'إجابة معدلة';
    qs[4].answer[0] = 'Edited model answer';
  });
  const [mcq, tf, short, , descriptive] = next.drafts[0].questions;
  assert.equal(mcq.text[0], 'Edited stem'); assert.equal(mcq.correctChoiceId, 'D'); assert.equal(mcq.marks, 4);
  assert.deepEqual(mcq.citation, { materialId, verification: 'rag' });
  assert.equal(tf.correct, false); assert.equal(tf.answer[0], 'False - edited.');
  assert.equal(short.type, 'short_answer'); assert.equal(short.answer[1], 'إجابة معدلة');
  assert.equal(descriptive.answer[0], 'Edited model answer');
  assert.equal(next.drafts[0].status, 'draft');
  for (const bad of [
    qs => { qs[0].choices[0].id = 'Z'; }, qs => { qs[0].correctChoiceId = 'E'; }, qs => { qs[0].choices[2].label[0] = ' '; },
    qs => { qs[1].correct = 'yes'; }, qs => { qs[2].answer = ['', 'x']; }, qs => { qs[3].text[1] = ''; },
    qs => { qs[4].marks = 101; }, qs => { qs[4].marks = null; },
    qs => { qs[4].answer[0] = 'x'.repeat(4001); }, qs => { qs[0].id = 'question-99'; },
  ]) throwsCode(() => edit(bad), 'VALIDATION');
  throwsCode(() => applyContent(s, 'content.exam.edit', { draftId: draft.id, questions: draft.questions.slice(1) }, ctx()), 'VALIDATION');
  const partial = { draftId: draft.id, expectedVersion: 0, questionUpdates: [{ ...draft.questions[0], marks: 4 }] };
  const updated = applyContent(s, 'content.exam.edit', partial, ctx());
  assert.equal(updated.drafts[0].editVersion, 1);
  assert.equal(updated.drafts[0].questions[0].marks, 4);
  assert.deepEqual(updated.drafts[0].questions.slice(1), draft.questions.slice(1));
  throwsCode(() => applyContent(updated, 'content.exam.edit', partial, ctx()), 'CONFLICT');
  throwsCode(() => applyContent(updated, 'content.exam.review', { draftId: draft.id, expectedVersion: 0 }, ctx()), 'CONFLICT');
});

test('upload, start and AI-result commands are server-only and owner-scoped', () => {
  const base = createWorkspace(now);
  const stored = { storage: 'local', path: LOCAL_PATH, size: PDF.length, name: 'Motion notes.pdf', subject: 'physics', grade: '12' };
  // JSON cannot carry the server marker, so /api/workspace/commands cannot run these commands.
  const jobId = `rag-${UPSTREAM}`;
  for (const [command, input] of [['content.material.stored', stored], ['content.rag.start', { materialId: 'm1', request: examRequest, jobId }], ['content.rag.submitted', { jobId, upstreamJobId: UPSTREAM }], ['content.rag.complete', { jobId, result: aiResult() }], ['content.rag.fail', { jobId, code: 'JOB_LOST' }]]) {
    throwsCode(() => applyContent(base, command, input, ctx()), 'FORBIDDEN');
    throwsCode(() => applyContent(base, command, JSON.parse(JSON.stringify(serverInput(input))), ctx()), 'FORBIDDEN');
    throwsCode(() => commitWorkspaceCommand(base, command, JSON.parse(JSON.stringify(input)), { role: 'teacher', actorId: 'user-teacher', idempotencyKey: 'k', expectedRevision: 0, now: () => now, uuid: () => 'u', contentOperation: applyContent }), 'FORBIDDEN');
  }
  throwsCode(() => applyContent(base, 'content.material.stored', serverInput(stored), ctx('secretary')), 'FORBIDDEN');
  for (const bad of [{ path: 'uploads/local/user-admin/x.pdf' }, { storage: 'blob' }, { path: 'uploads/production/user-teacher/x.pdf' }, { path: 'uploads/local/user-teacher/../x.pdf' }, { path: 'elsewhere/x.pdf' }, { storage: 'demo-bank' }]) {
    throwsCode(() => applyContent(base, 'content.material.stored', serverInput({ ...stored, ...bad }), ctx()), 'UPLOAD_PATH');
  }
  for (const bad of [{ size: 0 }, { size: MAX_PDF_BYTES + 1 }, { name: 'notes.docx' }, { name: `${'x'.repeat(200)}.pdf` }]) throwsCode(() => applyContent(base, 'content.material.stored', serverInput({ ...stored, ...bad }), ctx()), 'PDF_LIMIT');
  let s = applyContent(base, 'content.material.stored', serverInput(stored), ctx());
  const material = s.materials[0];
  assert.deepEqual([material.storage, material.status, material.createdBy, material.citationType, material.title], ['local', 'ready', 'user-teacher', 'rag', ['Motion notes.pdf', 'Motion notes.pdf']]);
  throwsCode(() => applyContent(s, 'content.material.stored', serverInput(stored), ctx()), 'DUPLICATE_MATERIAL');
  validateWorkspace(s);
  // Validation rejects a stored material whose path belongs to someone else.
  const forged = structuredClone(s); forged.materials[0].createdBy = 'user-admin'; throwsCode(() => validateWorkspace(forged), 'CORRUPT');

  throwsCode(() => applyContent(s, 'content.rag.start', serverInput({ materialId: 'm1', request: examRequest, jobId }), ctx()), 'NOT_READY');
  throwsCode(() => applyContent(s, 'content.rag.start', serverInput({ materialId: material.id, request: examRequest, jobId: 'bad id' }), ctx()), 'VALIDATION');
  const start = serverInput({ materialId: material.id, request: examRequest, jobId });
  s = applyContent(s, 'content.rag.start', start, ctx());
  assert.equal(s.jobs[0].status, 'queued');
  throwsCode(() => applyContent(s, 'content.rag.start', start, ctx()), 'DUPLICATE_REQUEST');
  throwsCode(() => applyContent(s, 'content.rag.submitted', serverInput({ jobId, upstreamJobId: 'bad id' }), ctx()), 'VALIDATION');
  s = applyContent(s, 'content.rag.submitted', serverInput({ jobId, upstreamJobId: UPSTREAM }), ctx());
  const job = s.jobs[0];
  assert.deepEqual([job.id, job.status, job.source, job.draftId, job.request.difficulty], [`rag-${UPSTREAM}`, 'running', 'rag', null, 'challenge']);
  validateWorkspace(s);

  // The administrator may finish a teacher's job; the draft still belongs to the teacher.
  const done = applyContent(s, 'content.rag.complete', serverInput({ jobId: job.id }, { result: aiResult() }), ctx('admin'));
  const draft = done.drafts[0];
  assert.deepEqual([draft.id, draft.provenance, draft.createdBy, draft.jobId, draft.status], [`${job.id}-draft`, 'rag', 'user-teacher', job.id, 'draft']);
  assert.deepEqual(draft.questions.map(q => q.citation), draft.questions.map(() => ({ materialId: material.id, verification: 'rag' })));
  assert.deepEqual(draft.questions.map(({ citation, ...q }) => q), ragResultQuestions(aiResult(), canonicalRequest).questions);
  assert.deepEqual([done.jobs[0].status, done.jobs[0].draftId], ['succeeded', draft.id]);
  throwsCode(() => applyContent(done, 'content.rag.complete', serverInput({ jobId: job.id }, { result: aiResult() }), ctx()), 'JOB_FINISHED');
  validateWorkspace(done);

  const empty = applyContent(s, 'content.rag.complete', serverInput({ jobId: job.id }, { result: { sections: [] } }), ctx());
  assert.deepEqual([empty.jobs[0].status, empty.jobs[0].failure, empty.drafts.length], ['failed', 'NO_QUESTIONS', 0]);
  const failed = applyContent(s, 'content.rag.fail', serverInput({ jobId: job.id, code: 'JOB_LOST' }), ctx());
  assert.deepEqual([failed.jobs[0].status, failed.jobs[0].failure], ['failed', 'JOB_LOST']);
  throwsCode(() => applyContent(s, 'content.rag.fail', serverInput({ jobId: job.id, code: 'not a code' }), ctx()), 'VALIDATION');
  // Another teacher-scoped account cannot touch the job; the secretary has no content rights.
  throwsCode(() => applyContent(s, 'content.rag.fail', serverInput({ jobId: job.id, code: 'JOB_LOST' }), ctx('secretary')), 'FORBIDDEN');
});

test('exports render all five types; student copies never include answers', () => {
  let { s, draft } = ragDraftState();
  throwsCode(() => examExportModel(draft), 'REVIEW_REQUIRED');
  s = applyContent(s, 'content.exam.review', { draftId: draft.id }, ctx());
  const reviewed = s.drafts[0];
  for (const lang of ['en', 'ar']) for (const variant of ['A', 'B', 'C']) {
    const student = examExportModel(reviewed, { lang, variant, audience: 'student' });
    const text = JSON.stringify(student);
    assert(!/Answer:|Answer key|نموذج الإجابة|الإجابة:|Model answer|correctChoiceId/.test(text), `${lang}-${variant} student copy leaks the key`);
    for (const q of reviewed.questions) if (q.answer) assert(!text.includes(q.answer[lang === 'ar' ? 1 : 0]));
    assert.equal(student.items.length, 5);
    assert.deepEqual(student.items.filter(i => i.section).map(i => i.type), variant === 'A' ? ['mcq', 'true_false', 'short_answer', 'fill_blank', 'descriptive'] : ['descriptive', 'fill_blank', 'short_answer', 'true_false', 'mcq']);
  }
  const student = examExportModel(reviewed, { audience: 'student' });
  assert.equal(student.items[0].text, 'What does Newton’s second law relate? (2 marks)');
  assert.deepEqual(student.items[0].choices, ['A) Option A', 'B) Option B', 'C) Option C', 'D) Option D']);
  assert.deepEqual(student.items[1].choices, ['True / False']);
  assert.deepEqual([student.items[2].lines, student.items[3].lines, student.items[4].lines], [2, 1, 5]);
  const key = examExportModel(reviewed, { audience: 'key', variant: 'B' });
  const mcq = key.items.find(i => i.type === 'mcq');
  assert.equal(mcq.answer, 'A) Option B');
  assert.equal(key.items.find(i => i.type === 'true_false').answer, 'True');
  assert.deepEqual(key.items.filter(i => i.modelAnswer).map(i => i.type), ['descriptive', 'fill_blank', 'short_answer']);
  assert.equal(key.creator, 'EduFlow AI');
  const arabic = examExportModel(reviewed, { audience: 'key', lang: 'ar' });
  assert.equal(arabic.items[1].answer, 'صح');
  assert.equal(arabic.items[2].text, 'عرّف السرعة المتجهة. (الدرجة: 3)');
});

// ---- Route module with fake AI, Blob and workspace -------------------------------------------

const AI_ENV = { EDUWISE_AI_API_URL: 'http://ai.test', EDUWISE_RAG_TOKEN: 'rag-secret' };
const HTTP_STATUS = { FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, PAYLOAD_TOO_LARGE: 413, JSON_REQUIRED: 415, QUEUE_FULL: 429, AI_UNAVAILABLE: 503, AI_NOT_CONFIGURED: 503, AI_TIMEOUT: 504 };

function memoryWorkspace() {
  let state = freshWorkspace(), queue = Promise.resolve();
  const writes = [];
  return {
    writes,
    get state() { return state; },
    user: role => workspaceUser(state, `user-${role}`),
    read: user => workspaceResponse(state, user),
    execute(user, command, input, options) {
      const work = queue.then(() => {
        const next = applyWorkspaceCommand(state, user, command, input, options);
        if (next !== state) { writes.push(command); state = next; }
        return workspaceResponse(state, user);
      });
      queue = work.catch(() => {});
      return work;
    },
  };
}

async function readJson(request) {
  if (request.headers['content-type'] !== 'application/json') throw new DomainError('JSON_REQUIRED');
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Mirrors server/http.mjs: false means 404, thrown domain errors become { error: { code } }.
async function invoke(handle, { method = 'GET', path, user, workspace, headers = {}, body, json, defer }) {
  const chunks = json !== undefined ? [Buffer.from(JSON.stringify(json))] : body === undefined ? [] : Array.isArray(body) ? body : [body];
  const request = Object.assign(Readable.from(chunks), { method, headers: { ...(json !== undefined && { 'content-type': 'application/json' }), ...headers } });
  const response = {};
  const url = new URL(path, 'http://localhost');
  const send = (_response, status, payload) => Object.assign(response, { status, body: payload });
  try {
    const handled = await handle({ request, response, route: `${method} ${url.pathname}`, url, user, workspace, readBody: readJson, send, requireRule, DomainError, defer });
    if (handled === false) return { status: 404, body: { error: { code: 'NOT_FOUND' } } };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return { status: HTTP_STATUS[error.code] ?? 422, body: { error: { code: error.code } } };
  }
  return response;
}
const outcome = response => [response.status, response.body?.error?.code];

function fakeAi(reply) {
  const calls = [];
  return {
    calls,
    async callAi(path, options) {
      calls.push({ path, ...options });
      const result = await reply(path, options, calls.length);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

function pdfUpload(handle, workspace, user, {
  body = PDF, key = 'upload-1', name = 'فيزياء الفصل 1.pdf', grade = '12', headers = {},
} = {}) {
  const boundary = 'eduwise-test-upload';
  const metadata = [
    `--${boundary}\r\nContent-Disposition: form-data; name="subject"\r\n\r\nphysics`,
    `--${boundary}\r\nContent-Disposition: form-data; name="grade"\r\n\r\n${grade}`,
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`,
  ].join('\r\n');
  const chunks = [Buffer.from(metadata), ...(Array.isArray(body) ? body : [body]), Buffer.from(`\r\n--${boundary}--\r\n`)];
  return invoke(handle, {
    method: 'POST', path: '/api/rag/materials', user, workspace, body: chunks,
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      ...(!Array.isArray(body) && { 'content-length': String(chunks.reduce((size, chunk) => size + chunk.length, 0)) }),
      ...(key && { 'idempotency-key': key }), ...headers,
    },
  });
}

test('upload mode follows the deployment and config never exposes secrets', async () => {
  assert.deepEqual(uploadMode({}), { upload: 'local', scope: 'local', flow: null });
  assert.deepEqual(uploadMode({ VERCEL: '1', BLOB_READ_WRITE_TOKEN: 't' }), { upload: 'blob', scope: 'production', flow: 'client-token' });
  assert.deepEqual(uploadMode({ VERCEL: '1', VERCEL_ENV: 'preview', BLOB_STORE_ID: 's' }), { upload: 'blob', scope: 'preview', flow: 'presigned' });
  assert.deepEqual(uploadMode({ VERCEL: '1' }), { upload: 'unavailable', scope: 'production', flow: null });

  const workspace = memoryWorkspace();
  const config = (env, role = 'teacher') => invoke(createRagRoutes({ env }), { path: '/api/rag/config', user: workspace.user(role), workspace });
  assert.deepEqual((await config({ ...AI_ENV })).body, { upload: 'local', blobFlow: null, uploadPrefix: 'uploads/local/user-teacher/', maxBytes: MAX_PDF_BYTES, generation: true });
  const blob = await config({ VERCEL: '1', BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_secret', EDUWISE_RAG_TOKEN: 'rag-secret' });
  assert.deepEqual(blob.body, { upload: 'blob', blobFlow: 'client-token', uploadPrefix: 'uploads/production/user-teacher/', maxBytes: MAX_PDF_BYTES, generation: false });
  assert(!JSON.stringify(blob.body).includes('secret'));
  assert.equal((await config({ VERCEL: '1' }, 'admin')).body.uploadPrefix, null);
  assert.deepEqual(outcome(await config({}, 'secretary')), [403, 'FORBIDDEN']);
  // Unknown /api/rag routes and malformed job IDs are left to the server's 404.
  const handle = createRagRoutes({ env: {} });
  for (const [method, path] of [['GET', '/api/rag/exams/x'], ['GET', '/api/rag/nothing'], ['DELETE', '/api/rag/materials'], ['GET', '/api/rag/exams/rag-short']]) {
    assert.deepEqual(outcome(await invoke(handle, { method, path, user: workspace.user('secretary'), workspace })), [404, 'NOT_FOUND']);
  }
});

test('local uploads stream to the data folder with size, header and replay checks', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eduwise-rag-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workspace = memoryWorkspace(), teacher = workspace.user('teacher');
  const handle = createRagRoutes({ env: {}, dataDir });
  const files = async () => readdir(join(dataDir, 'uploads', 'local', 'user-teacher')).catch(() => []);

  assert.deepEqual(outcome(await pdfUpload(handle, workspace, workspace.user('secretary'))), [403, 'FORBIDDEN']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { body: Buffer.from('%PDX-1.7 not a pdf') })), [422, 'PDF_HEADER']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { headers: { 'content-type': 'application/pdf' } })), [415, 'MULTIPART_REQUIRED']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { body: Buffer.alloc(0) })), [422, 'PDF_HEADER']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { name: 'notes.docx' })), [422, 'PDF_LIMIT']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { headers: { 'content-type': 'multipart/form-data' } })), [422, 'VALIDATION']);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { headers: { 'content-length': String(MAX_PDF_BYTES + 16 * 1024 + 1) } })), [413, 'PDF_TOO_LARGE']);
  // Without a declared length the stream is cut off at the limit and the partial file removed.
  const oversized = Buffer.alloc(MAX_PDF_BYTES + 1); PDF.copy(oversized);
  const chunks = Array.from({ length: 16 }, (_, i) => oversized.subarray(i * 1024 * 1024, (i + 1) * 1024 * 1024));
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { body: chunks })), [413, 'PDF_TOO_LARGE']);
  assert.deepEqual(await files(), []);
  assert.deepEqual(workspace.writes, []);

  const created = await pdfUpload(handle, workspace, teacher);
  assert.equal(created.status, 201);
  const { material } = created.body;
  assert.match(material.path, /^uploads\/local\/user-teacher\/[0-9a-f-]{36}\.pdf$/);
  assert.deepEqual([material.storage, material.status, material.bytes, material.title[0], material.subject, material.grade], ['local', 'ready', PDF.length, 'فيزياء الفصل 1.pdf', 'physics', '12']);
  assert.deepEqual(await readFile(join(dataDir, material.path)), PDF);
  const replay = await pdfUpload(handle, workspace, teacher);
  assert.deepEqual([replay.status, replay.body.material.id], [200, material.id]);
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { grade: '11' })), [409, 'IDEMPOTENCY_CONFLICT']);
  const changedFile = Buffer.from(PDF);
  changedFile[PDF.length - 1] = 0;
  assert.deepEqual(outcome(await pdfUpload(handle, workspace, teacher, { body: changedFile })), [409, 'IDEMPOTENCY_CONFLICT']);
  assert.equal((await files()).length, 1);
  assert.equal(workspace.state.materials.filter(m => m.storage === 'local').length, 1);
  const raced = await Promise.all([pdfUpload(handle, workspace, teacher, { key: 'upload-race' }), pdfUpload(handle, workspace, teacher, { key: 'upload-race' })]);
  assert.deepEqual(raced.map(value => value.status).sort(), [200, 201]);
  assert.equal(raced[0].body.material.id, raced[1].body.material.id);
  assert.equal((await files()).length, 2);
  // JSON registration belongs to Blob mode only.
  assert.deepEqual(outcome(await invoke(handle, { method: 'POST', path: '/api/rag/upload-token', user: teacher, workspace, json: { type: 'blob.generate-client-token', payload: {} } })), [503, 'UPLOAD_UNAVAILABLE']);
});

test('Blob uploads: tokens are scoped to the user folder, and registration verifies the stored file', async () => {
  const workspace = memoryWorkspace(), teacher = workspace.user('teacher');
  const blobs = new Map([['uploads/production/user-teacher/notes-Ab12Cd.pdf', PDF], ['uploads/production/user-teacher/fake-Zz99.pdf', Buffer.from('hello world')]]);
  const deleted = [], seen = {};
  const blob = {
    async get(path, options) {
      assert.deepEqual([options.access, options.useCache], ['private', false]);
      const bytes = blobs.get(path);
      return bytes ? { statusCode: 200, stream: new Blob([bytes]).stream(), blob: { size: bytes.length } } : null;
    },
    async del(path) { deleted.push(path); blobs.delete(path); },
    async handleUpload(options) {
      seen.handleUpload = options;
      const { pathname, multipart } = options.body.payload;
      return { type: 'blob.generate-client-token', clientToken: 'scoped-client-token', options: await options.onBeforeGenerateToken(pathname, null, multipart) };
    },
    async issueSignedToken(options) { seen.issueSignedToken = options; return { delegationToken: 'd', clientSigningToken: 'c' }; },
    async handleUploadPresigned(options) {
      seen.handleUploadPresigned = options;
      const { pathname, multipart } = options.body.payload;
      const { token, urlOptions } = await options.getSignedToken(pathname, null, multipart);
      return { type: 'blob.generate-presigned-url', presignedUrlPayload: { token: token.delegationToken, urlOptions } };
    },
  };
  const env = { VERCEL: '1', BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_secret' };
  const handle = createRagRoutes({ env, blob, now: () => 1_000 });
  const token = (payload, type = 'blob.generate-client-token', h = handle, user = teacher) => invoke(h, { method: 'POST', path: '/api/rag/upload-token', user, workspace, json: { type, payload } });

  const granted = await token({ pathname: 'uploads/production/user-teacher/notes.pdf', multipart: false, clientPayload: null });
  assert.equal(granted.status, 200);
  assert.deepEqual(granted.body.options, { allowedContentTypes: ['application/pdf'], maximumSizeInBytes: MAX_PDF_BYTES, addRandomSuffix: true, validUntil: 1_000 + 10 * 60_000 });
  assert.equal(seen.handleUpload.token, 'vercel_blob_rw_secret');
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-admin/notes.pdf', multipart: false })), [403, 'UPLOAD_PATH']);
  assert.deepEqual(outcome(await token({ pathname: 'uploads/preview/user-teacher/notes.pdf', multipart: false })), [403, 'UPLOAD_PATH']);
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-teacher/notes.exe', multipart: false })), [403, 'UPLOAD_PATH']);
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-teacher/notes.pdf', multipart: true })), [422, 'VALIDATION']);
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-teacher/notes.pdf' }, 'blob.upload-completed')), [422, 'VALIDATION']);
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-secretary/notes.pdf' }, undefined, handle, workspace.user('secretary'))), [403, 'FORBIDDEN']);

  // Without a read-write token, the store's OIDC access signs a one-path PUT URL instead.
  const presigned = createRagRoutes({ env: { VERCEL: '1', VERCEL_ENV: 'preview', BLOB_STORE_ID: 'store_1' }, blob, now: () => 1_000 });
  const url = await token({ pathname: 'uploads/preview/user-teacher/notes.pdf', multipart: false }, 'blob.generate-presigned-url', presigned);
  assert.equal(url.status, 200);
  assert.deepEqual(seen.issueSignedToken, { pathname: 'uploads/preview/user-teacher/notes.pdf', operations: ['put'], validUntil: 1_000 + 10 * 60_000, allowedContentTypes: ['application/pdf'], maximumSizeInBytes: MAX_PDF_BYTES });
  assert.deepEqual(url.body.presignedUrlPayload.urlOptions, { allowedContentTypes: ['application/pdf'], maximumSizeInBytes: MAX_PDF_BYTES, addRandomSuffix: true });
  assert.equal(typeof seen.handleUploadPresigned.webhookPublicKey, 'string');
  assert.deepEqual(outcome(await token({ pathname: 'uploads/production/user-teacher/notes.pdf', multipart: false }, 'blob.generate-presigned-url', presigned)), [403, 'UPLOAD_PATH']);

  const register = (pathname, user = teacher, key) => invoke(handle, { method: 'POST', path: '/api/rag/materials', user, workspace, headers: key ? { 'idempotency-key': key } : {}, json: { pathname, name: 'Notes.pdf', subject: 'physics', grade: '11' } });
  assert.deepEqual(outcome(await register('uploads/production/user-admin/notes-Ab12Cd.pdf')), [403, 'UPLOAD_PATH']);
  assert.deepEqual(outcome(await register('uploads/local/user-teacher/notes-Ab12Cd.pdf')), [403, 'UPLOAD_PATH']);
  assert.deepEqual(outcome(await register('uploads/production/user-teacher/missing.pdf')), [404, 'UPLOAD_MISSING']);
  assert.deepEqual(outcome(await register('uploads/production/user-teacher/fake-Zz99.pdf')), [422, 'PDF_HEADER']);
  assert.deepEqual(deleted, ['uploads/production/user-teacher/fake-Zz99.pdf']);
  assert.deepEqual(outcome(await invoke(handle, { method: 'POST', path: '/api/rag/materials', user: teacher, workspace, body: PDF, headers: { 'content-type': 'application/pdf' } })), [415, 'JSON_REQUIRED']);
  const created = await register('uploads/production/user-teacher/notes-Ab12Cd.pdf', teacher, 'blob-1');
  assert.equal(created.status, 201);
  assert.deepEqual([created.body.material.storage, created.body.material.bytes, created.body.material.grade], ['blob', PDF.length, '11']);
  assert.deepEqual([(await register('uploads/production/user-teacher/notes-Ab12Cd.pdf', teacher, 'blob-1')).status, workspace.state.materials.filter(m => m.storage === 'blob').length], [200, 1]);
  assert.deepEqual(outcome(await register('uploads/production/user-teacher/notes-Ab12Cd.pdf')), [409, 'DUPLICATE_MATERIAL']);

  const unavailable = createRagRoutes({ env: { VERCEL: '1' }, blob });
  assert.deepEqual(outcome(await invoke(unavailable, { method: 'POST', path: '/api/rag/materials', user: teacher, workspace, json: {} })), [503, 'UPLOAD_UNAVAILABLE']);
});

test('exam jobs start upstream once, poll to exactly one draft, and record failures', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eduwise-rag-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workspace = memoryWorkspace(), teacher = workspace.user('teacher'), admin = workspace.user('admin');
  const upstream = new Map();
  let nextJob = 0;
  const ai = fakeAi(async (path, options) => {
    assert.deepEqual([options.token, options.baseUrl], ['rag-secret', 'http://ai.test']);
    if (options.method === 'POST') {
      const id = `${String(++nextJob).padStart(4, '0')}${'f'.repeat(28)}`;
      upstream.set(id, [{ status: 'queued' }]);
      return { job_id: id, status: 'queued', created_at: 1, started_at: null, finished_at: null };
    }
    const id = path.split('/').at(-1);
    const steps = upstream.get(id);
    if (!steps) return new DomainError('JOB_NOT_FOUND');
    const step = steps.length > 1 ? steps.shift() : steps[0];
    return step instanceof Error ? step : { job_id: id, ...step };
  });
  const handle = createRagRoutes({ env: AI_ENV, dataDir, callAi: ai.callAi });
  const material = (await pdfUpload(handle, workspace, teacher)).body.material;
  const start = (body, { user = teacher, key } = {}) => invoke(handle, { method: 'POST', path: '/api/rag/exams', user, workspace, headers: key ? { 'idempotency-key': key } : {}, json: body });
  const poll = (jobId, user = teacher) => invoke(handle, { path: `/api/rag/exams/${jobId}`, user, workspace });

  assert.deepEqual(outcome(await start({ ...examRequest, materialId: material.id }, { user: workspace.user('secretary') })), [403, 'FORBIDDEN']);
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: 'm1' })), [422, 'NOT_READY']);
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: 'unknown' })), [404, 'NOT_FOUND']);
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: material.id, count: 11 })), [422, 'UNSUPPORTED_REQUEST']);
  const unconfigured = createRagRoutes({ env: {}, dataDir, callAi: ai.callAi });
  assert.deepEqual(outcome(await invoke(unconfigured, { method: 'POST', path: '/api/rag/exams', user: teacher, workspace, json: { ...examRequest, materialId: material.id } })), [503, 'AI_NOT_CONFIGURED']);
  assert.equal(ai.calls.length, 0);

  const started = await start({ ...examRequest, materialId: material.id }, { key: 'exam-1' });
  assert.equal(started.status, 202);
  const { job } = started.body;
  assert.deepEqual([job.status, job.upstreamStatus, job.materialId, job.source], ['running', 'queued', material.id, 'rag']);
  const [call] = ai.calls;
  assert.deepEqual([call.path, call.method], ['/api/v1/rag/exams', 'POST']);
  const form = call.body;
  assert.deepEqual([form.get('subject'), form.get('difficulty'), form.get('questions_per_type')], ['Physics', 'Nightmare', '2']);
  assert.deepEqual(form.getAll('question_types'), ['MCQ', 'True/False', 'Short Answer', 'Fill in the Blanks', 'Descriptive']);
  assert.equal(form.get('file').name, 'source.pdf');
  assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), PDF);
  // A retried start with the same key returns the same job without a second AI call.
  const retried = await start({ ...examRequest, materialId: material.id }, { key: 'exam-1' });
  assert.deepEqual([retried.status, retried.body.job.id, ai.calls.length], [200, job.id, 1]);
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: material.id, count: 1 }, { key: 'exam-1' })), [409, 'IDEMPOTENCY_CONFLICT']);
  const secondInstance = createRagRoutes({ env: AI_ENV, dataDir, callAi: ai.callAi });
  const starts = await Promise.all([
    start({ ...examRequest, materialId: material.id }, { key: 'exam-race' }),
    invoke(secondInstance, { method: 'POST', path: '/api/rag/exams', user: teacher, workspace, headers: { 'idempotency-key': 'exam-race' }, json: { ...examRequest, materialId: material.id } }),
  ]);
  assert.deepEqual(starts.map(value => value.status).sort(), [200, 202]);
  assert.equal(starts[0].body.job.id, starts[1].body.job.id);
  assert.equal(ai.calls.length, 2);

  const upstreamId = job.upstreamJobId;
  upstream.get(upstreamId).push({ status: 'running' }, new DomainError('AI_UNAVAILABLE'), { status: 'succeeded', result: aiResult() });
  const writesBefore = workspace.writes.length;
  assert.deepEqual([(await poll(job.id)).body.job.upstreamStatus, (await poll(job.id)).body.job.upstreamStatus], ['queued', 'running']);
  // A temporary AI outage is an error for this poll only; the job keeps running.
  assert.deepEqual(outcome(await poll(job.id)), [503, 'AI_UNAVAILABLE']);
  assert.equal(workspace.state.jobs.find(j => j.id === job.id).status, 'running');
  assert.equal(workspace.writes.length, writesBefore);
  const done = await poll(job.id);
  assert.deepEqual([done.status, done.body.job.status, done.body.job.draftId], [200, 'succeeded', `${job.id}-draft`]);
  assert.deepEqual(done.body.job.shortfalls, { mcq: 1, true_false: 1, short_answer: 1, fill_blank: 1, descriptive: 1 });
  const callsAfterDone = ai.calls.length;
  assert.equal((await poll(job.id)).body.job.status, 'succeeded');
  assert.equal(ai.calls.length, callsAfterDone);
  const drafts = workspace.state.drafts.filter(d => d.jobId === job.id);
  assert.equal(drafts.length, 1);
  assert.deepEqual(drafts[0].questions.map(({ citation, ...q }) => q), ragResultQuestions(aiResult(), canonicalRequest).questions);

  // Two polls racing on a finished job still save one draft.
  const second = (await start({ ...examRequest, materialId: material.id, count: 1, questionTypes: ['mcq'] })).body.job;
  upstream.set(second.upstreamJobId, [{ status: 'succeeded', result: aiResult() }]);
  const raced = await Promise.all([poll(second.id), poll(second.id), poll(second.id)]);
  assert.deepEqual(raced.map(r => r.body.job.status), ['succeeded', 'succeeded', 'succeeded']);
  assert.equal(workspace.state.drafts.filter(d => d.jobId === second.id).length, 1);

  const failing = (await start({ ...examRequest, materialId: material.id })).body.job;
  upstream.set(failing.upstreamJobId, [{ status: 'failed', error: { code: 'PDF_NO_TEXT', message: 'No text' } }]);
  assert.deepEqual([(await poll(failing.id)).body.job.status, workspace.state.jobs.find(j => j.id === failing.id).failure], ['failed', 'PDF_NO_TEXT']);
  const odd = (await start({ ...examRequest, materialId: material.id })).body.job;
  upstream.set(odd.upstreamJobId, [{ status: 'failed', error: { code: 'internal trace', message: 'Traceback…' } }]);
  assert.equal((await poll(odd.id)).body.job.failure, 'GENERATION_FAILED');
  // The AI API forgets jobs on restart: an unknown upstream job is recorded as lost.
  const lost = (await start({ ...examRequest, materialId: material.id })).body.job;
  upstream.delete(lost.upstreamJobId);
  assert.deepEqual([(await poll(lost.id)).body.job.status, workspace.state.jobs.find(j => j.id === lost.id).failure], ['failed', 'JOB_LOST']);

  // Teachers only see their own jobs; the administrator can finish a teacher's job.
  const adminJob = (await start({ ...examRequest, materialId: material.id }, { user: admin })).body.job;
  assert.deepEqual(outcome(await poll(adminJob.id)), [404, 'NOT_FOUND']);
  assert.deepEqual(outcome(await poll(adminJob.id, workspace.user('secretary'))), [403, 'FORBIDDEN']);
  const teacherJob = (await start({ ...examRequest, materialId: material.id })).body.job;
  upstream.set(teacherJob.upstreamJobId, [{ status: 'succeeded', result: aiResult() }]);
  assert.equal((await poll(teacherJob.id, admin)).body.job.status, 'succeeded');
  assert.equal(workspace.state.drafts.find(d => d.jobId === teacherJob.id).createdBy, 'user-teacher');
  validateWorkspace(workspace.state);

  // A PDF that disappeared from storage cannot be sent.
  await rm(join(dataDir, material.path));
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: material.id })), [404, 'UPLOAD_MISSING']);
});

test('Vercel Cloud mode config reports generation only when defer and cloud credentials are set', async () => {
  const cloudEnv = {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_secret',
    EDUWISE_CLOUD_AI_URL: 'https://cloud-ai.test',
    EDUWISE_CLOUD_RAG_TOKEN: 'cloud-rag-secret',
  };
  const workspace = memoryWorkspace(), teacher = workspace.user('teacher');
  const deferred = [];
  const defer = promise => deferred.push(promise);

  const handle = createRagRoutes({ env: cloudEnv });
  const withDefer = await invoke(handle, { path: '/api/rag/config', user: teacher, workspace, defer });
  assert.equal(withDefer.status, 200);
  assert.deepEqual(withDefer.body, {
    upload: 'blob',
    blobFlow: 'client-token',
    uploadPrefix: 'uploads/production/user-teacher/',
    maxBytes: MAX_PDF_BYTES,
    generation: true,
  });
  assert.equal(JSON.stringify(withDefer.body).includes('cloud-rag-secret'), false);
  assert.equal(JSON.stringify(withDefer.body).includes('vercel_blob_rw_secret'), false);

  const withoutDefer = await invoke(handle, { path: '/api/rag/config', user: teacher, workspace });
  assert.equal(withoutDefer.status, 200);
  assert.equal(withoutDefer.body.generation, false);

  for (const missingKey of ['EDUWISE_CLOUD_AI_URL', 'EDUWISE_CLOUD_RAG_TOKEN']) {
    const partialEnv = { ...cloudEnv };
    delete partialEnv[missingKey];
    const partial = await invoke(createRagRoutes({ env: partialEnv }), { path: '/api/rag/config', user: teacher, workspace, defer });
    assert.equal(partial.status, 200);
    assert.equal(partial.body.generation, false);
  }
});

test('Vercel Cloud mode reserves job, defers runCloudExam to complete or fail, and marks stale cloud- jobs lost', async t => {
  const cloudEnv = {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_secret',
    EDUWISE_CLOUD_AI_URL: 'https://cloud-ai.test',
    EDUWISE_CLOUD_RAG_TOKEN: 'cloud-rag-secret',
  };
  const workspace = memoryWorkspace(), teacher = workspace.user('teacher');
  const blobPath = 'uploads/production/user-teacher/cloud-notes-Ab12.pdf';
  const signedCalls = [], presignCalls = [], deferred = [];
  const defer = promise => deferred.push(promise);

  let currentNow = Date.now();
  const blob = {
    async get(path) {
      return path === blobPath ? { statusCode: 200, stream: new Blob([PDF]).stream(), blob: { size: PDF.length } } : null;
    },
    async del() {},
    async issueSignedToken(options) {
      signedCalls.push(options);
      return { delegationToken: 'cloud-delegation-token' };
    },
    async presignUrl(token, options) {
      presignCalls.push({ token, options });
      return { presignedUrl: 'https://store.private.blob.vercel-storage.com/cloud-notes-Ab12.pdf?sig=1' };
    },
  };

  let nextAiReply = async () => aiResult();
  const ai = fakeAi(async (path, options) => nextAiReply(path, options));
  const handle = createRagRoutes({ env: cloudEnv, blob, callAi: ai.callAi, now: () => currentNow });

  const registered = await invoke(handle, {
    method: 'POST', path: '/api/rag/materials', user: teacher, workspace,
    headers: { 'idempotency-key': 'cloud-mat-1' },
    json: { pathname: blobPath, name: 'Cloud Notes.pdf', subject: 'physics', grade: '12' },
  });
  assert.equal(registered.status, 201);
  const material = registered.body.material;

  const start = (body, { key, withDefer = true } = {}) => invoke(handle, {
    method: 'POST', path: '/api/rag/exams', user: teacher, workspace,
    headers: key ? { 'idempotency-key': key } : {},
    json: body,
    ...(withDefer && { defer }),
  });
  const poll = jobId => invoke(handle, { path: `/api/rag/exams/${jobId}`, user: teacher, workspace });

  // Missing defer without local AI config fails fast before creating a job.
  assert.deepEqual(outcome(await start({ ...examRequest, materialId: material.id }, { withDefer: false })), [503, 'AI_NOT_CONFIGURED']);
  // Local-stored materials cannot be used in Cloud Blob mode.
  const localOnlyState = storedMaterial(workspace.state);
  const localMaterial = localOnlyState.materials.find(m => m.storage === 'local');
  const localCheckWorkspace = {
    ...workspace,
    read: async user => ({ data: { ...(await workspace.read(user)).data, materials: [...(await workspace.read(user)).data.materials, localMaterial] } }),
  };
  assert.deepEqual(outcome(await invoke(handle, {
    method: 'POST', path: '/api/rag/exams', user: teacher, workspace: localCheckWorkspace,
    json: { ...examRequest, materialId: localMaterial.id }, defer,
  })), [503, 'UPLOAD_UNAVAILABLE']);
  assert.equal(deferred.length, 0);
  assert.equal(ai.calls.length, 0);

  // Success path: reserves job with cloud- prefix, defers runCloudExam, returns 202 before callAi finishes.
  let resolveSuccessAi;
  nextAiReply = () => new Promise(resolve => { resolveSuccessAi = () => resolve(aiResult()); });
  const started = await start({ ...examRequest, materialId: material.id }, { key: 'cloud-exam-1' });
  assert.equal(started.status, 202);
  const job = started.body.job;
  assert.equal(job.status, 'running');
  assert.equal(job.upstreamJobId, `cloud-${job.id}`);
  assert.equal(job.upstreamJobId.startsWith('cloud-'), true);
  assert.equal(deferred.length, 1);
  assert.deepEqual(workspace.writes.slice(-2), ['content.rag.start', 'content.rag.submitted']);
  assert.equal(workspace.state.jobs.find(j => j.id === job.id).status, 'running');

  // Idempotent replay returns 200 with the same job without queueing another deferred task.
  const replayed = await start({ ...examRequest, materialId: material.id }, { key: 'cloud-exam-1' });
  assert.deepEqual([replayed.status, replayed.body.job.id, deferred.length], [200, job.id, 1]);

  resolveSuccessAi();
  await Promise.all(deferred.splice(0));
  assert.deepEqual(signedCalls, [{
    pathname: blobPath,
    operations: ['get'],
    validUntil: currentNow + 250_000 + 30_000,
  }]);
  assert.deepEqual(presignCalls, [{
    token: { delegationToken: 'cloud-delegation-token' },
    options: { pathname: blobPath, operation: 'get', access: 'private', useCache: false },
  }]);
  assert.deepEqual(ai.calls, [{
    path: '/api/v1/rag/exams/run',
    method: 'POST',
    baseUrl: 'https://cloud-ai.test',
    token: 'cloud-rag-secret',
    timeoutMs: 250_000,
    body: {
      source_url: 'https://store.private.blob.vercel-storage.com/cloud-notes-Ab12.pdf?sig=1',
      subject: 'Physics',
      difficulty: 'Nightmare',
      question_types: ['MCQ', 'True/False', 'Short Answer', 'Fill in the Blanks', 'Descriptive'],
      questions_per_type: 2,
    },
  }]);
  assert.equal(workspace.writes.at(-1), 'content.rag.complete');
  const completedPoll = await poll(job.id);
  assert.deepEqual([completedPoll.status, completedPoll.body.job.status, completedPoll.body.job.draftId], [200, 'succeeded', `${job.id}-draft`]);
  const savedDraft = workspace.state.drafts.find(d => d.id === `${job.id}-draft`);
  assert.ok(savedDraft);
  assert.deepEqual(savedDraft.questions.map(({ citation, ...q }) => q), ragResultQuestions(aiResult(), canonicalRequest).questions);

  // Failure path: callAi rejection records content.rag.fail with upstream error code.
  t.mock.method(console, 'warn', () => {});
  nextAiReply = async () => new DomainError('PROVIDER_ERROR');
  const failingStart = await start({ ...examRequest, materialId: material.id }, { key: 'cloud-exam-fail' });
  assert.equal(failingStart.status, 202);
  const failingJob = failingStart.body.job;
  assert.equal(failingJob.upstreamJobId.startsWith('cloud-'), true);
  assert.equal(deferred.length, 1);
  await Promise.all(deferred.splice(0));
  assert.equal(workspace.writes.at(-1), 'content.rag.fail');
  const failedPoll = await poll(failingJob.id);
  assert.deepEqual([failedPoll.status, failedPoll.body.job.status, failedPoll.body.job.failure], [200, 'failed', 'PROVIDER_ERROR']);

  // Stale cloud- job window: stays running within CLOUD_TIMEOUT_MS + 45_000 and marks JOB_LOST past it.
  let releasePendingAi;
  nextAiReply = () => new Promise(resolve => { releasePendingAi = () => resolve(aiResult()); });
  const staleStart = await start({ ...examRequest, materialId: material.id }, { key: 'cloud-exam-stale' });
  assert.equal(staleStart.status, 202);
  const staleJob = staleStart.body.job;
  const createdMs = Date.parse(staleJob.createdAt);

  currentNow = createdMs + 250_000 + 45_000;
  const stillRunning = await poll(staleJob.id);
  assert.deepEqual([stillRunning.status, stillRunning.body.job.status], [200, 'running']);

  currentNow = createdMs + 250_000 + 45_000 + 1;
  const lostPoll = await poll(staleJob.id);
  assert.deepEqual([lostPoll.status, lostPoll.body.job.status, lostPoll.body.job.failure], [200, 'failed', 'JOB_LOST']);

  // Resolve the in-flight deferred callAi cleanly so late completion sees JOB_FINISHED and exits without crashing.
  releasePendingAi();
  await Promise.all(deferred.splice(0));
  assert.equal(workspace.state.jobs.find(j => j.id === staleJob.id).failure, 'JOB_LOST');
});

test('Blob file names are safe, readable and always end in .pdf', () => {
  assert.equal(blobFileName('Chapter 3: Motion & Forces.PDF'), 'Chapter-3-Motion-Forces.pdf');
  assert.equal(blobFileName('فيزياء.pdf'), 'source.pdf');
  assert.equal(blobFileName('..hidden..v1..2.pdf'), 'hidden.v1.2.pdf');
  assert.match(blobFileName(`${'x'.repeat(300)}.pdf`), /^x{80}\.pdf$/);
});

// ---- End to end: the real API server, local storage and a fake Python AI service ------------

test('the API server uploads a PDF, forwards it to the AI API and saves the generated draft', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'eduflow-rag-'));
  const received = [];
  let polls = 0;
  const ai = createServer(async (request, response) => {
    const reply = (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (request.headers.authorization !== 'Bearer test-rag') return reply(401, { detail: 'Invalid credentials' });
    if (request.method === 'POST' && request.url === '/api/v1/rag/exams') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      received.push(await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] } }).formData());
      return reply(202, { job_id: 'e'.repeat(32), status: 'queued', created_at: 1, started_at: null, finished_at: null });
    }
    if (request.method === 'GET' && request.url === `/api/v1/rag/exams/${'e'.repeat(32)}`) {
      return reply(200, ++polls === 1 ? { job_id: 'e'.repeat(32), status: 'running' } : { job_id: 'e'.repeat(32), status: 'succeeded', result: aiResult() });
    }
    reply(404, { detail: { code: 'JOB_NOT_FOUND', message: 'Unknown or expired job.' } });
  }).listen(0, '127.0.0.1');
  await once(ai, 'listening');
  let server, exited;
  t.after(async () => {
    if (server) { server.kill(); await exited; }
    ai.close();
    await rm(directory, { recursive: true, force: true });
  });
  const credentials = await setupAccounts(directory);
  const { VERCEL, VERCEL_ENV, BLOB_READ_WRITE_TOKEN, BLOB_STORE_ID, ...env } = process.env;
  server = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
    env: { ...env, EDUFLOW_DATA_DIR: directory, EDUFLOW_API_PORT: '0', EDUWISE_AI_API_URL: `http://127.0.0.1:${ai.address().port}`, EDUWISE_RAG_TOKEN: 'test-rag' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  exited = once(server, 'exit');
  const [output] = await Promise.race([once(server.stdout, 'data'), exited.then(([code]) => { throw new Error(`Server exited with ${code}`); })]);
  const base = String(output).match(/http:\/\/127\.0\.0\.1:\d+\/api/)[0];
  const call = (path, { cookie, json, body, headers = {}, method = json || body ? 'POST' : 'GET' } = {}) => fetch(base + path, {
    method, body: json ? JSON.stringify(json) : body,
    headers: { ...headers, ...(cookie && { Cookie: cookie }), ...(json && { 'Content-Type': 'application/json' }) },
  });
  const login = async role => {
    const { email, password } = credentials.find(entry => entry.id === `user-${role}`);
    return (await call('/session', { json: { email, password } })).headers.get('set-cookie').split(';')[0];
  };
  const teacher = await login('teacher'), secretary = await login('secretary');

  assert.equal((await call('/rag/config')).status, 401);
  assert.equal((await call('/rag/config', { cookie: secretary })).status, 403);
  assert.deepEqual(await (await call('/rag/config', { cookie: teacher })).json(), { upload: 'local', blobFlow: null, uploadPrefix: 'uploads/local/user-teacher/', maxBytes: MAX_PDF_BYTES, generation: true });
  const upload = new FormData();
  upload.append('file', new Blob([PDF], { type: 'application/pdf' }), 'Motion.pdf');
  upload.append('subject', 'physics');
  upload.append('grade', '12');
  assert.equal((await call('/rag/materials', { cookie: teacher, body: upload, headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await call('/rag/materials', { cookie: teacher, body: upload, headers: { 'X-Workspace-Account': 'user-admin' } })).status, 401);
  const uploaded = await call('/rag/materials', { cookie: teacher, body: upload, headers: { 'Idempotency-Key': 'e2e-upload' } });
  assert.equal(uploaded.status, 201);
  const { material } = await uploaded.json();
  assert.deepEqual(await readFile(join(directory, material.path)), PDF);

  const started = await call('/rag/exams', { cookie: teacher, json: { materialId: material.id, difficulty: 'foundation', questionTypes: ['mcq', 'short_answer'], count: 3, subject: 'Physics' }, headers: { 'Idempotency-Key': 'e2e-exam' } });
  assert.equal(started.status, 202);
  const { job } = await started.json();
  assert.deepEqual([received[0].get('difficulty'), received[0].getAll('question_types'), received[0].get('questions_per_type')], ['Normal', ['MCQ', 'Short Answer'], '3']);
  assert.deepEqual(Buffer.from(await received[0].get('file').arrayBuffer()), PDF);

  assert.equal((await (await call(`/rag/exams/${job.id}`, { cookie: teacher })).json()).job.upstreamStatus, 'running');
  const finished = await (await call(`/rag/exams/${job.id}`, { cookie: teacher })).json();
  assert.deepEqual([finished.job.status, finished.job.draftId], ['succeeded', `${job.id}-draft`]);
  const { data } = await (await call('/workspace', { cookie: teacher })).json();
  const draft = data.drafts.find(d => d.id === finished.job.draftId);
  assert.deepEqual([draft.provenance, draft.questions.length, draft.questions[0].citation], ['rag', 2, { materialId: material.id, verification: 'rag' }]);
  assert.equal((await call('/rag/exams/rag-unknown-job-id', { cookie: teacher })).status, 404);
});
