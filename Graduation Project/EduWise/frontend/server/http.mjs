import { verifyAccount } from './accounts.mjs';
import { DomainError, requireRule } from '../src/domain/workspace.js';
import * as automationRoutes from './routes/automation.mjs';
import * as ragRoutes from './routes/rag.mjs';
import * as riskRoutes from './routes/risk.mjs';
import * as mlRoutes from './routes/ml.mjs';

// Each AI feature owns one route module; see server/routes/README.md.
const extensions = [['/api/rag/', ragRoutes], ['/api/risk/ml-', mlRoutes], ['/api/risk/', riskRoutes], ['/api/automation/', automationRoutes]];
const extensionFor = pathname => extensions.find(([prefix]) => pathname.startsWith(prefix))?.[1];

const sessionDuration = 8 * 60 * 60 * 1000;

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  requireRule(request.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json', 'JSON_REQUIRED');
  const maxBytes = 512 * 1024;
  requireRule(Number(request.headers['content-length'] ?? 0) <= maxBytes, 'PAYLOAD_TOO_LARGE');
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new DomainError('PAYLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new DomainError('VALIDATION'); }
  requireRule(body && typeof body === 'object' && !Array.isArray(body));
  return body;
}

const statusCodes = {
  AUTH_REQUIRED: 401, INVALID_CREDENTIALS: 401, FORBIDDEN: 403, NOT_FOUND: 404,
  CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, PAYLOAD_TOO_LARGE: 413, JSON_REQUIRED: 415,
  TOO_MANY_ATTEMPTS: 429, QUEUE_FULL: 429, CORRUPT: 500,
  AI_UNAVAILABLE: 503, AI_NOT_CONFIGURED: 503, AI_TIMEOUT: 504,
};

export function createHandler({ workspace, accounts, sessions, secure = false, origin = process.env.EDUFLOW_ORIGIN, defer }) {
  let attempts = 0;
  let attemptsResetAt = 0;
  const cookie = (token, seconds) => `eduflow_session=${token}; Max-Age=${seconds}; Path=/api; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const route = `${request.method} ${url.pathname}`;
    const { origin: requestOrigin, host, 'sec-fetch-site': fetchSite } = request.headers;
    const externalOrigin = origin || `${secure ? 'https' : 'http'}://${host}`;
    requireRule(fetchSite !== 'cross-site' && (!requestOrigin || requestOrigin === externalOrigin), 'FORBIDDEN');
    const token = request.headers.cookie?.match(/(?:^|;\s*)eduflow_session=([a-f0-9]{64}(?:[a-f0-9]{64})?)(?=;|$)/)?.[1];
    const now = Date.now();

    if (route === 'POST /api/session') {
      if (now >= attemptsResetAt) {
        attemptsResetAt = now + 60_000;
        attempts = 0;
      }
      requireRule(attempts < 15, 'TOO_MANY_ATTEMPTS');
      attempts++;
      const { email, password } = await readBody(request);
      requireRule(typeof email === 'string' && email.length <= 254 && typeof password === 'string' && password.length <= 256, 'INVALID_CREDENTIALS');
      const account = await verifyAccount(accounts, email, password);
      const identity = account && await workspace.getUser(account.id);
      requireRule(identity, 'INVALID_CREDENTIALS');
      if (token) await sessions.delete(token);
      const newToken = await sessions.create({ userId: identity.id, expiresAt: now + sessionDuration });
      return send(response, 200, { user: identity }, { 'Set-Cookie': cookie(newToken, sessionDuration / 1000) });
    }
    if (route === 'DELETE /api/session') {
      if (token) await sessions.delete(token);
      return send(response, 200, {}, { 'Set-Cookie': cookie('', 0) });
    }
    const session = token && await sessions.get(token);
    const user = session?.expiresAt > now ? await workspace.getUser(session.userId) : undefined;
    const extension = extensionFor(url.pathname);
    if (extension) {
      // Feature modules only ever see authenticated users; they read the raw
      // request themselves so uploads can stream past the JSON body limit.
      requireRule(user, 'AUTH_REQUIRED');
      requireAccountMatch(request, user);
      const handled = await extension.handle({ request, response, route, url, user, workspace, readBody, send, requireRule, DomainError, defer });
      if (handled !== false) return;
      return send(response, 404, { error: { code: 'NOT_FOUND' } });
    }
    if (route === 'GET /api/session') {
      requireRule(user, 'AUTH_REQUIRED');
      return send(response, 200, { user });
    }
    if (route === 'GET /api/workspace') {
      requireRule(user, 'AUTH_REQUIRED');
      requireAccountMatch(request, user);
      return send(response, 200, await workspace.read(user));
    }
    if (route === 'POST /api/workspace/commands') {
      requireRule(user, 'AUTH_REQUIRED');
      requireAccountMatch(request, user);
      const { command, input, expectedRevision } = await readBody(request);
      const idempotencyKey = request.headers['idempotency-key'];
      requireRule(typeof command === 'string' && input && typeof input === 'object' && !Array.isArray(input));
      requireRule(Number.isSafeInteger(expectedRevision) && expectedRevision >= 0);
      requireRule(typeof idempotencyKey === 'string' && /^[\w-]{1,100}$/.test(idempotencyKey));
      const result = await workspace.execute(user, command, input, { expectedRevision, idempotencyKey });
      return send(response, 200, result);
    }
    send(response, 404, { error: { code: 'NOT_FOUND' } });
  }

  return async (request, response) => {
    try { await handle(request, response); }
    catch (error) {
      const code = error instanceof DomainError ? error.code : 'API_UNAVAILABLE';
      const status = statusCodes[code] ?? (error instanceof DomainError ? 422 : 500);
      if (status >= 500) console.error(error);
      send(response, status, { error: { code } });
    }
  };
}

function requireAccountMatch(request, user) {
  const expected = request.headers['x-workspace-account'];
  requireRule(!expected || expected === user.id, 'AUTH_REQUIRED');
}
