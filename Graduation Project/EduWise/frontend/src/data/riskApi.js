import { accountHeader, request } from './client.js';

// Browser calls to /api/risk/*. Every method here is spread into `api` in api.js.
// Only the student ID and What-If values are sent: the server builds the model
// features from saved records (server/routes/risk.mjs).
export const riskApi = {
  /** @returns {Promise<object>} The `evaluation` documented in server/routes/risk.mjs. */
  evaluateRisk: (studentId, { signal, actorId } = {}) => request({
    method: 'post', url: '/risk/evaluate', signal, headers: accountHeader(actorId), data: { studentId },
  }).then(result => result.evaluation),
  /** @param {Record<string, number>} improvements Model measurements to try, e.g. `{ attendance_rate: 0.9 }`. */
  simulateRisk: (studentId, improvements, { signal, actorId } = {}) => request({
    method: 'post', url: '/risk/simulate', signal, headers: accountHeader(actorId), data: { studentId, improvements },
  }).then(result => result.simulation),
  /** @returns {Promise<object>} The `dropout` documented in server/routes/risk.mjs. */
  predictDropout: (studentId, { signal, actorId } = {}) => request({
    method: 'post', url: '/risk/dropout', signal, headers: accountHeader(actorId), data: { studentId },
  }).then(result => result.dropout),
  /** @returns {Promise<object>} The `segment` documented in server/routes/risk.mjs. */
  studentSegment: (studentId, { signal, actorId } = {}) => request({
    method: 'post', url: '/risk/segment', signal, headers: accountHeader(actorId), data: { studentId },
  }).then(result => result.segment),
};

// The latest evaluation per account and student in this tab, so the student list
// can show what a profile already fetched instead of calling the model per row.
// `inputs` is the attendance summary the result was fetched for; a list only shows
// a result whose inputs still match. Use with useSyncExternalStore(subscribe, version).
const evaluations = new Map();
const listeners = new Set();
let version = 0;
const keyFor = (actorId, studentId) => `${actorId}\u0000${studentId}`;
export const riskEvaluations = {
  get: (actorId, studentId) => evaluations.get(keyFor(actorId, studentId)),
  set(actorId, studentId, entry) {
    evaluations.set(keyFor(actorId, studentId), entry);
    version++;
    for (const listener of listeners) listener();
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};
export const attendanceInputs = summary => `${summary.rate}|${summary.absent}`;
