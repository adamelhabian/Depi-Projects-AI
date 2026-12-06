import { callAi as defaultCallAi } from '../lib/aiClient.mjs';
import { requireRule } from '../../src/domain/workspace.js';

export const SECRETARY_PERMISSIONS = [
  'students',
  'study_groups',
  'attendance',
  'payments',
  'homework',
  'exams',
  'grades',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeSecretary(raw) {
  const perms = raw?.permissions && typeof raw.permissions === 'object' ? raw.permissions : {};
  return {
    id: String(raw.id),
    fullName: String(raw.full_name ?? ''),
    email: String(raw.email ?? ''),
    role: String(raw.role ?? 'SECRETARY').toLowerCase(),
    teacherId: String(raw.teacher_id ?? ''),
    isActive: Boolean(raw.is_active),
    permissions: Object.fromEntries(SECRETARY_PERMISSIONS.map(key => [key, perms[key] === true])),
  };
}

function validateSecretaryCreate(body) {
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  requireRule(fullName.length >= 2 && fullName.length <= 150, 'VALIDATION');
  requireRule(email.length <= 254 && EMAIL_RE.test(email), 'VALIDATION');
  requireRule(password.length >= 8 && password.length <= 128, 'VALIDATION');
  return { full_name: fullName, email, password };
}

function validatePermissions(body) {
  const raw = body?.permissions;
  requireRule(raw && typeof raw === 'object' && !Array.isArray(raw), 'VALIDATION');
  const entries = Object.entries(raw);
  requireRule(entries.every(([key, value]) => SECRETARY_PERMISSIONS.includes(key) && typeof value === 'boolean'), 'VALIDATION');
  return Object.fromEntries(entries);
}

/**
 * @param {{ callAi?: typeof defaultCallAi, baseUrl?: () => string | undefined }} [options]
 */
export function createSecretariesRoutes({ callAi = defaultCallAi, baseUrl = () => process.env.EDUWISE_AI_API_URL } = {}) {
  const upstream = (path, token, options = {}) => callAi(path, {
    ...options,
    token,
    authMode: 'user',
    baseUrl: baseUrl(),
    timeoutMs: 12_000,
  });

  return async function handle(ctx) {
    const { request, response, url: { pathname }, user, backendToken, readBody, send } = ctx;
    const method = request.method;

    if (pathname === '/api/secretaries' || pathname === '/api/secretaries/') {
      requireRule(user.role === 'teacher', 'FORBIDDEN');
      requireRule(typeof backendToken === 'string' && backendToken.length > 0, 'BACKEND_AUTH_REQUIRED');
      if (method === 'GET') {
        const list = await upstream('/secretaries/', backendToken);
        return send(response, 200, { secretaries: Array.isArray(list) ? list.map(normalizeSecretary) : [] });
      }
      if (method === 'POST') {
        const payload = validateSecretaryCreate(await readBody(request));
        const created = await upstream('/secretaries/', backendToken, { method: 'POST', body: payload });
        return send(response, 201, { secretary: normalizeSecretary(created) });
      }
      return false;
    }

    const permMatch = pathname.match(/^\/api\/secretaries\/([^/]+)\/permissions$/);
    if (permMatch && method === 'PATCH') {
      requireRule(user.role === 'teacher', 'FORBIDDEN');
      requireRule(typeof backendToken === 'string' && backendToken.length > 0, 'BACKEND_AUTH_REQUIRED');
      const secretaryId = permMatch[1];
      requireRule(UUID_RE.test(secretaryId), 'VALIDATION');
      const permissions = validatePermissions(await readBody(request));
      const updated = await upstream(`/secretaries/${secretaryId}/permissions`, backendToken, {
        method: 'PATCH',
        body: { permissions },
      });
      return send(response, 200, { secretary: normalizeSecretary(updated) });
    }

    const statusMatch = pathname.match(/^\/api\/secretaries\/([^/]+)\/status$/);
    if (statusMatch && method === 'PATCH') {
      requireRule(user.role === 'teacher', 'FORBIDDEN');
      requireRule(typeof backendToken === 'string' && backendToken.length > 0, 'BACKEND_AUTH_REQUIRED');
      const secretaryId = statusMatch[1];
      requireRule(UUID_RE.test(secretaryId), 'VALIDATION');
      const body = await readBody(request);
      requireRule(typeof body.isActive === 'boolean', 'VALIDATION');
      const updated = await upstream(`/secretaries/${secretaryId}/status`, backendToken, {
        method: 'PATCH',
        body: { is_active: body.isActive },
      });
      return send(response, 200, { secretary: normalizeSecretary(updated) });
    }

    return false;
  };
}

export const handle = createSecretariesRoutes();
