// Browser calls to /api/rag/*. Every method here is spread into `api` in api.js.
// The AI token and Blob credentials stay on the server: on Vercel the browser only receives a
// short-lived permission to upload one PDF under its own account's folder.
import { accountHeader, request } from './client.js';

const failure = code => Object.assign(new Error(code), { code });
const accountHeaders = actorId => (actorId ? accountHeader(actorId) : {});

/** A readable, storage-safe file name. Blob adds a random suffix, so names never collide. */
export function blobFileName(name) {
  const base = String(name).replace(/\.pdf$/i, '').normalize('NFKD').replace(/[^\w.-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '').replace(/-{2,}/g, '-').replace(/\.{2,}/g, '.').slice(0, 80).replace(/[-.]+$/, '');
  return `${base || 'source'}.pdf`;
}

export const ragApi = {
  /** `{ upload: 'local' | 'blob' | 'unavailable', blobFlow, uploadPrefix, maxBytes, generation }` */
  ragConfig: ({ actorId, signal } = {}) => request({ method: 'get', url: '/rag/config', signal, headers: accountHeaders(actorId) }),

  /** Uploads one PDF and records it as a ready material. Resolves to `{ material }`. */
  async ragUploadMaterial({ config, file, subject, grade, idempotencyKey, actorId, signal, onProgress, pathname, onStored }) {
    const headers = { ...accountHeaders(actorId), 'Idempotency-Key': idempotencyKey };
    if (config?.upload === 'local') {
      const form = new FormData();
      form.append('file', new Blob([file], { type: 'application/pdf' }), file.name);
      form.append('subject', subject);
      form.append('grade', grade);
      return request({
        method: 'post', url: '/rag/materials', data: form, signal, timeout: 300_000, headers,
        onUploadProgress: event => onProgress?.(event.total ? event.loaded / event.total : 0),
      });
    }
    if (config?.upload !== 'blob') throw failure('UPLOAD_UNAVAILABLE');
    if (!pathname) {
      try {
        const { upload, uploadPresigned } = await import('@vercel/blob/client');
        const put = config.blobFlow === 'presigned' ? uploadPresigned : upload;
        const stored = await put(`${config.uploadPrefix}${blobFileName(file.name)}`, file, {
          access: 'private', contentType: 'application/pdf', handleUploadUrl: '/api/rag/upload-token',
          headers: accountHeaders(actorId), abortSignal: signal,
          onUploadProgress: event => onProgress?.(event.percentage / 100),
        });
        pathname = stored.pathname;
        onStored?.(pathname);
      } catch (error) {
        if (signal?.aborted) throw error;
        // The Blob client hides the server's reason; the file was already checked locally.
        throw failure('UPLOAD_FAILED');
      }
    }
    return request({
      method: 'post', url: '/rag/materials', signal, timeout: 60_000, headers,
      data: { pathname, name: file.name, subject, grade },
    });
  },

  /** Starts a RAG exam job for a ready uploaded material. Resolves to `{ job }`. */
  ragStartExam: (input, { actorId, idempotencyKey, signal } = {}) => request({
    method: 'post', url: '/rag/exams', data: input, signal, timeout: 180_000,
    headers: { ...accountHeaders(actorId), 'Idempotency-Key': idempotencyKey },
  }),

  /** Reads a RAG job; the server saves the draft or failure once the AI job ends. */
  ragExamStatus: (jobId, { actorId, signal } = {}) => request({
    method: 'get', url: `/rag/exams/${encodeURIComponent(jobId)}`, signal, timeout: 30_000, headers: accountHeaders(actorId),
  }),
};
