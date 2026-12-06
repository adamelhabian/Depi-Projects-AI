import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createHandler } from '../server/http.mjs';
import { createBackendAuth } from '../server/lib/backendAuth.mjs';
import { callAi } from '../server/lib/aiClient.mjs';
import { createSecretariesRoutes } from '../server/routes/secretaries.mjs';
import { applyWorkspaceCommand, freshWorkspace, workspaceResponse, workspaceUser } from '../server/workspace.mjs';
import { can, DomainError, requireRule } from '../src/domain/workspace.js';

function fakeResponse() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, headers = {}) {
      this.status = status;
      this.headers = headers;
    },
    end(text) {
      this.body = text ? JSON.parse(text) : null;
    },
  };
}

function jsonRequest(method, url, body, { cookie, headers = {} } = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const stream = Readable.from(payload ? [payload] : []);
  return Object.assign(stream, {
    method,
    url,
    headers: {
      host: 'localhost',
      ...(cookie && { cookie }),
      ...(payload && { 'content-type': 'application/json', 'content-length': String(payload.length) }),
      ...headers,
    },
  });
}

test('teacher registration, backend login fallback, and secretary routes work alongside static accounts', async t => {
  const previousApiUrl = process.env.EDUWISE_AI_API_URL;
  t.after(() => {
    if (previousApiUrl === undefined) delete process.env.EDUWISE_AI_API_URL;
    else process.env.EDUWISE_AI_API_URL = previousApiUrl;
  });

  let state = freshWorkspace();
  const sessions = new Map();
  let seq = 0;

  const teacherUuid = '11111111-1111-4111-8111-111111111111';
  const secretaryUuid = '22222222-2222-4222-8222-222222222222';
  const backendUsers = new Map();
  const secretaries = new Map();

  const fakeFetch = async (url, init) => {
    const pathname = new URL(url).pathname;
    const method = init.method || 'GET';
    const auth = init.headers?.Authorization || '';

    if (method === 'POST' && pathname === '/teachers/register') {
      const body = JSON.parse(init.body);
      if (backendUsers.has(body.email)) {
        return new Response(JSON.stringify({ detail: 'Email is already registered' }), { status: 409 });
      }
      const user = {
        id: teacherUuid,
        full_name: body.full_name,
        email: body.email,
        role: 'TEACHER',
        specialization: body.specialization,
        is_active: true,
      };
      backendUsers.set(body.email, { ...user, password: body.password, token: 'jwt-teacher' });
      return new Response(JSON.stringify(user), { status: 201 });
    }

    if (method === 'POST' && pathname === '/auth/login') {
      const params = new URLSearchParams(String(init.body));
      const user = backendUsers.get(params.get('username'));
      if (!user || user.password !== params.get('password') || !user.is_active) {
        return new Response(JSON.stringify({ detail: 'Incorrect email or password' }), { status: 401 });
      }
      return new Response(JSON.stringify({ access_token: user.token, token_type: 'bearer' }), { status: 200 });
    }

    if (method === 'GET' && pathname === '/auth/me') {
      const token = auth.replace(/^Bearer\s+/i, '');
      const user = [...backendUsers.values()].find(u => u.token === token && u.is_active);
      if (!user) return new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401 });
      return new Response(JSON.stringify(user), { status: 200 });
    }

    if (pathname === '/secretaries/' && method === 'GET') {
      assert.equal(auth, 'Bearer jwt-teacher');
      return new Response(JSON.stringify([...secretaries.values()]), { status: 200 });
    }

    if (pathname === '/secretaries/' && method === 'POST') {
      assert.equal(auth, 'Bearer jwt-teacher');
      const body = JSON.parse(init.body);
      const sec = {
        id: secretaryUuid,
        full_name: body.full_name,
        email: body.email,
        role: 'SECRETARY',
        teacher_id: teacherUuid,
        is_active: true,
        permissions: {},
      };
      secretaries.set(secretaryUuid, sec);
      backendUsers.set(body.email, { ...sec, password: body.password, token: 'jwt-secretary' });
      return new Response(JSON.stringify(sec), { status: 201 });
    }

    const permMatch = pathname.match(/^\/secretaries\/([^/]+)\/permissions$/);
    if (permMatch && method === 'PATCH') {
      assert.equal(auth, 'Bearer jwt-teacher');
      const sec = secretaries.get(permMatch[1]);
      const body = JSON.parse(init.body);
      sec.permissions = { ...body.permissions };
      backendUsers.get(sec.email).permissions = { ...sec.permissions };
      return new Response(JSON.stringify(sec), { status: 200 });
    }

    const statusMatch = pathname.match(/^\/secretaries\/([^/]+)\/status$/);
    if (statusMatch && method === 'PATCH') {
      assert.equal(auth, 'Bearer jwt-teacher');
      const sec = secretaries.get(statusMatch[1]);
      const body = JSON.parse(init.body);
      sec.is_active = body.is_active;
      backendUsers.get(sec.email).is_active = body.is_active;
      return new Response(JSON.stringify(sec), { status: 200 });
    }

    return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404 });
  };

  process.env.EDUWISE_AI_API_URL = 'http://backend.test';
  const injectedCallAi = (path, opts) => callAi(path, { ...opts, fetchImpl: fakeFetch });
  const backendAuth = createBackendAuth({
    baseUrl: () => 'http://backend.test',
    callAi: injectedCallAi,
  });

  const handler = createHandler({
    accounts: [],
    origin: 'http://localhost',
    backendAuth,
    workspace: {
      getUser: id => workspaceUser(state, id),
      read: user => workspaceResponse(state, user),
      execute(user, command, input, options) {
        state = applyWorkspaceCommand(state, user, command, input, options);
        return workspaceResponse(state, user);
      },
    },
    sessions: {
      get: id => sessions.get(id),
      delete: id => sessions.delete(id),
      create(session) {
        const id = String(++seq).padStart(64, 'a');
        sessions.set(id, session);
        return id;
      },
    },
  });

  // 1. Register teacher
  const regRes = fakeResponse();
  await handler(jsonRequest('POST', '/api/auth/register', {
    fullName: 'Dr. Mona Ali',
    email: 'mona@eduwise.test',
    password: 'Password123!',
    specialization: 'Physics',
  }), regRes);
  assert.equal(regRes.status, 201);
  assert.equal(regRes.body.user.id, teacherUuid);
  assert.equal(regRes.body.user.role, 'teacher');
  assert.equal(regRes.body.user.authSource, 'backend');
  const teacherCookie = regRes.headers['Set-Cookie'].split(';')[0];

  // Duplicate teacher register yields 409 EMAIL_EXISTS
  const dupRes = fakeResponse();
  await handler(jsonRequest('POST', '/api/auth/register', {
    fullName: 'Dr. Mona Ali',
    email: 'mona@eduwise.test',
    password: 'Password123!',
  }), dupRes);
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.body.error.code, 'EMAIL_EXISTS');

  // 2. Registered teacher can read workspace and execute allowed command
  const wsRes = fakeResponse();
  await handler(jsonRequest('GET', '/api/workspace', undefined, { cookie: teacherCookie }), wsRes);
  assert.equal(wsRes.status, 200);
  assert.equal(wsRes.body.data.groups.length, 3);

  // 3. Secretary routes handler: create, list, update permissions, toggle status
  const secRoutes = createSecretariesRoutes({ callAi: injectedCallAi, baseUrl: () => 'http://backend.test' });
  const runSecRoute = async (method, path, body, { user = regRes.body.user, backendToken = 'jwt-teacher' } = {}) => {
    const response = fakeResponse();
    const url = new URL(`http://localhost${path}`);
    await secRoutes({
      request: jsonRequest(method, path, body),
      response,
      url,
      user,
      backendToken,
      readBody: async () => body,
      send: (res, status, data) => { res.writeHead(status); res.end(JSON.stringify(data)); },
      requireRule,
      DomainError,
    });
    return response;
  };

  await assert.rejects(
    runSecRoute('GET', '/api/secretaries', undefined, { user: { id: 'user-teacher', role: 'teacher' }, backendToken: null }),
    { code: 'BACKEND_AUTH_REQUIRED' }
  );
  await assert.rejects(
    runSecRoute('GET', '/api/secretaries', undefined, { user: { id: 'user-admin', role: 'admin' }, backendToken: 'jwt-teacher' }),
    { code: 'FORBIDDEN' }
  );

  const createdSec = await runSecRoute('POST', '/api/secretaries', {
    fullName: 'Sara Sec',
    email: 'sara@eduwise.test',
    password: 'Password123!',
  });
  assert.equal(createdSec.status, 201);
  assert.equal(createdSec.body.secretary.id, secretaryUuid);

  const listedSec = await runSecRoute('GET', '/api/secretaries');
  assert.equal(listedSec.status, 200);
  assert.equal(listedSec.body.secretaries.length, 1);

  const permRes = await runSecRoute('PATCH', `/api/secretaries/${secretaryUuid}/permissions`, {
    permissions: { students: true, payments: true, attendance: false },
  });
  assert.equal(permRes.status, 200);
  assert.equal(permRes.body.secretary.permissions.payments, true);

  // 4. Secretary logs in via POST /api/session and inherits Supabase permissions
  const secLogin = fakeResponse();
  await handler(jsonRequest('POST', '/api/session', {
    email: 'sara@eduwise.test',
    password: 'Password123!',
  }), secLogin);
  assert.equal(secLogin.status, 200);
  assert.equal(secLogin.body.user.role, 'secretary');
  assert.equal(secLogin.body.user.permissions.payments, true);
  assert.equal(can('secretary', 'payments', secLogin.body.user), true);
  assert.equal(can('secretary', 'attendance', secLogin.body.user), false);
  const secCookie = secLogin.headers['Set-Cookie'].split(';')[0];

  // Deactivate secretary invalidates GET /api/session
  const statusRes = await runSecRoute('PATCH', `/api/secretaries/${secretaryUuid}/status`, { isActive: false });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.secretary.isActive, false);

  const meAfterDisable = fakeResponse();
  await handler(jsonRequest('GET', '/api/session', undefined, { cookie: secCookie }), meAfterDisable);
  assert.equal(meAfterDisable.status, 401);
  assert.equal(meAfterDisable.body.error.code, 'AUTH_REQUIRED');

  // 5. Vercel rewrite target (/api/session?__path=...) dispatches cleanly
  const rewrittenRes = fakeResponse();
  await handler(jsonRequest('GET', '/api/session?__path=/api/secretaries/11111111-1111-4111-8111-111111111111/permissions'), rewrittenRes);
  assert.equal(rewrittenRes.status, 401);
  assert.equal(rewrittenRes.body.error.code, 'AUTH_REQUIRED');
});
