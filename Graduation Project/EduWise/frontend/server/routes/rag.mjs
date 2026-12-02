import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { dataDir as defaultDataDir } from '../accounts.mjs';
import { callAi as defaultCallAi } from '../lib/aiClient.mjs';
import { RAG_DIFFICULTIES, RAG_QUESTION_TYPES, ragRequest, serverInput } from '../../src/domain/content.js';
import { DomainError, MAX_PDF_BYTES, can, isStoredMaterial, requireRule, uploadPathOwner } from '../../src/domain/workspace.js';

// /api/rag/* routes: source PDF uploads and RAG exam jobs on the Python AI API (see README.md).
// The AI token, Blob credentials and raw AI responses never reach the browser. Uploads,
// job starts and AI results are saved through server-only workspace commands.
//
// GET  /api/rag/config            -> { upload, blobFlow, uploadPrefix, maxBytes, generation }
// POST /api/rag/upload-token      Vercel Blob client-upload handshake (blob mode only)
// POST /api/rag/materials         raw PDF (local mode) or { pathname, name, subject, grade } (blob mode)
// POST /api/rag/exams             { materialId, difficulty, questionTypes, count, subject? } -> 202 { job }
// GET  /api/rag/exams/:jobId      -> { job }; saves the draft or failure once the AI job ends

const PDF_TYPE = 'application/pdf';
const PDF_HEADER = '%PDF-';
const REQUEST_KEY = /^[\w-]{1,80}$/;
const JOB_ID = /^rag-[\w-]{8,64}$/;
const UPSTREAM_JOB_ID = /^[\w-]{8,64}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const TOKEN_LIFETIME_MS = 10 * 60_000;
// Codes raised here whose HTTP status differs from the server's default of 422.
const STATUS = {
  UPLOAD_UNAVAILABLE: 503, UPLOAD_PATH: 403, UPLOAD_MISSING: 404, PDF_TOO_LARGE: 413,
  DUPLICATE_MATERIAL: 409, DUPLICATE_REQUEST: 409,
};

// The Blob SDK loads on first use, so the local server never needs it.
const sdk = (entry, name) => async (...args) => (await import(entry))[name](...args);
const vercelBlob = {
  get: sdk('@vercel/blob', 'get'), del: sdk('@vercel/blob', 'del'), issueSignedToken: sdk('@vercel/blob', 'issueSignedToken'),
  handleUpload: sdk('@vercel/blob/client', 'handleUpload'), handleUploadPresigned: sdk('@vercel/blob/client', 'handleUploadPresigned'),
};

/**
 * Where uploaded PDFs go. On Vercel the browser uploads straight to the private Blob store
 * (function bodies are capped at 4.5 MB): with a client token when BLOB_READ_WRITE_TOKEN is set,
 * otherwise with a presigned URL from the store's OIDC access (BLOB_STORE_ID). Elsewhere the
 * API server streams the PDF into its data directory.
 */
export function uploadMode(env) {
  if (!env.VERCEL) return { upload: 'local', scope: 'local', flow: null };
  const scope = env.VERCEL_ENV === 'preview' ? 'preview' : 'production';
  if (env.BLOB_READ_WRITE_TOKEN) return { upload: 'blob', scope, flow: 'client-token' };
  if (env.BLOB_STORE_ID) return { upload: 'blob', scope, flow: 'presigned' };
  return { upload: 'unavailable', scope, flow: null };
}

function requestKeyOf(request) {
  const key = request.headers['idempotency-key'];
  if (key === undefined) return undefined;
  requireRule(typeof key === 'string' && REQUEST_KEY.test(key));
  return key;
}

function materialDetails({ name, subject, grade }) {
  requireRule(typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 200 && /\.pdf$/i.test(name.trim()), 'PDF_LIMIT');
  requireRule([subject, grade].every(x => typeof x === 'string' && x.trim() && x.length <= 40));
  return { name: name.trim(), subject: subject.trim(), grade: grade.trim() };
}

function headerText(request, name) {
  const value = request.headers[name];
  if (typeof value !== 'string') return undefined;
  try { return decodeURIComponent(value); } catch { throw new DomainError('VALIDATION'); }
}

