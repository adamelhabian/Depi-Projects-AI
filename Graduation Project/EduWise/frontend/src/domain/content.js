import { examBank } from '../data/mockData.js';
import {
  alertDeliveryRank, calendarDate, can, isStoredMaterial, MAX_PDF_BYTES, QUESTION_TYPES, questionType,
  requireRule, resolveActor, uploadPathOwner, validAlertDelivery,
} from './workspace.js';

export function buildQuestions(state, input) {
  requireRule(Array.isArray(input.materialIds) && input.materialIds.length > 0, 'SOURCE_REQUIRED');
  const sources = input.materialIds.map(id => state.materials.find(m => m.id === id));
  requireRule(sources.every(m => m?.status === 'ready' && m.storage === 'demo-bank'), 'NOT_READY');
  requireRule(input.subject === 'physics' && sources.every(m => m.grade === input.grade), 'UNSUPPORTED_SOURCE');
  requireRule(['mixed', 'foundation', 'challenge'].includes(input.difficulty) && input.questionType === 'mcq', 'UNSUPPORTED_REQUEST');
  const pool = examBank.filter(q => input.materialIds.includes(q.topic) && (!input.topic || input.topic === 'all' || q.topic === input.topic) && (input.difficulty === 'mixed' || (input.difficulty === 'challenge' ? /\d/.test(q.q[0]) : !/\d/.test(q.q[0]))));
  requireRule(Number.isInteger(input.count) && input.count > 0 && input.count <= pool.length, 'INSUFFICIENT_QUESTIONS');
  return pool.slice(0, input.count).map((q, i) => ({ id: `question-${i + 1}`, text: [...q.q], choices: q.options.map((label, j) => ({ id: `choice-${j}`, label: [...label] })), correctChoiceId: `choice-${q.answer}`, explanation: [...q.explanation], citation: { materialId: q.topic, page: null, demoPage: q.source, verification: 'demo-only' } }));
}
export function examVariant(questions, variant = 'A') {
  const shift = ['A', 'B', 'C'].indexOf(variant); requireRule(shift >= 0);
  const items = structuredClone(questions);
  if (shift) items.reverse();
  // Only multiple-choice options rotate; stable choice IDs keep the answer key correct.
  return items.map(q => questionType(q) === 'mcq' ? { ...q, choices: [...q.choices.slice(shift), ...q.choices.slice(0, shift)] } : q);
}
export const essayRubric = [
  { id: 'force', label: ['Names the force concept', 'ذكر مفهوم القوة'], max: 1, words: ['force', 'قوة', 'القوة'] },
  { id: 'mass', label: ['Names mass', 'ذكر الكتلة'], max: 1, words: ['mass', 'كتلة', 'الكتلة'] },
  { id: 'acceleration', label: ['Names acceleration', 'ذكر العجلة'], max: 1, words: ['acceleration', 'عجلة', 'العجلة', 'تسارع'] },
];
export function suggestEssay(answer) {
  return essayRubric.map(c => ({ criterionId: c.id, score: c.words.some(w => answer.toLocaleLowerCase().includes(w)) ? 1 : 0, max: c.max }));
}

// Exams generated from an uploaded PDF by the AI API (RAG). The studio's difficulty and
// question-type IDs map to the API's labels.
export const QUESTION_TYPE_LABELS = {
  mcq: ['Multiple choice', 'اختيار من متعدد'], true_false: ['True or false', 'صح أم خطأ'], short_answer: ['Short answer', 'إجابة قصيرة'],
  fill_blank: ['Fill in the blank', 'أكمل الفراغ'], descriptive: ['Descriptive', 'سؤال مقالي'],
};
export const RAG_DIFFICULTIES = { foundation: 'Normal', mixed: 'Difficult', challenge: 'Nightmare' };
export const RAG_QUESTION_TYPES = { mcq: 'MCQ', true_false: 'True/False', short_answer: 'Short Answer', fill_blank: 'Fill in the Blanks', descriptive: 'Descriptive' };
export const RAG_MAX_PER_TYPE = 10;
const DEFAULT_MARKS = { mcq: 1, true_false: 1, short_answer: 3, fill_blank: 1, descriptive: 5 };
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const REQUEST_KEY = /^[\w-]{1,100}$/;
const UPSTREAM_JOB_ID = /^[\w-]{8,64}$/;
const pairWithin = (value, max, required = true) => Array.isArray(value) && value.length === 2 && value.every(x => typeof x === 'string' && x.length <= max && (!required || x.trim().length > 0));
const trimmedPair = (value, max) => pairWithin(value, max) ? value.map(x => x.trim()) : null;
const validMarks = value => Number.isInteger(value) && value >= 1 && value <= 100;

