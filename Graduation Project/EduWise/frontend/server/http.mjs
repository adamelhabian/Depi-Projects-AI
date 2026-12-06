import { verifyAccount } from './accounts.mjs';
import { createBackendAuth } from './lib/backendAuth.mjs';
import { DomainError, requireRule } from '../src/domain/workspace.js';
import * as automationRoutes from './routes/automation.mjs';
import * as ragRoutes from './routes/rag.mjs';
import * as riskRoutes from './routes/risk.mjs';
import * as mlRoutes from './routes/ml.mjs';
import * as secretariesRoutes from './routes/secretaries.mjs';

// Each AI feature owns one route module; see server/routes/README.md.
const extensions = [
  ['/api/rag/', ragRoutes],
  ['/api/risk/ml-', mlRoutes],
  ['/api/risk/', riskRoutes],
  ['/api/automation/', automationRoutes],
  ['/api/secretaries', secretariesRoutes],
];
const extensionFor = pathname => extensions.find(([prefix]) => (
  prefix === '/api/secretaries' ? pathname === prefix || pathname.startsWith(`${prefix}/`) : pathname.startsWith(prefix)
))?.[1];

const sessionDuration = 8 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  AUTH_REQUIRED: 401, INVALID_CREDENTIALS: 401, FORBIDDEN: 403, BACKEND_AUTH_REQUIRED: 403, NOT_FOUND: 404,
  CONFLICT: 409, EMAIL_EXISTS: 409, IDEMPOTENCY_CONFLICT: 409, PAYLOAD_TOO_LARGE: 413, JSON_REQUIRED: 415,
  TOO_MANY_ATTEMPTS: 429, QUEUE_FULL: 429, CORRUPT: 500,
  AI_UNAVAILABLE: 503, AI_NOT_CONFIGURED: 503, AI_TIMEOUT: 504,
};

export function createHandler({ workspace, accounts, sessions, secure = false, origin = process.env.EDUFLOW_ORIGIN, defer, backendAuth = createBackendAuth() }) {
  let attempts = 0;
  let attemptsResetAt = 0;
  const cookie = (token, seconds) => `eduflow_session=${token}; Max-Age=${seconds}; Path=/api; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

  function checkAuthRateLimit(now) {
    if (now >= attemptsResetAt) {
      attemptsResetAt = now + 60_000;
      attempts = 0;
    }
    requireRule(attempts < 15, 'TOO_MANY_ATTEMPTS');
    attempts++;
  }

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const rewrittenPath = url.searchParams.get('__path');
    if (
      url.pathname === '/api/session'
      && rewrittenPath
      && !/[?#\\]|\.\./.test(rewrittenPath)
      && (rewrittenPath === '/api/auth/register' || rewrittenPath === '/api/secretaries' || rewrittenPath.startsWith('/api/secretaries/'))
    ) {
      url.searchParams.delete('__path');
      url.pathname = rewrittenPath;
    }
    const route = `${request.method} ${url.pathname}`;
    const { origin: requestOrigin, host, 'sec-fetch-site': fetchSite } = request.headers;
    const externalOrigin = origin || `${secure ? 'https' : 'http'}://${host}`;
    requireRule(fetchSite !== 'cross-site' && (!requestOrigin || requestOrigin === externalOrigin), 'FORBIDDEN');
    const token = request.headers.cookie?.match(/(?:^|;\s*)eduflow_session=([a-f0-9]{64}(?:[a-f0-9]{64})?)(?=;|$)/)?.[1];
    const now = Date.now();

    if (route === 'POST /api/session') {
      checkAuthRateLimit(now);
      const { email, password } = await readBody(request);
      requireRule(typeof email === 'string' && email.length <= 254 && typeof password === 'string' && password.length <= 256, 'INVALID_CREDENTIALS');
      const account = await verifyAccount(accounts, email, password);
      const localIdentity = account && await workspace.getUser(account.id);
      if (localIdentity) {
        if (token) await sessions.delete(token);
        const newToken = await sessions.create({ userId: localIdentity.id, expiresAt: now + sessionDuration });
        return send(response, 200, { user: localIdentity }, { 'Set-Cookie': cookie(newToken, sessionDuration / 1000) });
      }
      requireRule(backendAuth.configured(), 'INVALID_CREDENTIALS');
      const backendSession = await backendAuth.login(email, password);
      if (token) await sessions.delete(token);
      const newToken = await sessions.create({
        userId: backendSession.user.id,
        expiresAt: now + sessionDuration,
        backendAuth: backendSession,
      });
      return send(response, 200, { user: backendSession.user }, { 'Set-Cookie': cookie(newToken, sessionDuration / 1000) });
    }
    if (route === 'POST /api/auth/register') {
      checkAuthRateLimit(now);
      const body = await readBody(request);
      const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const specialization = typeof body.specialization === 'string' ? body.specialization.trim() : '';
      requireRule(fullName.length >= 2 && fullName.length <= 150, 'VALIDATION');
      requireRule(email.length <= 254 && EMAIL_RE.test(email), 'VALIDATION');
      requireRule(password.length >= 8 && password.length <= 128, 'VALIDATION');
      requireRule(specialization.length <= 100, 'VALIDATION');
      requireRule(!accounts.some(entry => entry.email === email), 'EMAIL_EXISTS');
      requireRule(backendAuth.configured(), 'API_UNAVAILABLE');
      const backendSession = await backendAuth.registerTeacher({
        fullName,
        email,
        password,
        specialization: specialization || null,
      });
      if (token) await sessions.delete(token);
      const newToken = await sessions.create({
        userId: backendSession.user.id,
        expiresAt: now + sessionDuration,
        backendAuth: backendSession,
      });
      return send(response, 201, { user: backendSession.user }, { 'Set-Cookie': cookie(newToken, sessionDuration / 1000) });
    }
    if (route === 'DELETE /api/session') {
      if (token) await sessions.delete(token);
      return send(response, 200, {}, { 'Set-Cookie': cookie('', 0) });
    }
    const session = token && await sessions.get(token);
    const activeSession = session?.expiresAt > now ? session : undefined;
    const backendToken = activeSession?.backendAuth?.accessToken ?? null;
    const user = activeSession
      ? (activeSession.backendAuth?.user ?? await workspace.getUser(activeSession.userId))
      : undefined;
    const extension = extensionFor(url.pathname);
    if (extension) {
      // Feature modules only ever see authenticated users; they read the raw
      // request themselves so uploads can stream past the JSON body limit.
      requireRule(user, 'AUTH_REQUIRED');
      requireAccountMatch(request, user);
      const handled = await extension.handle({ request, response, route, url, user, backendToken, workspace, readBody, send, requireRule, DomainError, defer });
      if (handled !== false) return;
      return send(response, 404, { error: { code: 'NOT_FOUND' } });
    }
    if (route === 'GET /api/session') {
      requireRule(user, 'AUTH_REQUIRED');
      if (backendToken && backendAuth.configured()) {
        try {
          const freshUser = await backendAuth.profile(backendToken);
          return send(response, 200, { user: freshUser });
        } catch (error) {
          if (error instanceof DomainError && (error.code === 'AUTH_REQUIRED' || error.code === 'INVALID_CREDENTIALS')) {
            if (token) await sessions.delete(token);
            return send(response, 401, { error: { code: 'AUTH_REQUIRED' } }, { 'Set-Cookie': cookie('', 0) });
          }
        }
      }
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
