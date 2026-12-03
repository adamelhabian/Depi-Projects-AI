import { DomainError } from '../../src/domain/workspace.js';

// Calls the Python AI API (src/main.py). Upstream bodies and tokens never reach
// the browser: failures become the BFF's own { error: { code } } codes.
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

function upstreamCode(status, detail) {
  const code = typeof detail?.code === 'string' && CODE.test(detail.code) ? detail.code : null;
  if (status === 401 || status === 403 || code === 'RAG_NOT_CONFIGURED') return 'AI_NOT_CONFIGURED';
  if (status === 404) return code || 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 413) return code || 'PAYLOAD_TOO_LARGE';
  if (status === 422) return code || 'VALIDATION';
  if (status === 429) return 'QUEUE_FULL';
  if (status === 503 && ['PROVIDER_ERROR', 'AI_NOT_CONFIGURED'].includes(code)) return code;
  return 'AI_UNAVAILABLE';
}

/**
 * @param {string} path API path such as `/api/v1/rag/exams`.
 * @param {{ token: string | undefined, method?: string, body?: unknown, headers?: Record<string, string>,
 *   signal?: AbortSignal, timeoutMs?: number, baseUrl?: string, fetchImpl?: typeof fetch }} options
 *   `body` is sent as JSON unless it is FormData, a Blob or a stream.
 * @returns {Promise<any>} The parsed JSON response.
 */
export async function callAi(path, { token, method = 'GET', body, headers = {}, signal, timeoutMs = 30_000,
  baseUrl = process.env.EDUWISE_AI_API_URL, fetchImpl = fetch } = {}) {
  if (!baseUrl || !token) throw new DomainError('AI_NOT_CONFIGURED');
  const raw = body === undefined || body instanceof FormData || body instanceof Blob || typeof body?.getReader === 'function';
  const timeout = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchImpl(new URL(path, baseUrl), {
      method,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(!raw && { 'Content-Type': 'application/json' }), ...headers },
      body: raw ? body : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(typeof body?.getReader === 'function' && { duplex: 'half' }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new DomainError(timeout.aborted ? 'AI_TIMEOUT' : 'AI_UNAVAILABLE');
  }
  let payload = null;
  try { payload = await response.json(); } catch { /* non-JSON upstream body */ }
  if (!response.ok) throw new DomainError(upstreamCode(response.status, payload?.detail));
  if (payload === null) throw new DomainError('AI_UNAVAILABLE');
  return payload;
}