/** Validates a studio generation request and returns it in canonical form. */
export function ragRequest(input) {
  requireRule(input && typeof input === 'object');
  requireRule(Object.hasOwn(RAG_DIFFICULTIES, input.difficulty), 'UNSUPPORTED_REQUEST');
  const types = Array.isArray(input.questionTypes) ? input.questionTypes : [];
  requireRule(types.length > 0 && types.every(type => QUESTION_TYPES.includes(type)), 'UNSUPPORTED_REQUEST');
  requireRule(Number.isInteger(input.count) && input.count >= 1 && input.count <= RAG_MAX_PER_TYPE, 'UNSUPPORTED_REQUEST');
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  requireRule(subject.length > 0 && subject.length <= 120);
  return { difficulty: input.difficulty, questionTypes: QUESTION_TYPES.filter(type => types.includes(type)), count: input.count, subject };
}
function generatedQuestion(raw, type) {
  const text = trimmedPair(raw?.text, 3000);
  if (!text) return null;
  const marks = validMarks(raw.marks) ? raw.marks : DEFAULT_MARKS[type];
  if (type === 'mcq') {
    const choices = Array.isArray(raw.choices) && raw.choices.length === 4 ? raw.choices.map(c => ({ id: c?.id, label: trimmedPair(c?.label, 1000) })) : [];
    const valid = choices.length === 4 && choices.every(c => typeof c.id === 'string' && /^[\w-]{1,20}$/.test(c.id) && c.label) && new Set(choices.map(c => c.id)).size === 4 && choices.some(c => c.id === raw.correct_choice_id);
    // The API's MCQ answer repeats the correct option's text, so the choice ID is the key.
    return valid ? { type, marks, text, choices, correctChoiceId: raw.correct_choice_id } : null;
  }
  if (type === 'true_false') return typeof raw.correct === 'boolean' ? { type, marks, text, correct: raw.correct, answer: trimmedPair(raw.answer, 4000) ?? ['', ''] } : null;
  const answer = trimmedPair(raw.answer, 4000);
  return answer ? { type, marks, text, answer } : null;
}
/** Converts the AI API's exam result to draft questions. Malformed items count as shortfalls. */
export function ragResultQuestions(result, { questionTypes, count }) {
  const questions = [], shortfalls = {};
  const sections = Array.isArray(result?.sections) ? result.sections : [];
  for (const type of questionTypes) {
    let accepted = 0;
    for (const section of sections) {
      if (section?.type !== type || !Array.isArray(section.questions)) continue;
      for (const raw of section.questions) {
        if (accepted === count) break;
        if (raw?.type !== type) continue;
        const question = generatedQuestion(raw, type);
        if (!question) continue;
        questions.push({ id: `question-${questions.length + 1}`, ...question });
        accepted++;
      }
    }
    if (accepted < count) shortfalls[type] = count - accepted;
  }
  return { questions, shortfalls };
}
// Teachers edit wording, answers and marks. IDs, types and citations come from the stored draft.
function editedQuestion(stored, q) {
  requireRule(pairWithin(q.text, 3000));
  const type = questionType(stored);
  const edited = { id: stored.id, ...(stored.type !== undefined && { type: stored.type }), text: [...q.text] };
  if (q.marks !== undefined || stored.marks !== undefined) {
    const marks = q.marks === undefined ? stored.marks : q.marks;
    requireRule(validMarks(marks));
    edited.marks = marks;
  }
  if (type === 'mcq') {
    const ids = stored.choices.map(c => c.id);
    requireRule(Array.isArray(q.choices) && q.choices.length === 4 && new Set(q.choices.map(c => c?.id)).size === 4 && q.choices.every(c => ids.includes(c?.id) && pairWithin(c.label, 1000)) && ids.includes(q.correctChoiceId));
    Object.assign(edited, { choices: q.choices.map(c => ({ id: c.id, label: [...c.label] })), correctChoiceId: q.correctChoiceId });
    if (q.explanation !== undefined || stored.explanation !== undefined) {
      requireRule(pairWithin(q.explanation, 4000, false));
      edited.explanation = [...q.explanation];
    }
  } else if (type === 'true_false') {
    requireRule(typeof q.correct === 'boolean' && (q.answer === undefined || pairWithin(q.answer, 4000, false)));
    Object.assign(edited, { correct: q.correct, answer: [...(q.answer ?? stored.answer ?? ['', ''])] });
  } else {
    requireRule(pairWithin(q.answer, 4000));
    edited.answer = [...q.answer];
  }
  return { ...edited, citation: stored.citation };
}

