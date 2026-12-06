import { DomainError, ROLES } from '../../src/domain/workspace.js';
import { callAi as defaultCallAi } from './aiClient.mjs';

export function normalizeBackendUser(profile) {
  const role = typeof profile?.role === 'string' ? profile.role.toLowerCase() : '';
  if (!profile?.id || !ROLES.includes(role) || profile.is_active === false) {
    throw new DomainError('INVALID_CREDENTIALS');
  }
  const fullName = String(profile.full_name || profile.email || '').trim();
  const permissions = profile.permissions && typeof profile.permissions === 'object'
    ? Object.fromEntries(Object.entries(profile.permissions).map(([k, v]) => [k, v === true]))
    : null;
  return {
    id: String(profile.id),
    centerId: 'nile',
    role,
    name: [fullName, fullName],
    email: String(profile.email || ''),
    specialization: typeof profile.specialization === 'string' ? profile.specialization : null,
    permissions,
    authSource: 'backend',
  };
}

export function createBackendAuth({ callAi = defaultCallAi, baseUrl = () => process.env.EDUWISE_AI_API_URL } = {}) {
  const configured = () => Boolean(baseUrl());

  async function profile(accessToken) {
    const raw = await callAi('/auth/me', {
      token: accessToken,
      authMode: 'user',
      method: 'GET',
      baseUrl: baseUrl(),
      timeoutMs: 10_000,
    });
    return normalizeBackendUser(raw);
  }

  async function login(email, password) {
    const form = new URLSearchParams({
      username: email.trim().toLowerCase(),
      password,
    });
    const tokenPayload = await callAi('/auth/login', {
      authMode: 'anonymous',
      method: 'POST',
      body: form,
      baseUrl: baseUrl(),
      timeoutMs: 10_000,
    });
    const accessToken = tokenPayload?.access_token;
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new DomainError('INVALID_CREDENTIALS');
    }
    const user = await profile(accessToken);
    return { accessToken, user };
  }

  async function registerTeacher({ fullName, email, password, specialization }) {
    await callAi('/teachers/register', {
      authMode: 'anonymous',
      method: 'POST',
      body: {
        full_name: fullName,
        email,
        password,
        specialization: specialization || null,
      },
      baseUrl: baseUrl(),
      timeoutMs: 12_000,
    });
    return login(email, password);
  }

  return { configured, login, registerTeacher, profile };
}