async function readStream(stream, limit) {
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new DomainError('PDF_TOO_LARGE');
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Saves a command run by this server, not the browser: the revision comes from a fresh read
// and one stale write is retried. A fixed idempotency key makes repeated saves harmless.
async function commit(workspace, user, command, input, idempotencyKey) {
  for (let attempt = 0; ; attempt++) {
    const { data } = await workspace.read(user);
    try {
      return await workspace.execute(user, command, input, { expectedRevision: data.revision, idempotencyKey });
    } catch (error) {
      if (attempt > 0 || error?.code !== 'CONFLICT') throw error;
    }
  }
}

export function createRagRoutes({ callAi = defaultCallAi, blob = vercelBlob, env = process.env, dataDir = defaultDataDir, now = Date.now } = {}) {
  const ai = (path, options) => callAi(path, { token: env.EDUWISE_RAG_TOKEN, baseUrl: env.EDUWISE_AI_API_URL, ...options });
  const hasBlobAccess = () => Boolean(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID);

  async function storage(operation) {
    try { return await operation(); }
    catch (error) {
      if (error instanceof DomainError) throw error;
      console.error('Blob storage request failed', error);
      throw new DomainError('UPLOAD_UNAVAILABLE');
    }
  }
  const readBlob = path => storage(() => blob.get(path, { access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' } }));

  function config({ response, user, send }) {
    const mode = uploadMode(env);
    send(response, 200, {
      upload: mode.upload, blobFlow: mode.flow,
      uploadPrefix: mode.upload === 'unavailable' ? null : `uploads/${mode.scope}/${user.id}/`,
      maxBytes: MAX_PDF_BYTES, generation: Boolean(env.EDUWISE_AI_API_URL && env.EDUWISE_RAG_TOKEN),
    });
  }

  // The browser asks for permission to write one PDF under its own prefix; Blob enforces the
  // type, size and expiry, and a random suffix keeps every upload at a new path.
  async function uploadToken({ request, response, user, readBody, send }) {
    const mode = uploadMode(env);
    requireRule(mode.upload === 'blob', 'UPLOAD_UNAVAILABLE');
    const body = await readBody(request);
    requireRule(body.payload && typeof body.payload === 'object');
    const prefix = `uploads/${mode.scope}/${user.id}/`;
    const allow = (pathname, multipart) => {
      requireRule(typeof pathname === 'string' && pathname.startsWith(prefix) && uploadPathOwner(pathname) === user.id, 'UPLOAD_PATH');
      requireRule(!multipart);
    };
    const limits = { allowedContentTypes: [PDF_TYPE], maximumSizeInBytes: MAX_PDF_BYTES };
    const validUntil = now() + TOKEN_LIFETIME_MS;
    let result;
    if (mode.flow === 'client-token') {
      requireRule(body.type === 'blob.generate-client-token');
      result = await storage(() => blob.handleUpload({
        body, request, token: env.BLOB_READ_WRITE_TOKEN,
        async onBeforeGenerateToken(pathname, _clientPayload, multipart) {
          allow(pathname, multipart);
          return { ...limits, addRandomSuffix: true, validUntil };
        },
      }));
    } else {
      requireRule(body.type === 'blob.generate-presigned-url');
      result = await storage(() => blob.handleUploadPresigned({
        // No completion callback is requested; the key is only needed to verify one.
        body, request, webhookPublicKey: env.BLOB_WEBHOOK_PUBLIC_KEY || 'upload-callbacks-disabled',
        async getSignedToken(pathname, _clientPayload, multipart) {
          allow(pathname, multipart);
          const token = await blob.issueSignedToken({ pathname, operations: ['put'], validUntil, ...limits });
          return { token, urlOptions: { ...limits, addRandomSuffix: true } };
        },
      }));
    }
    send(response, 200, result);
  }

  async function receiveLocalPdf(request, user) {
    requireRule(request.headers['content-type']?.split(';')[0].trim().toLowerCase() === PDF_TYPE, 'PDF_HEADER');
    requireRule(!(Number(request.headers['content-length']) > MAX_PDF_BYTES), 'PDF_TOO_LARGE');
    const details = materialDetails({ name: headerText(request, 'x-material-name'), subject: headerText(request, 'x-material-subject'), grade: headerText(request, 'x-material-grade') });
    const path = `uploads/local/${user.id}/${randomUUID()}.pdf`;
    const file = join(dataDir, path), partial = `${file}.part`;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const output = await open(partial, 'wx', 0o600);
    let size = 0, head = Buffer.alloc(0);
    try {
      try {
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > MAX_PDF_BYTES) throw new DomainError('PDF_TOO_LARGE');
          if (head.length < PDF_HEADER.length) {
            head = Buffer.concat([head, chunk.subarray(0, PDF_HEADER.length - head.length)]);
            if (head.length === PDF_HEADER.length) requireRule(head.toString('latin1') === PDF_HEADER, 'PDF_HEADER');
          }
          await output.write(chunk);
        }
      } finally {
        await output.close();
      }
      requireRule(head.toString('latin1') === PDF_HEADER, 'PDF_HEADER');
      await rename(partial, file);
    } catch (error) {
      request.resume();
      await rm(partial, { force: true });
      throw error;
    }
    return { storage: 'local', path, size, ...details };
  }

  // The browser reports where Blob stored its upload; the file is checked before it is recorded.
  async function verifyBlobPdf(request, user, readBody, mode) {
    const body = await readBody(request);
    const details = materialDetails(body);
    const path = body.pathname;
    requireRule(typeof path === 'string' && path.startsWith(`uploads/${mode.scope}/`) && uploadPathOwner(path) === user.id, 'UPLOAD_PATH');
    const stored = await readBlob(path);
    requireRule(stored?.statusCode === 200, 'UPLOAD_MISSING');
    let bytes;
    try {
      bytes = await storage(() => readStream(stored.stream, MAX_PDF_BYTES));
      requireRule(bytes.subarray(0, PDF_HEADER.length).toString('latin1') === PDF_HEADER, 'PDF_HEADER');
    } catch (error) {
      if (error.code === 'PDF_HEADER' || error.code === 'PDF_TOO_LARGE') await storage(() => blob.del(path)).catch(() => {});
      throw error;
    }
    return { storage: 'blob', path, size: bytes.length, ...details };
  }

  async function saveMaterial({ request, response, user, workspace, readBody, send }) {
    const mode = uploadMode(env);
    requireRule(mode.upload !== 'unavailable', 'UPLOAD_UNAVAILABLE');
    const requestKey = requestKeyOf(request);
    const replay = async () => {
      if (!requestKey) return undefined;
      const { data } = await workspace.read(user);
      return data.materials.find(m => m.requestKey === requestKey && m.createdBy === user.id);
    };
    const saved = await replay();
    if (saved) {
      request.resume();
      return send(response, 200, { material: saved });
    }
    const upload = mode.upload === 'local' ? await receiveLocalPdf(request, user) : await verifyBlobPdf(request, user, readBody, mode);
    try {
      const input = serverInput({ ...upload, ...(requestKey && { requestKey }) });
      const result = await commit(workspace, user, 'content.material.stored', input, `rag-material-${requestKey ?? randomUUID()}`);
      send(response, 201, { material: result.data.materials.find(m => m.path === upload.path) });
    } catch (error) {
      if (upload.storage === 'local') await rm(join(dataDir, upload.path), { force: true });
      // A concurrent retry with the same key may have saved the material first.
      const material = ['IDEMPOTENCY_CONFLICT', 'DUPLICATE_REQUEST'].includes(error?.code) && await replay();
      if (!material) throw error;
      send(response, 200, { material });
    }
  }

  async function loadPdf(material) {
    if (material.storage === 'local') {
      const bytes = await readFile(join(dataDir, material.path)).catch(error => {
        throw error.code === 'ENOENT' ? new DomainError('UPLOAD_MISSING') : error;
      });
      requireRule(bytes.length <= MAX_PDF_BYTES, 'PDF_TOO_LARGE');
      return bytes;
    }
    requireRule(hasBlobAccess(), 'UPLOAD_UNAVAILABLE');
    const stored = await readBlob(material.path);
    requireRule(stored?.statusCode === 200, 'UPLOAD_MISSING');
    return storage(() => readStream(stored.stream, MAX_PDF_BYTES));
  }

  async function startExam({ request, response, user, workspace, readBody, send }) {
    const requestKey = requestKeyOf(request);
    const body = await readBody(request);
    const { data } = await workspace.read(user);
    const started = requestKey && data.jobs.find(j => j.source === 'rag' && j.requestKey === requestKey && j.createdBy === user.id);
    if (started) return send(response, 200, { job: started });
    const material = data.materials.find(m => m.id === body.materialId);
    requireRule(material, 'NOT_FOUND');
    requireRule(isStoredMaterial(material), 'NOT_READY');
    const exam = ragRequest({ difficulty: body.difficulty, questionTypes: body.questionTypes, count: body.count, subject: body.subject ?? material.subject });
    requireRule(env.EDUWISE_AI_API_URL && env.EDUWISE_RAG_TOKEN, 'AI_NOT_CONFIGURED');
    const form = new FormData();
    form.append('file', new Blob([await loadPdf(material)], { type: PDF_TYPE }), 'source.pdf');
    form.append('subject', exam.subject);
    form.append('difficulty', RAG_DIFFICULTIES[exam.difficulty]);
    for (const type of exam.questionTypes) form.append('question_types', RAG_QUESTION_TYPES[type]);
    form.append('questions_per_type', String(exam.count));
    const upstream = await ai('/api/v1/rag/exams', { method: 'POST', body: form, timeoutMs: 120_000 });
    requireRule(typeof upstream?.job_id === 'string' && UPSTREAM_JOB_ID.test(upstream.job_id), 'AI_UNAVAILABLE');
    const input = serverInput({ materialId: material.id, request: exam, upstreamJobId: upstream.job_id, ...(requestKey && { requestKey }) });
    const result = await commit(workspace, user, 'content.rag.start', input, `rag-start-${upstream.job_id}`);
    const job = result.data.jobs.find(j => j.id === `rag-${upstream.job_id}`);
    send(response, 202, { job: { ...job, upstreamStatus: upstream.status === 'running' ? 'running' : 'queued' } });
  }

  // Records the job's outcome once. If another poll saved it first, return that record.
  async function finish(workspace, user, job, command, input, step) {
    try {
      const result = await commit(workspace, user, command, input, `rag-job-${job.id}-${step}`);
      return result.data.jobs.find(j => j.id === job.id) ?? job;
    } catch (error) {
      if (error?.code !== 'JOB_FINISHED') throw error;
      const { data } = await workspace.read(user);
      return data.jobs.find(j => j.id === job.id) ?? job;
    }
  }

  async function examStatus({ response, user, workspace, send }, jobId) {
    const { data } = await workspace.read(user);
    const job = data.jobs.find(j => j.id === jobId && j.source === 'rag');
    requireRule(job, 'NOT_FOUND');
    if (job.status !== 'running') return send(response, 200, { job });
    let upstream;
    try {
      upstream = await ai(`/api/v1/rag/exams/${encodeURIComponent(job.upstreamJobId)}`, { timeoutMs: 15_000 });
    } catch (error) {
      if (error?.code !== 'JOB_NOT_FOUND' && error?.code !== 'NOT_FOUND') throw error;
      // The AI API keeps jobs in memory, so a restart or expiry loses them.
      const lost = await finish(workspace, user, job, 'content.rag.fail', serverInput({ jobId, code: 'JOB_LOST' }), 'fail');
      return send(response, 200, { job: lost });
    }
    if (upstream?.status === 'succeeded') {
      // Questions come only from the AI result read here, never from the browser.
      const saved = await finish(workspace, user, job, 'content.rag.complete', serverInput({ jobId }, { result: upstream.result }), 'save');
      return send(response, 200, { job: saved });
    }
    if (upstream?.status === 'failed') {
      const code = typeof upstream.error?.code === 'string' && ERROR_CODE.test(upstream.error.code) ? upstream.error.code : 'GENERATION_FAILED';
      const failed = await finish(workspace, user, job, 'content.rag.fail', serverInput({ jobId, code }), 'fail');
      return send(response, 200, { job: failed });
    }
    send(response, 200, { job: { ...job, upstreamStatus: upstream?.status === 'queued' ? 'queued' : 'running' } });
  }

  // Vercel's [jobId].js route may pass the segment as a query parameter instead.
  function jobIdFrom(url) {
    const segment = /^\/api\/rag\/exams\/([^/]+)$/.exec(url.pathname)?.[1];
    if (segment === undefined) return undefined;
    let id;
    try { id = decodeURIComponent(segment); } catch { return undefined; }
    if (id === '[jobId]') id = url.searchParams.get('jobId') ?? '';
    return JOB_ID.test(id) ? id : undefined;
  }

  async function route(ctx) {
    const { route: name, url, request, user } = ctx;
    const jobId = request.method === 'GET' ? jobIdFrom(url) : undefined;
    const known = ['GET /api/rag/config', 'POST /api/rag/upload-token', 'POST /api/rag/materials', 'POST /api/rag/exams'].includes(name);
    if (!known && !jobId) return false;
    requireRule(can(user.role, 'content.write'), 'FORBIDDEN');
    if (name === 'GET /api/rag/config') config(ctx);
    else if (name === 'POST /api/rag/upload-token') await uploadToken(ctx);
    else if (name === 'POST /api/rag/materials') await saveMaterial(ctx);
    else if (name === 'POST /api/rag/exams') await startExam(ctx);
    else await examStatus(ctx, jobId);
    return true;
  }

  return async function handle(ctx) {
    try {
      return await route(ctx);
    } catch (error) {
      const status = error instanceof DomainError && STATUS[error.code];
      if (!status) throw error;
      ctx.send(ctx.response, status, { error: { code: error.code } });
      return true;
    }
  };
}

export const handle = createRagRoutes();
