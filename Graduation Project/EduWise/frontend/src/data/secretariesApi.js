import { accountHeader, request } from './client.js';

export const secretariesApi = {
  listSecretaries: ({ signal, actorId } = {}) => request({
    method: 'get',
    url: '/secretaries',
    signal,
    headers: accountHeader(actorId),
  }).then(result => result.secretaries),
  createSecretary: ({ fullName, email, password }, { actorId } = {}) => request({
    method: 'post',
    url: '/secretaries',
    headers: accountHeader(actorId),
    data: { fullName, email, password },
  }).then(result => result.secretary),
  updateSecretaryPermissions: (secretaryId, permissions, { actorId } = {}) => request({
    method: 'patch',
    url: `/secretaries/${encodeURIComponent(secretaryId)}/permissions`,
    headers: accountHeader(actorId),
    data: { permissions },
  }).then(result => result.secretary),
  updateSecretaryStatus: (secretaryId, isActive, { actorId } = {}) => request({
    method: 'patch',
    url: `/secretaries/${encodeURIComponent(secretaryId)}/status`,
    headers: accountHeader(actorId),
    data: { isActive },
  }).then(result => result.secretary),
};
