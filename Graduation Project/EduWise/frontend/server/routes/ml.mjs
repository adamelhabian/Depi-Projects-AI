import { can, calendarDate, requireRule } from '../../src/domain/workspace.js';
import { callAi } from '../lib/aiClient.mjs';
import { studentSnapshot } from '../lib/studentSnapshot.mjs';

// Invented examples for the defense. They never enter the attendance or billing ledgers.
const examples = [
  ['ML-01', ['Salma', 'سلمى'], .98, .96, 94, 0, 96, 94, [91, 94, 97]],
  ['ML-02', ['Omar', 'عمر'], .76, .68, 71, 2],
  ['ML-03', ['Nour', 'نور'], .88, .36, 49, 1, 52, 62, [57, 49, 41]],
  ['ML-04', ['Ziad', 'زياد'], .38, .22, 35, 6, 31, 24, [45, 35, 25]],
].map(([id, name, attendance, homework, quiz, absences, midterm, participation, quizzes = []]) => ({
  name, snapshot: { student_id: id, group_id: 'G-01', attendance_rate: attendance,
    homework_completion_rate: homework, average_quiz_score: quiz, missed_sessions_count: absences,
    midterm_score: midterm, participation_score: participation, quiz_oldest: quizzes[0],
    quiz_middle: quizzes[1], quiz_latest: quizzes[2] },
}));

const exampleRevenue = [62000, 63800, 65300, 67100, 69000, 45700, 43800, 49900, 71500, 72700,
  74000, 75200, 76800, 77900, 79700, 80200, 82000, 54000, 52300, 57100, 83800, 85100, 87200, 88600]
  .map((amount, i) => ({ month: new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 10),
    revenue_egp: amount * 20, collection_rate: .9 }));

function receiptHistory(data) {
  const totals = new Map();
  const add = (entry, sign) => {
    const month = calendarDate(new Date(entry.createdAt)).slice(0, 7);
    totals.set(month, (totals.get(month) ?? 0) + sign * entry.amountMinor);
  };
  data.payments.forEach(p => add(p, 1));
  data.adjustments.forEach(a => add(a, -1));
  const today = calendarDate();
  const [year, month] = today.split('-').map(Number);
  const history = [];
  for (let offset = 1; offset <= 240; offset++) {
    const date = new Date(Date.UTC(year, month - 1 - offset, 1)).toISOString().slice(0, 10);
    const amount = totals.get(date.slice(0, 7));
    if (!(amount > 0)) break;
    history.unshift({ month: date, revenue_egp: amount / 100 });
  }
  requireRule(history.length >= 13, 'INSUFFICIENT_HISTORY');
  return history;
}

const routes = {
  'POST /api/risk/ml-cohort': 'cohort',
  'POST /api/risk/ml-student': 'student',
  'POST /api/risk/ml-revenue': 'revenue',
};

export async function handle({ request, response, route, user, workspace, readBody, send }) {
  const action = routes[route];
  if (!action) return false;
  requireRule(can(user.role, 'analytics', user), 'FORBIDDEN');
  if (action === 'revenue') requireRule(can(user.role, 'payments', user), 'FORBIDDEN');
  const input = await readBody(request);
  requireRule(['examples', 'workspace'].includes(input.source));
  const data = input.source === 'workspace' ? (await workspace.read(user)).data : null;
  const post = (path, token, body) => callAi('/api/v1/' + path, { method: 'POST', token, body });
  const { EDUWISE_RISK_TOKEN: risk, EDUWISE_DROPOUT_TOKEN: dropout,
    EDUWISE_SEGMENTATION_TOKEN: segmentation, EDUWISE_REVENUE_TOKEN: revenue } = process.env;
  if (action === 'revenue') {
    requireRule([1, 3, 6, 12].includes(input.months) && [-10, 0, 10, 20].includes(input.growth));
    requireRule(input.collection == null || (!data && [80, 90, 95, 100].includes(input.collection)));
    const result = await post('revenue/forecast', revenue, {
      horizon_months: input.months, active_students_change_pct: input.growth,
      ...(input.collection != null && { collection_rate: input.collection / 100 }),
      history: data ? receiptHistory(data) : exampleRevenue,
    });
    send(response, 200, result);
    return true;
  }
  const entries = data ? data.students.filter(s => s.status === 'active').map(s => ({
    name: s.name, snapshot: studentSnapshot(data, s.id),
  })).filter(e => e.snapshot.attendance_rate != null) : examples;
  if (action === 'cohort') {
    if (!entries.length) { send(response, 200, { rows: [] }); return true; }
    // Each FastAPI batch accepts at most 5000 students.
    const rows = [];
    for (let start = 0; start < entries.length; start += 5000) {
      const batch = entries.slice(start, start + 5000);
      const body = { students: batch.map(e => e.snapshot) };
      const [scores, groups] = await Promise.all([
        post('dropout/evaluate-batch', dropout, body), post('segmentation/predict-batch', segmentation, body),
      ]);
      const scoresById = new Map(scores.results.map(r => [r.student_id, r]));
      const groupsById = new Map(groups.results.map(r => [r.student_id, r.segment]));
      for (const { name, snapshot } of batch) {
        const id = snapshot.student_id;
        const score = scoresById.get(id), group = groupsById.get(id);
        requireRule(score && group, 'AI_UNAVAILABLE');
        rows.push({ id, name, attendance: snapshot.attendance_rate, homework: snapshot.homework_completion_rate,
          quiz: snapshot.average_quiz_score, score: score.risk_score, level: score.risk_level, segment: group.label });
      }
    }
    send(response, 200, { rows });
  } else {
    const student = entries.find(e => e.snapshot.student_id === input.studentId)?.snapshot;
    requireRule(student, 'NOT_FOUND');
    requireRule(Number.isInteger(input.attendance) && input.attendance >= 0 && input.attendance <= 100);
    const improvements = { attendance_rate: input.attendance / 100 };
    const [academic, retention, evaluation] = await Promise.all([
      post('risk/simulate', risk, { student, improvements }), post('dropout/simulate', dropout, { student, improvements }),
      post('dropout/evaluate', dropout, student),
    ]);
    send(response, 200, { academic: [academic.baseline.risk_probability, academic.simulated.risk_probability],
      dropout: [retention.baseline.risk_score, retention.simulated.risk_score],
      factors: evaluation.top_risk_factors.map(f => f.label), actions: evaluation.recommended_actions });
  }
  return true;
}