// Commands below are run only by the server's /api/rag routes, after they verify an upload or
// read an AI result. The marker is a Symbol, which JSON request bodies cannot carry, so
// /api/workspace/commands cannot forge stored file paths, AI job IDs or generated questions.
export const SERVER_INPUT = Symbol('eduwise.server-input');
export const serverInput = (input, payload = {}) => ({ ...input, [SERVER_INPUT]: payload });
function serverPayload(input) {
  const payload = input?.[SERVER_INPUT];
  requireRule(payload && typeof payload === 'object', 'FORBIDDEN');
  return payload;
}

export function applyContent(current, command, input, context) {
  const permission = command.startsWith('automation.') ? 'automation.write' : 'content.write';
  requireRule(can(context.role, permission, context.actorOverride), 'FORBIDDEN');
  const s = structuredClone(current), { id, now, role } = context;
  const actor = resolveActor(s, role, context.actorId, context.actorOverride);
  const draft = () => { const d = s.drafts.find(x => x.id === input.draftId); requireRule(d, 'NOT_FOUND'); requireRule(role === 'admin' || d.createdBy === actor.id, 'FORBIDDEN'); return d; };
  const ragJob = (...statuses) => {
    const j = s.jobs.find(x => x.id === input.jobId && x.source === 'rag');
    requireRule(j, 'NOT_FOUND');
    requireRule(role === 'admin' || j.createdBy === actor.id, 'FORBIDDEN');
    requireRule(statuses.includes(j.status), 'JOB_FINISHED');
    return j;
  };
  const requestKey = list => {
    if (input.requestKey === undefined) return {};
    requireRule(typeof input.requestKey === 'string' && REQUEST_KEY.test(input.requestKey));
    requireRule(!list.some(x => x.requestKey === input.requestKey && x.createdBy === actor.id), 'DUPLICATE_REQUEST');
    return { requestKey: input.requestKey };
  };
  if (command === 'content.material') {
    requireRule(input.size > 0 && input.size <= 15 * 1024 * 1024 && /\.pdf$/i.test(input.name), 'PDF_LIMIT');
    requireRule(input.header === '%PDF-', 'PDF_HEADER');
    // No content bytes are saved; no fictitious upload or processing success.
    s.materials.unshift({ id, title: [input.name, input.name], subtitle: ['PDF metadata only', 'بيانات PDF فقط'], pages: null, type: 'PDF', date: calendarDate(new Date(now)), cover: 'sand', source: 'uploaded', bytes: input.size, storage: 'metadata-only', status: 'failed', failure: 'INDEXING_UNAVAILABLE', subject: input.subject, grade: input.grade, topic: '', citationType: 'unavailable', createdAt: now });
  } else if (command === 'content.material.retry') {
    const m = s.materials.find(x => x.id === input.materialId); requireRule(m, 'NOT_FOUND');
    requireRule(m.storage !== 'metadata-only', 'INDEXING_UNAVAILABLE'); requireRule(false, 'UNSUPPORTED_REQUEST');
  } else if (command === 'content.material.stored') {
    serverPayload(input);
    requireRule(['blob', 'local'].includes(input.storage) && uploadPathOwner(input.path) === actor.id && input.path.startsWith('uploads/local/') === (input.storage === 'local'), 'UPLOAD_PATH');
    requireRule(!s.materials.some(m => m.path === input.path), 'DUPLICATE_MATERIAL');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    requireRule(Number.isSafeInteger(input.size) && input.size > 0 && input.size <= MAX_PDF_BYTES && name.length <= 200 && /\.pdf$/i.test(name), 'PDF_LIMIT');
    requireRule([input.subject, input.grade].every(x => typeof x === 'string' && x.trim() && x.length <= 40));
    requireRule(input.checksum === undefined || (typeof input.checksum === 'string' && /^[a-f0-9]{64}$/.test(input.checksum)));
    s.materials.unshift({ id, title: [name, name], subtitle: ['Uploaded PDF', 'ملف PDF مرفوع'], pages: null, type: 'PDF', date: calendarDate(new Date(now)), cover: 'sand', source: 'uploaded', bytes: input.size, storage: input.storage, path: input.path, ...(input.checksum && { checksum: input.checksum }), status: 'ready', failure: null, subject: input.subject.trim(), grade: input.grade.trim(), topic: '', citationType: 'rag', createdAt: now, createdBy: actor.id, ...requestKey(s.materials) });
  } else if (command === 'content.generate') {
    let questions, failure;
    try { questions = buildQuestions(s, input); } catch (error) { failure = error.code || 'VALIDATION'; }
    const job = { id, kind: 'exam', status: failure ? 'failed' : 'succeeded', source: 'demo-bank', request: input, createdAt: now, completedAt: now, createdBy: actor.id, failure: failure || null };
    s.jobs.unshift(job);
    if (!failure) s.drafts.unshift({ id: `${id}-draft`, kind: 'exam', title: input.purpose === 'worksheet' ? ['Physics worksheet', 'ورقة عمل الفيزياء'] : ['Physics assessment', 'اختبار الفيزياء'], status: 'draft', jobId: id, questions, config: input, createdAt: now, updatedAt: now, createdBy: actor.id, provenance: 'demo-bank', reviewedAt: null });
  } else if (command === 'content.rag.start') {
    serverPayload(input);
    const request = ragRequest(input.request);
    requireRule(typeof input.jobId === 'string' && /^rag-[\w-]{8,64}$/.test(input.jobId));
    const material = s.materials.find(m => m.id === input.materialId); requireRule(material, 'NOT_FOUND');
    requireRule(isStoredMaterial(material), 'NOT_READY');
    requireRule(!s.jobs.some(j => j.id === input.jobId), 'DUPLICATE_REQUEST');
    s.jobs.unshift({ id: input.jobId, kind: 'exam', source: 'rag', status: 'queued', materialId: material.id, request, createdAt: now, completedAt: null, createdBy: actor.id, failure: null, draftId: null, ...requestKey(s.jobs) });
  } else if (command === 'content.rag.submitted') {
    serverPayload(input);
    const job = ragJob('queued');
    requireRule(typeof input.upstreamJobId === 'string' && UPSTREAM_JOB_ID.test(input.upstreamJobId));
    requireRule(!s.jobs.some(j => j.upstreamJobId === input.upstreamJobId), 'DUPLICATE_REQUEST');
    Object.assign(job, { upstreamJobId: input.upstreamJobId, status: 'running' });
  } else if (command === 'content.rag.complete') {
    const { result } = serverPayload(input);
    const job = ragJob('running');
    const material = s.materials.find(m => m.id === job.materialId); requireRule(material, 'NOT_FOUND');
    const { questions, shortfalls } = ragResultQuestions(result, job.request);
    Object.assign(job, { completedAt: now, shortfalls });
    if (!questions.length) Object.assign(job, { status: 'failed', failure: 'NO_QUESTIONS' });
    else {
      // One job yields at most one draft: its ID derives from the job's.
      const draftId = `${job.id}-draft`;
      s.drafts.unshift({ id: draftId, kind: 'exam', title: [`Exam draft · ${material.title[0]}`, `مسودة اختبار · ${material.title[1]}`], status: 'draft', jobId: job.id, questions: questions.map(q => ({ ...q, citation: { materialId: material.id, verification: 'rag' } })), config: job.request, shortfalls, createdAt: now, updatedAt: now, createdBy: job.createdBy, provenance: 'rag', reviewedAt: null });
      Object.assign(job, { status: 'succeeded', draftId });
    }
  } else if (command === 'content.rag.fail') {
    serverPayload(input);
    const job = ragJob(input.expectedStatus ?? 'running');
    requireRule(typeof input.code === 'string' && ERROR_CODE.test(input.code));
    Object.assign(job, { status: 'failed', failure: input.code, completedAt: now });
  } else if (command === 'content.exam.edit') {
    const d = draft(); requireRule(d.kind === 'exam');
    const rag = d.provenance === 'rag';
    if (rag && input.expectedVersion !== undefined) requireRule(input.expectedVersion === (d.editVersion ?? 0), 'CONFLICT');
    const partial = rag && input.questionUpdates !== undefined;
    const questions = partial ? input.questionUpdates : input.questions;
    requireRule(Array.isArray(questions) && questions.length > 0 && questions.length <= d.questions.length && (partial || questions.length === d.questions.length));
    requireRule(new Set(questions.map(q => q?.id)).size === questions.length);
    // Citations and question types come from the stored draft, never from an editable client payload.
    const updates = questions.map(q => {
      const stored = q && typeof q === 'object' && d.questions.find(x => x.id === q.id);
      requireRule(stored);
      return editedQuestion(stored, q);
    });
    d.questions = partial ? d.questions.map(q => updates.find(update => update.id === q.id) ?? q) : updates;
    if (rag) d.editVersion = (d.editVersion ?? 0) + 1;
    d.status = 'draft'; d.updatedAt = now; d.reviewedAt = null;
  } else if (command === 'content.exam.review') {
    const d = draft(); requireRule(d.kind === 'exam');
    if (d.provenance === 'rag' && input.expectedVersion !== undefined) requireRule(input.expectedVersion === (d.editVersion ?? 0), 'CONFLICT');
    d.status = 'reviewed'; d.reviewedAt = now; d.reviewedBy = actor.id;
  } else if (command === 'content.lesson') {
    requireRule(s.materials.some(m => m.id === input.materialId && m.status === 'ready'), 'NOT_READY');
    requireRule(Number.isInteger(input.minutes) && input.minutes >= 30 && input.minutes <= 180);
    const sections = [
      { title: ['Reconnect', 'مراجعة وربط'], minutes: Math.floor(input.minutes / 6) },
      { title: ['Explain the concept', 'شرح المفهوم'], minutes: Math.floor(input.minutes / 2) },
      { title: ['Guided practice', 'تطبيق ومناقشة'], minutes: Math.floor(input.minutes / 5) },
    ];
    sections.push({ title: ['Exit question', 'سؤال ختامي'], minutes: input.minutes - sections.reduce((n, x) => n + x.minutes, 0) });
    s.drafts.unshift({ id, kind: 'lesson', status: 'draft', materialId: input.materialId, minutes: input.minutes, sections, notes: input.notes || '', provenance: 'demo-template', createdAt: now, createdBy: actor.id });
  } else if (command === 'content.essay') {
    requireRule(typeof input.answer === 'string' && input.answer.trim().length >= 15 && input.answer.length <= 20000, 'ESSAY_LENGTH');
    s.drafts.unshift({ id, kind: 'essay', status: 'draft', answer: input.answer, rubric: essayRubric, suggestion: suggestEssay(input.answer), teacherOverride: null, createdAt: now, createdBy: actor.id, provenance: 'keyword-demo' });
  } else if (command === 'content.essay.override') {
    const d = draft(); requireRule(d.kind === 'essay');
    requireRule(Array.isArray(input.scores) && input.scores.length === essayRubric.length && input.scores.every(x => Number.isInteger(x) && x >= 0 && x <= 1) && input.reason?.trim(), 'RUBRIC');
    d.teacherOverride = { scores: input.scores, reason: input.reason.trim(), at: now, by: actor.id }; d.status = 'teacher-reviewed';
  } else if (command === 'automation.configure') {
    const flow = s.workflows.find(f => f.id === input.workflowId); requireRule(flow && typeof input.enabled === 'boolean'); flow.enabled = input.enabled;
  } else if (command === 'automation.run') {
    const flow = s.workflows.find(f => f.id === input.workflowId); requireRule(flow?.enabled, 'FLOW_DISABLED');
    const session = s.sessions.find(x => x.id === input.sessionId); requireRule(session, 'NOT_FOUND');
    requireRule(role !== 'teacher' || actor.groupIds.includes(session.groupId), 'FORBIDDEN');
    const eventKey = `${flow.id}:${session.id}`;
    requireRule(!s.automationRuns.some(r => r.eventKey === eventKey && r.status === 'succeeded'), 'DUPLICATE_EVENT');
    const absent = s.attendance.filter(a => a.sessionId === session.id && a.status === 'absent');
    const records = s.attendance.filter(a => a.sessionId === session.id);
    const failed = flow.id === 'absence' ? !absent.length : !records.length;
    const run = { id, workflowId: flow.id, eventKey, sessionId: session.id, startedAt: now, completedAt: now, status: failed ? 'failed' : 'succeeded', failure: failed ? 'NO_EVIDENCE' : null, createdBy: actor.id, mode: 'demo', draftIds: [] };
    s.automationRuns.unshift(run);
    const targets = flow.id === 'absence' ? absent : failed ? [] : [{ studentId: null }];
    targets.forEach((a, i) => {
      const person = s.students.find(x => x.id === a.studentId), draftId = `${id}-draft-${i}`;
      run.draftIds.push(draftId);
      s.drafts.unshift({ id: draftId, kind: 'automation', runId: id, studentId: a.studentId, createdBy: actor.id, createdAt: now, updatedAt: now, status: 'draft', delivery: 'unavailable', content: person ? [`Hello, ${person.name[0]} was recorded absent for the session on ${session.date}. Please contact the center to follow up.`, `مرحباً، تم تسجيل غياب ${person.name[1]} عن حصة ${session.date}. يرجى التواصل مع السنتر للمتابعة.`] : [`Session ${session.date}: ${records.length} attendance records. This is a session summary, not a scheduled weekly report.`, `حصة ${session.date}: عدد سجلات الحضور ${records.length}. هذا ملخص حصة وليس تقريراً أسبوعياً مجدولاً.`] });
    });
  } else if (command === 'automation.edit') {
    const d = draft(); requireRule(d.kind === 'automation' && d.status !== 'approved', 'APPROVED_LOCKED');
    requireRule(Array.isArray(input.content) && input.content.length === 2 && input.content.every(x => typeof x === 'string' && x.trim() && x.length <= 10000)); d.content = input.content; d.status = 'draft'; d.updatedAt = now;
  } else if (command === 'automation.review') {
    const d = draft(); requireRule(d.kind === 'automation' && d.status === 'draft'); d.status = 'reviewed'; d.reviewedAt = now; d.reviewedBy = actor.id;
  } else if (command === 'automation.approve') {
    const d = draft(); requireRule(d.kind === 'automation' && d.status === 'reviewed', 'REVIEW_REQUIRED'); d.status = 'approved'; d.approvedAt = now; d.approvedBy = actor.id;
  } else if (command === 'automation.alert.record') {
    requireRule(context.serverOnly === true, 'FORBIDDEN');
    const d = draft();
    requireRule(d.kind === 'automation' && d.status === 'approved', 'REVIEW_REQUIRED');
    const student = s.students.find(entry => entry.id === d.studentId);
    requireRule(student, 'NOT_FOUND');
    const { status, eventId, rosterId } = input;
    requireRule(validAlertDelivery({ status, eventId, rosterId }, d.id));
    const previous = d.alertDelivery;
    requireRule(!previous || previous.rosterId === rosterId, 'AUTOMATION_ROSTER_CHANGED');
    if (status === 'dispatching') {
      requireRule(student.status === 'active', 'ARCHIVED');
      requireRule(student.code === rosterId, 'AUTOMATION_ROSTER_CHANGED');
    } else {
      requireRule(previous, 'CONFLICT');
    }
    if (previous?.status === status
      || (previous?.eventId && (!eventId
        ? previous.status !== 'dispatching'
        : alertDeliveryRank[status] <= alertDeliveryRank[previous.status]))) return current;
    d.alertDelivery = { status, eventId, rosterId, updatedAt: now };
  } else requireRule(false, 'UNSUPPORTED_REQUEST');
  s.audit.push({ id: `${id}-audit`, command, at: now, actorId: actor.id, targetId: input.draftId || input.materialId || input.jobId || id, reason: input.reason || '' });
  return s;
}
