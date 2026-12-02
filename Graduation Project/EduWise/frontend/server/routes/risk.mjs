import { callAi as defaultCallAi } from '../lib/aiClient.mjs';
import { studentSnapshot } from '../lib/studentSnapshot.mjs';
import { can, DomainError, requireRule } from '../../src/domain/workspace.js';

// /api/risk/* routes: read-only academic risk evaluation and What-If simulation
// (see README.md here). The browser sends a student ID and, for What-If, the
// measurements to try. Model features are always built here from saved
// records, and the Python API (src/backend/api/v1/risk_endpoints.py) runs the
// model with EDUWISE_RISK_TOKEN. Nothing is stored and no alert is sent.
//
// POST /api/risk/evaluate { studentId }               -> { evaluation }
// POST /api/risk/simulate { studentId, improvements } -> { simulation }
//
// Errors: FORBIDDEN, VALIDATION, NOT_FOUND (unknown or out-of-scope student),
// INSUFFICIENT_DATA (no recorded attendance yet), INVALID_IMPROVEMENTS, and the
// AI codes of aiClient.mjs (AI_NOT_CONFIGURED, AI_UNAVAILABLE, AI_TIMEOUT).

const RATE = { max: 1 }, SCORE = { max: 100 }, SESSIONS = { max: 8, integer: true };
/** Model measurements and their ranges, as StudentSnapshot defines them. */
export const MEASUREMENTS = {
  attendance_rate: RATE, homework_completion_rate: RATE,
  average_quiz_score: SCORE, midterm_score: SCORE, participation_score: SCORE,
  missed_sessions_count: SESSIONS, quiz_oldest: SCORE, quiz_middle: SCORE, quiz_latest: SCORE,
};
const FACTORS = new Set([...Object.keys(MEASUREMENTS), 'quiz_trend']);
const LEVELS = new Set(['low', 'moderate', 'high']);
const actions = new Map([['POST /api/risk/evaluate', 'evaluate'], ['POST /api/risk/simulate', 'simulate']]);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const inRange = (key, value) => {
  const range = Object.hasOwn(MEASUREMENTS, key) && MEASUREMENTS[key];
  return Boolean(range) && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= range.max
    && (!range.integer || Number.isInteger(value));
};

/** Only known measurements within their ranges; identity fields cannot change. */
export function validImprovements(value) {
  const entries = isObject(value) ? Object.entries(value) : [];
  requireRule(entries.length > 0 && entries.every(([key, number]) => inRange(key, number)), 'INVALID_IMPROVEMENTS');
  return Object.fromEntries(entries);
}

// The upstream answer is re-shaped field by field, so nothing else reaches the browser.
function expect(condition) { if (!condition) throw new DomainError('AI_UNAVAILABLE'); }
const unit = value => typeof value === 'number' && value >= 0 && value <= 1;
const texts = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const localized = value => isObject(value) && typeof value.en === 'string' && typeof value.ar === 'string';
const measurements = value => isObject(value) && Object.entries(value).every(([key, number]) => inRange(key, number));

function outcome(raw) {
  expect(isObject(raw) && unit(raw.risk_probability) && typeof raw.is_at_risk === 'boolean' && LEVELS.has(raw.risk_level));
  return { probability: raw.risk_probability, atRisk: raw.is_at_risk, level: raw.risk_level };
}

function factors(list) {
  expect(Array.isArray(list)
    && list.every(f => isObject(f) && FACTORS.has(f.feature) && localized(f.label) && Number.isFinite(f.impact)));
  return list.map(f => ({ feature: f.feature, label: { en: f.label.en, ar: f.label.ar }, impact: f.impact }));
}

function evaluation(raw, studentId) {
  expect(isObject(raw) && unit(raw.risk_threshold) && localized(raw.risk_category) && isObject(raw.recommended_actions)
    && texts(raw.recommended_actions.en) && texts(raw.recommended_actions.ar) && isObject(raw.inputs)
    && measurements(raw.inputs.used) && texts(raw.inputs.not_recorded) && Number.isFinite(raw.inputs.not_recorded_impact));
  return {
    studentId, ...outcome(raw), threshold: raw.risk_threshold,
    category: { en: raw.risk_category.en, ar: raw.risk_category.ar },
    riskFactors: factors(raw.top_risk_factors), protectiveFactors: factors(raw.top_protective_factors),
    actions: { en: [...raw.recommended_actions.en], ar: [...raw.recommended_actions.ar] },
    inputs: { used: { ...raw.inputs.used }, notRecorded: [...raw.inputs.not_recorded], notRecordedImpact: raw.inputs.not_recorded_impact },
    modelVersion: typeof raw.model_version === 'string' ? raw.model_version : null,
  };
}

function simulation(raw, studentId) {
  expect(isObject(raw) && unit(raw.risk_threshold) && Number.isFinite(raw.probability_change)
    && typeof raw.rescued_from_risk === 'boolean' && measurements(raw.improvements));
  return {
    studentId, threshold: raw.risk_threshold, baseline: outcome(raw.baseline), simulated: outcome(raw.simulated),
    change: raw.probability_change, rescued: raw.rescued_from_risk, improvements: { ...raw.improvements },
    modelVersion: typeof raw.model_version === 'string' ? raw.model_version : null,
  };
}

/**
 * @param {{ callAi?: typeof defaultCallAi, env?: Record<string, string | undefined>, timeoutMs?: number }} [options]
 *   Injectable for tests. The token is read from `env` on every request.
 */
export function createRiskRoutes({ callAi = defaultCallAi, env = process.env, timeoutMs = 8_000 } = {}) {
  async function model(action, body) {
    try {
      return await callAi(`/api/v1/risk/${action}`, { token: env.EDUWISE_RISK_TOKEN, method: 'POST', body, timeoutMs });
    } catch (error) {
      // The student was found here, so an upstream 404 means an API without these routes.
      if (error instanceof DomainError && error.code === 'NOT_FOUND') throw new DomainError('AI_UNAVAILABLE');
      throw error;
    }
  }

  async function handle({ request, response, route, user, workspace, readBody, send }) {
    const action = actions.get(route);
    if (!action) return false;
    requireRule(can(user.role, 'students'), 'FORBIDDEN');
    const body = await readBody(request);
    // Only these fields are read: feature values from the browser are never used.
    const { studentId } = body;
    requireRule(typeof studentId === 'string' && studentId.length > 0 && studentId.length <= 128);
    const improvements = action === 'simulate' ? validImprovements(body.improvements) : undefined;
    // read() projects the workspace for the role, so other teachers' students are NOT_FOUND.
    const { data } = await workspace.read(user);
    const student = studentSnapshot(data, studentId);
    requireRule(Object.keys(student).some(key => Object.hasOwn(MEASUREMENTS, key)), 'INSUFFICIENT_DATA');
    if (action === 'evaluate') {
      send(response, 200, { evaluation: evaluation(await model(action, student), studentId) });
    } else {
      send(response, 200, { simulation: simulation(await model(action, { student, improvements }), studentId) });
    }
  }

  return { handle };
}

export const { handle } = createRiskRoutes();
