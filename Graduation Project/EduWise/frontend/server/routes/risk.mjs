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
// POST /api/risk/dropout  { studentId }               -> { dropout }  (src/backend/api/v1/insights_endpoints.py)
// POST /api/risk/segment  { studentId }               -> { segment }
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
const DROPOUT_LEVELS = new Set([...LEVELS, 'insufficient']); // attendance alone, below the threshold
const actions = new Map([
  ['POST /api/risk/evaluate', 'evaluate'], ['POST /api/risk/simulate', 'simulate'],
  ['POST /api/risk/dropout', 'dropout'], ['POST /api/risk/segment', 'segment'],
]);
// The insights routes live beside the risk routes and use the same token.
const UPSTREAM = { evaluate: '/api/v1/risk/evaluate', simulate: '/api/v1/risk/simulate', dropout: '/api/v1/insights/dropout', segment: '/api/v1/insights/segment' };
const DROPOUT_FACTORS = new Set([...FACTORS, 'attendance', 'fee_delayed_days', 'enrollment_months', 'days_since_last_login',
  'support_tickets_count', 'engagement_index', 'academic_mean', 'absence_ratio']);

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

function factors(list, known = FACTORS) {
  expect(Array.isArray(list)
    && list.every(f => isObject(f) && known.has(f.feature) && localized(f.label) && Number.isFinite(f.impact)));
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

const numbers = value => isObject(value) && Object.values(value).every(Number.isFinite);
const copyText = value => ({ en: value.en, ar: value.ar });

function dropout(raw, studentId) {
  expect(isObject(raw) && unit(raw.dropout_probability) && unit(raw.dropout_threshold)
    && typeof raw.likely_to_drop_out === 'boolean' && DROPOUT_LEVELS.has(raw.dropout_level) && localized(raw.dropout_category)
    && localized(raw.recommended_action) && isObject(raw.inputs) && numbers(raw.inputs.used) && texts(raw.inputs.not_recorded));
  return {
    studentId, probability: raw.dropout_probability, threshold: raw.dropout_threshold,
    likely: raw.likely_to_drop_out, level: raw.dropout_level, category: copyText(raw.dropout_category),
    riskFactors: factors(raw.top_risk_factors, DROPOUT_FACTORS), protectiveFactors: factors(raw.top_protective_factors, DROPOUT_FACTORS),
    action: copyText(raw.recommended_action),
    inputs: { used: { ...raw.inputs.used }, notRecorded: [...raw.inputs.not_recorded] },
    modelVersion: typeof raw.model_version === 'string' ? raw.model_version : null,
  };
}

function segment(raw, studentId) {
  expect(isObject(raw) && Number.isInteger(raw.segment) && localized(raw.label) && localized(raw.description)
    && unit(raw.share) && numbers(raw.profile) && isObject(raw.inputs) && numbers(raw.inputs.used));
  return {
    studentId, segment: raw.segment, label: copyText(raw.label), description: copyText(raw.description),
    share: raw.share, profile: { ...raw.profile }, inputs: { used: { ...raw.inputs.used } },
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
      return await callAi(UPSTREAM[action], { token: env.EDUWISE_RISK_TOKEN, method: 'POST', body, timeoutMs });
    } catch (error) {
      // The student was found here, so an upstream 404 means an API without these routes.
      if (error instanceof DomainError && error.code === 'NOT_FOUND') throw new DomainError('AI_UNAVAILABLE');
      throw error;
    }
  }

  async function handle({ request, response, route, user, workspace, readBody, send }) {
    const action = actions.get(route);
    if (!action) return false;
    requireRule(can(user.role, 'students', user), 'FORBIDDEN');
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
    } else if (action === 'dropout') {
      send(response, 200, { dropout: dropout(await model(action, student), studentId) });
    } else if (action === 'segment') {
      send(response, 200, { segment: segment(await model(action, student), studentId) });
    } else {
      send(response, 200, { simulation: simulation(await model(action, { student, improvements }), studentId) });
    }
  }

  return { handle };
}

export const { handle } = createRiskRoutes();
