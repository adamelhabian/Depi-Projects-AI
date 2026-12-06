import { accountHeader, request } from './client.js';
import { automationApi } from './automationApi.js';
import { ragApi } from './ragApi.js';
import { riskApi } from './riskApi.js';
import { secretariesApi } from './secretariesApi.js';

export const api = {
  session: signal => request({ method: 'get', url: '/session', signal }),
  login: (email, password) => request({ method: 'post', url: '/session', data: { email, password } }),
  registerTeacher: ({ fullName, email, password, specialization }) => request({
    method: 'post',
    url: '/auth/register',
    data: { fullName, email, password, specialization },
  }),
  logout: () => request({ method: 'delete', url: '/session' }),
  read: (role, { signal, actorId }) => request({
    method: 'get', url: '/workspace', signal, headers: accountHeader(actorId),
  }),
  execute: (command, input, { actorId, idempotencyKey, expectedRevision }) => request({
    method: 'post', url: '/workspace/commands',
    headers: { ...accountHeader(actorId), 'Idempotency-Key': idempotencyKey },
    data: { command, input, expectedRevision },
  }),
  ...ragApi,
  ...riskApi,
  ...automationApi,
  ...secretariesApi,
};
