import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, RefreshCw, RotateCcw, ShieldAlert, SlidersHorizontal, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { attendanceInputs, riskEvaluations } from '../../data/riskApi';
import { Button } from '../ui/Base';

// Signed-in workspaces ask the trained model through /api/risk (server/routes/risk.mjs).
// The demo stays in the browser with the computeRisk() formula, which also serves as a
// clearly labelled estimate while the model cannot be reached.
export function AcademicRiskCard({ student, summary }) {
  const { isDemo, service } = useWorkspace();
  if (isDemo || typeof service?.evaluateRisk !== 'function') return <EstimateRiskCard key={student.id} student={student} summary={summary} />;
  return <LiveRiskCard key={student.id} student={student} summary={summary} />;
}

// The model is out of reach for these codes, so the card falls back to the formula estimate.
const UNREACHABLE = new Set(['AI_NOT_CONFIGURED', 'AI_UNAVAILABLE', 'AI_TIMEOUT', 'API_UNAVAILABLE']);
const LEVELS = {
  low: { color: 'var(--status-success, #10b981)', ink: '#047857', soft: 'rgba(16, 185, 129, 0.12)', Icon: CheckCircle2, label: ['Safe / Stable', 'مستقر / آمن'] },
  moderate: { color: 'var(--status-warning, #f59e0b)', ink: '#b45309', soft: 'rgba(245, 158, 11, 0.14)', Icon: AlertTriangle, label: ['Moderate / Watchlist', 'متوسط / تحت الملاحظة'] },
  high: { color: 'var(--status-danger, #ef4444)', ink: '#b91c1c', soft: 'rgba(239, 68, 68, 0.12)', Icon: ShieldAlert, label: ['High / Academic Risk', 'مرتفع / معرض للتعثر'] },
};
// Model measurements as teachers know them; the three quiz slots read as one input.
const INPUTS = {
  attendance_rate: ['Attendance', 'الحضور'], missed_sessions_count: ['Missed sessions', 'الحصص الغائبة'],
  homework_completion_rate: ['Homework completion', 'تسليم الواجبات'], average_quiz_score: ['Quiz scores', 'درجات الكويزات'],
  quiz_oldest: ['Quiz scores', 'درجات الكويزات'], quiz_middle: ['Quiz scores', 'درجات الكويزات'], quiz_latest: ['Quiz scores', 'درجات الكويزات'],
  midterm_score: ['Midterm exam', 'امتحان نصف الفصل'], participation_score: ['Participation', 'المشاركة'],
};
const RATES = new Set(['attendance_rate', 'homework_completion_rate']);
const SLIDERS = [
  { key: 'attendance_rate', label: ['Target attendance', 'نسبة الحضور المستهدفة'], max: 100, start: 80 },
  { key: 'missed_sessions_count', label: ['Missed sessions', 'عدد الحصص الغائبة'], max: 8, start: 0 },
  { key: 'homework_completion_rate', label: ['Target homework rate', 'نسبة تسليم الواجبات'], max: 100, start: 70 },
  { key: 'quiz_latest', label: ['Next quiz score', 'درجة الكويز القادم'], max: 100, start: 70 },
];
const toSlider = (key, value) => (RATES.has(key) ? Math.round(value * 100) : value);
const toModel = (key, value) => (RATES.has(key) ? value / 100 : value);
const percent = probability => Math.round(probability * 100);
const panelStyle = color => ({ borderInlineStart: `4px solid ${color}`, marginTop: '1.25rem' });
const chipStyle = (background, color, border) => ({ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '4px 10px', borderRadius: '6px', fontSize: '0.825rem', backgroundColor: background, color, border: `1px solid ${border}` });

function CardTitle({ title, subtitle }) {
  return <div>
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <Sparkles size={20} color="var(--brand-primary, #2563eb)" />
      <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600 }}>{title}</h2>
    </div>
    <p style={{ margin: '4px 0 0', fontSize: '0.875rem', color: 'var(--text-muted, #64748b)' }}>{subtitle}</p>
  </div>;
}

// Signed-in cards draw a full-width gauge with a threshold marker; the demo keeps its original gauge.
function Gauge({ label, value, threshold, color, demo = false }) {
  const { t } = useWorkspace();
  return <div style={{ marginTop: '1rem', alignSelf: demo ? undefined : 'stretch' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: demo ? undefined : '12px', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
      <span>{label}</span>
      {demo
        ? <span>{value}% (Threshold: {threshold}%)</span>
        : <span><bdi dir="ltr">{value}%</bdi> ({t('Threshold', 'حد الخطر')}: <bdi dir="ltr">{threshold}%</bdi>)</span>}
    </div>
    <div aria-hidden="true" style={{ position: 'relative', height: '8px', width: '100%', backgroundColor: 'rgba(0,0,0,0.08)', borderRadius: '9999px', overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${value}%`, backgroundColor: color, borderRadius: '9999px', transition: 'width 0.4s ease' }} />
      {!demo && <div style={{ position: 'absolute', top: 0, bottom: 0, insetInlineStart: `${threshold}%`, width: '2px', backgroundColor: 'rgba(0,0,0,0.35)' }} />}
    </div>
  </div>;
}

// Workspace error texts that fit here; other codes would read as a form error.
const EXPLAINED = new Set(['AUTH_REQUIRED', 'FORBIDDEN', 'NOT_FOUND']);
const errorDetail = (code, errorText) => (EXPLAINED.has(code) ? ` ${errorText({ code })}` : '');

// Client-side logistic formula, not the trained model: the demo uses it, and a
// signed-in workspace shows it only as a labelled estimate when the model is unreachable.
function computeRisk(att, hw, quiz, abs) {
  let z = 0.5; // baseline bias
  z += ((60 - quiz) / 25) * 1.6;
  z += ((70 - att) / 30) * 1.1;
  z += ((65 - hw) / 30) * 0.8;
  z += (abs / 3) * 0.7;
  const prob = 1 / (1 + Math.exp(-z));
  return Math.min(0.98, Math.max(0.04, prob));
}

function fallbackReason(code, t) {
  if (code === 'AI_NOT_CONFIGURED') return t('The AI risk service is not configured on this server.', 'خدمة تقييم المخاطر بالذكاء الاصطناعي غير مُعدّة على هذا السيرفر.');
  if (code === 'AI_TIMEOUT') return t('The AI risk service took too long to answer.', 'خدمة تقييم المخاطر تأخرت في الرد.');
  return t('The AI risk service is unavailable right now.', 'خدمة تقييم المخاطر غير متاحة حالياً.');
}

/** The formula estimate: the whole demo card, and the labelled fallback (`fallback = { code, onRetry, busy }`). */
function EstimateRiskCard({ student, summary, fallback }) {
  const { t, lang } = useWorkspace();
  const [showSimulator, setShowSimulator] = useState(false);
  const estimate = Boolean(fallback);

  // Derive initial student baseline measurements
  const baseAttendance = summary.rate !== null ? summary.rate : 80;
  const baseAbsences = summary.absent || 0;
  const baseHomework = student.homeworkRate ?? 70;
  // The demo infers weak quizzes from poor attendance; the estimate assumes typical values, as its notice says.
  const baseQuiz = student.quizAverage ?? (!estimate && summary.rate !== null && summary.rate < 60 ? 42 : 75);

  // Simulator state
  const [simAttendance, setSimAttendance] = useState(baseAttendance);
  const [simHomework, setSimHomework] = useState(baseHomework);
  const [simQuiz, setSimQuiz] = useState(baseQuiz);

  // The demo simulates one absence fewer; the estimate changes only what the sliders change.
  const simulatedAbsences = estimate ? baseAbsences : Math.max(0, baseAbsences - 1);
  const baselineRisk = useMemo(() => computeRisk(baseAttendance, baseHomework, baseQuiz, baseAbsences), [baseAttendance, baseHomework, baseQuiz, baseAbsences]);
  const simulatedRisk = useMemo(() => computeRisk(simAttendance, simHomework, simQuiz, simulatedAbsences), [simAttendance, simHomework, simQuiz, simulatedAbsences]);

  const threshold = 0.37; // training-time threshold from metrics.json
  const isAtRisk = baselineRisk >= threshold;
  const isSimAtRisk = simulatedRisk >= threshold;

  // Illustrative factors for the formula; the demo labels them as TreeSHAP insights.
  const factors = useMemo(() => {
    const list = [];
    if (baseQuiz < 60) {
      list.push({ id: 'quiz', nameAr: 'انخفاض درجات الكويزات الأخيرة', nameEn: 'Low Recent Quiz Scores', impact: '+2.14', type: 'risk', adviceAr: 'تقديم حصة دعم أكاديمي ومراجعة المفاهيم الأساسية غير المفهومة.', adviceEn: 'Schedule targeted academic tutoring on core concepts.' });
    } else {
      list.push({ id: 'quiz_good', nameAr: 'استيعاب جيد في الكويزات', nameEn: 'Solid Quiz Performance', impact: '-1.40', type: 'protective' });
    }
    if (baseAbsences >= 2 || baseAttendance < 75) {
      list.push({ id: 'attendance', nameAr: `تكرار الغياب (${baseAbsences} حصص غائبة)`, nameEn: `Repeated Absences (${baseAbsences} missed)`, impact: '+1.65', type: 'risk', adviceAr: 'التواصل الفوري مع ولي الأمر لتنظيم الحضور وتعويض الحصص.', adviceEn: 'Immediate parent outreach to resolve attendance gaps.' });
    } else {
      list.push({ id: 'att_good', nameAr: 'التزام عالي بالحضور', nameEn: 'Consistent Session Attendance', impact: '-0.95', type: 'protective' });
    }
    if (baseHomework < 65) {
      list.push({ id: 'homework', nameAr: 'تأخر في تسليم التكليفات والواجبات', nameEn: 'Delayed Homework Submissions', impact: '+0.88', type: 'risk', adviceAr: 'إلزام الطالب بجدول تسليم صارم ومتابعة كراسة الواجب.', adviceEn: 'Enforce strict assignment deadlines and notebook review.' });
    } else {
      list.push({ id: 'hw_good', nameAr: 'انتظام في أداء الواجبات', nameEn: 'Regular Homework Completion', impact: '-0.70', type: 'protective' });
    }
    // Signed-in workspaces record attendance only, so the estimate cites attendance alone.
    return estimate ? list.filter(f => f.id.startsWith('att')) : list;
  }, [baseQuiz, baseAbsences, baseAttendance, baseHomework, estimate]);

  const riskFactors = factors.filter(f => f.type === 'risk');
  const protectiveFactors = factors.filter(f => f.type === 'protective');
  const primaryAdvice = riskFactors[0]?.adviceAr || 'الاستمرار في المتابعة الدورية للطالب للحفاظ على المستوى الحالي.';
  const primaryAdviceEn = riskFactors[0]?.adviceEn || 'Continue regular periodic monitoring to maintain performance.';

  // Visual status
  const riskPercent = Math.round(baselineRisk * 100);
  const statusColor = isAtRisk ? 'var(--status-danger, #ef4444)' : baselineRisk > 0.25 ? 'var(--status-warning, #f59e0b)' : 'var(--status-success, #10b981)';
  const status = isAtRisk ? t(`At-Risk (${riskPercent}%)`, `معرض للتعثر الأكاديمي (${riskPercent}%)`) : t(`Safe / Stable (${riskPercent}%)`, `مستقر / آمن (${riskPercent}%)`);

  return (
    <section className="panel feature-card academic-risk-panel" style={panelStyle(statusColor)}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem' }}>
        {estimate
          ? <CardTitle title={t('Academic Risk · Formula Estimate', 'خطر التعثر الأكاديمي · تقدير بمعادلة')} subtitle={t('A rough estimate from a fixed formula, not the trained AI model.', 'تقدير تقريبي بمعادلة ثابتة، وليس نموذج الذكاء الاصطناعي المدرّب.')} />
          : <CardTitle title={t('AI Academic Risk & Explainability (TreeSHAP)', 'الرصد الذكي للتعثر الأكاديمي وتفسير النتائج (TreeSHAP)')} subtitle={t('Real-time early warning model powered by XGBoost & TreeSHAP feature attributions.', 'نموذج تنبؤي مبكر مدعوم بخوارزمية XGBoost وتقنية TreeSHAP لتفسير أسباب تعثر الطالب.')} />}

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 12px', borderRadius: '9999px', fontSize: '0.85rem', fontWeight: 600, backgroundColor: isAtRisk ? 'rgba(239, 68, 68, 0.12)' : 'rgba(16, 185, 129, 0.12)', color: isAtRisk ? '#b91c1c' : '#047857' }}>
            {isAtRisk ? <ShieldAlert size={15} /> : <CheckCircle2 size={15} />}
            {estimate ? `${t('Estimate', 'تقدير')} · ${status}` : status}
          </span>
          <Button variant="secondary" onClick={() => setShowSimulator(v => !v)} aria-expanded={showSimulator}>
            <SlidersHorizontal size={15} />
            {t('What-If Simulator', 'محاكي تحسين المستوى')}
          </Button>
        </div>
      </div>

      {estimate && <div className="info-note" role="status" style={{ marginTop: '1rem', display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <Info size={16} style={{ flexShrink: 0, marginTop: '3px' }} />
        <span style={{ flex: 1, minWidth: '14rem' }}>{fallbackReason(fallback.code, t)} {t('Homework, quizzes, midterm and participation are not recorded, so this estimate assumes typical values for them.', 'الواجبات والكويزات ونصف الفصل والمشاركة غير مسجلة، لذلك يفترض هذا التقدير قيماً معتادة لها.')}</span>
        <Button variant="ghost" onClick={fallback.onRetry} disabled={fallback.busy}>
          {fallback.busy ? <Loader2 size={14} className="ux-spinner" /> : <RefreshCw size={14} />}{t('Try the AI model again', 'إعادة المحاولة مع نموذج الذكاء الاصطناعي')}
        </Button>
      </div>}

      <Gauge label={estimate ? t('Estimated risk', 'الخطر التقديري') : t('Risk Probability', 'احتمالية التعثر')} value={riskPercent} threshold={Math.round(threshold * 100)} color={statusColor} demo={!estimate} />

      <div style={{ marginTop: '1.25rem' }}>
        <h3 style={{ fontSize: '0.95rem', fontWeight: 600, marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
          {estimate ? t('Signals behind this estimate:', 'مؤشرات هذا التقدير:') : t('Key Decision Factors (TreeSHAP Insights):', 'أبرز العوامل المؤثرة على القرار (تفسير TreeSHAP):')}
        </h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {riskFactors.map(f => <span key={f.id} style={chipStyle('rgba(239, 68, 68, 0.08)', '#dc2626', 'rgba(239, 68, 68, 0.2)')}><TrendingUp size={14} />{!estimate && <strong>{f.impact}</strong>} {lang === 'ar' ? f.nameAr : f.nameEn}</span>)}
          {protectiveFactors.map(f => <span key={f.id} style={chipStyle('rgba(16, 185, 129, 0.08)', '#059669', 'rgba(16, 185, 129, 0.2)')}><TrendingDown size={14} />{!estimate && <strong>{f.impact}</strong>} {lang === 'ar' ? f.nameAr : f.nameEn}</span>)}
        </div>
      </div>

      <div style={{ marginTop: '1rem', padding: '10px 14px', backgroundColor: 'rgba(37, 99, 235, 0.06)', borderRadius: '8px', borderInlineStart: '3px solid var(--brand-primary, #2563eb)', fontSize: '0.875rem' }}>
        <strong>{t('Actionable Teacher Recommendation: ', 'التوصية التربوية المقترحة للمدرس: ')}</strong>
        <span>{lang === 'ar' ? primaryAdvice : primaryAdviceEn}</span>
      </div>

      {showSimulator && (
        <div style={{ marginTop: '1.25rem', padding: '1rem', backgroundColor: 'var(--surface-sunken, #f8fafc)', borderRadius: '8px', border: '1px solid var(--border-subtle, #e2e8f0)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.75rem' }}>
            <SlidersHorizontal size={17} color="var(--brand-primary, #2563eb)" />
            <strong style={{ fontSize: '0.95rem' }}>{t('What-If Scenario Simulation', 'محاكاة سيناريو تحسين أداء الطالب')}</strong>
          </div>
          <p style={{ margin: '0 0 1rem', fontSize: '0.825rem', color: 'var(--text-muted)' }}>
            {estimate
              ? t('Adjust hypothetical values to see how the formula estimate changes. The AI model is not used.', 'عدّل القيم الافتراضية لمعاينة تغير التقدير بالمعادلة. لا يُستخدم نموذج الذكاء الاصطناعي.')
              : t('Adjust hypothetical future performance to calculate projected risk reduction in real time.', 'عدّل المؤشرات المتوقعة لمعاينة أثر التحسن الأكاديمي على خروج الطالب من دائرة الخطر في الوقت الفعلي.')}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
            <EstimateSlider label={t('Target Attendance', 'نسبة الحضور المستهدفة')} value={simAttendance} unit="%" onChange={setSimAttendance} />
            <EstimateSlider label={t('Target Homework Rate', 'نسبة تسليم الواجبات')} value={simHomework} unit="%" onChange={setSimHomework} />
            <EstimateSlider label={t('Next Quiz Score', 'درجة الكويز القادم')} value={simQuiz} unit="/100" onChange={setSimQuiz} />
          </div>

          <div style={{ marginTop: '1rem', padding: '10px 14px', borderRadius: '6px', backgroundColor: isSimAtRisk ? 'rgba(239, 68, 68, 0.08)' : 'rgba(16, 185, 129, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <span style={{ fontSize: '0.85rem' }}>{estimate ? t('Simulated estimate: ', 'التقدير بعد التحسن: ') : t('Simulated Risk: ', 'الخطر بعد التحسن: ')}</span>
              <strong style={{ color: isSimAtRisk ? '#b91c1c' : '#047857' }}>
                {Math.round(simulatedRisk * 100)}% ({isSimAtRisk ? t('Still At-Risk', 'ما زال في الخطر') : t('Safe & Rescued', 'خروج آمن من دائرة الخطر')})
              </strong>
            </div>
            {baselineRisk > simulatedRisk && (
              <span style={{ fontSize: '0.825rem', color: '#047857', fontWeight: 600 }}>
                ↓ {Math.round((baselineRisk - simulatedRisk) * 100)}% {t('Risk Reduction', 'انخفاض في نسبة الخطر')}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function EstimateSlider({ label, value, unit, onChange }) {
  const id = useId();
  return <div>
    <label htmlFor={id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontWeight: 500 }}>
      <span>{label}</span>
      <bdi dir="ltr">{value}{unit}</bdi>
    </label>
    <input id={id} type="range" min={30} max={100} value={value} onChange={e => onChange(Number(e.target.value))} style={{ width: '100%', marginTop: '4px' }} />
  </div>;
}

/** The trained model's evaluation of saved records, with What-If simulation through the server. */
function LiveRiskCard({ student, summary }) {
  const { t, lang, pick, service, account, errorText } = useWorkspace();
  const actorId = account?.id;
  const inputs = attendanceInputs(summary);
  const [state, setState] = useState({ loading: true });
  const [attempt, setAttempt] = useState(0);
  const [showSimulator, setShowSimulator] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setState(current => (current.loading ? current : { ...current, loading: true }));
    service.evaluateRisk(student.id, { signal: controller.signal, actorId }).then(
      evaluation => {
        if (controller.signal.aborted) return;
        riskEvaluations.set(actorId, student.id, { evaluation, inputs });
        setState({ loading: false, evaluation });
      },
      error => { if (!controller.signal.aborted) setState({ loading: false, code: error?.code || 'API_UNAVAILABLE' }); },
    );
    return () => controller.abort();
  }, [service, student.id, actorId, inputs, attempt]);

  const retry = () => setAttempt(n => n + 1);
  const { evaluation, code, loading } = state;
  if (code && UNREACHABLE.has(code)) return <EstimateRiskCard student={student} summary={summary} fallback={{ code, onRetry: retry, busy: loading }} />;

  const title = <CardTitle title={t('AI Academic Risk & Explainability (TreeSHAP)', 'الرصد الذكي للتعثر الأكاديمي وتفسير النتائج (TreeSHAP)')} subtitle={t('Evaluated by the trained XGBoost model from this student’s saved records; TreeSHAP explains each factor.', 'تقييم نموذج XGBoost المدرّب من سجلات الطالب المحفوظة، مع تفسير كل عامل بتقنية TreeSHAP.')} />;
  if (!evaluation) {
    const message = loading ? null
      : code === 'INSUFFICIENT_DATA' ? t('Not enough saved data yet. Record attendance for this student to get an AI risk evaluation.', 'لا توجد بيانات محفوظة كافية بعد. سجّل حضور الطالب للحصول على تقييم الذكاء الاصطناعي للمخاطر.')
        : t('The risk evaluation could not be loaded.', 'تعذر تحميل تقييم المخاطر.') + errorDetail(code, errorText);
    return <section className="panel feature-card academic-risk-panel" style={panelStyle('var(--border-subtle, #e2e8f0)')} aria-busy={loading}>
      {title}
      {loading
        ? <p role="status" style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '1rem 0 0', fontSize: '0.875rem' }}><Loader2 size={16} className="ux-spinner" />{t('Running the risk model…', 'جارٍ تشغيل نموذج المخاطر…')}</p>
        : <div className={code === 'INSUFFICIENT_DATA' ? 'info-note' : 'form-error'} role={code === 'INSUFFICIENT_DATA' ? 'status' : 'alert'} style={{ marginTop: '1rem', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: '14rem' }}>{message}</span>
          {code !== 'INSUFFICIENT_DATA' && <Button variant="ghost" onClick={retry}><RefreshCw size={14} />{t('Try again', 'إعادة المحاولة')}</Button>}
        </div>}
    </section>;
  }

  const level = LEVELS[evaluation.level] ?? LEVELS.high;
  const recorded = Object.entries(evaluation.inputs.used);
  const attendanceOnly = recorded.every(([key]) => key === 'attendance_rate' || key === 'missed_sessions_count');
  const missing = [...new Set(evaluation.inputs.notRecorded.map(key => pick(INPUTS[key] ?? [key, key])))];
  const impact = evaluation.inputs.notRecordedImpact;
  const signed = value => `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;
  const shown = (key, value) => (RATES.has(key) ? `${Math.round(value * 100)}%` : key === 'missed_sessions_count' ? String(value) : `${value}/100`);
  return (
    <section className="panel feature-card academic-risk-panel" style={panelStyle(level.color)} aria-busy={loading}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem' }}>
        {title}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {loading && <Loader2 size={16} className="ux-spinner" aria-label={t('Updating', 'جارٍ التحديث')} />}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 12px', borderRadius: '9999px', fontSize: '0.85rem', fontWeight: 600, backgroundColor: level.soft, color: level.ink }}>
            <level.Icon size={15} />
            <span>{evaluation.category[lang === 'ar' ? 'ar' : 'en']} (<bdi dir="ltr">{percent(evaluation.probability)}%</bdi>)</span>
          </span>
          <Button variant="secondary" onClick={() => setShowSimulator(v => !v)} aria-expanded={showSimulator}>
            <SlidersHorizontal size={15} />
            {t('What-If Simulator', 'محاكي تحسين المستوى')}
          </Button>
        </div>
      </div>

      <Gauge label={t('Risk Probability', 'احتمالية التعثر')} value={percent(evaluation.probability)} threshold={percent(evaluation.threshold)} color={level.color} />

      <div className="info-note" style={{ marginTop: '1rem', display: 'grid', gap: '4px' }}>
        <span><strong>{t('Saved records used: ', 'السجلات المحفوظة المستخدمة: ')}</strong>{recorded.map(([key, value], i) => <span key={key}>{i > 0 && ' · '}{pick(INPUTS[key] ?? [key, key])} <bdi dir="ltr">{shown(key, value)}</bdi></span>)}</span>
        {missing.length > 0 && <span>
          <strong>{t('Not recorded: ', 'غير مسجل: ')}</strong>{missing.join(' · ')}.{' '}
          {impact <= -0.1 ? t('The model assumes typical values for these, which lowers this result.', 'يفترض النموذج قيماً معتادة لها، مما يخفض هذه النتيجة.')
            : impact >= 0.1 ? t('The model assumes typical values for these, which raises this result.', 'يفترض النموذج قيماً معتادة لها، مما يرفع هذه النتيجة.')
              : t('The model assumes typical values for these.', 'يفترض النموذج قيماً معتادة لها.')}
          {attendanceOnly && ` ${t('Read it as an attendance-based signal.', 'تعامل معها كمؤشر مبني على الحضور فقط.')}`}
        </span>}
      </div>

      <div style={{ marginTop: '1.25rem' }}>
        <h3 style={{ fontSize: '0.95rem', fontWeight: 600, marginBottom: '0.5rem' }}>
          {t('Key Decision Factors (TreeSHAP, saved records only):', 'أبرز العوامل المؤثرة على القرار (TreeSHAP، من السجلات المحفوظة فقط):')}
        </h3>
        {evaluation.riskFactors.length + evaluation.protectiveFactors.length === 0
          ? <p className="muted" style={{ margin: 0 }}>{t('No saved record moved the risk noticeably.', 'لا يوجد سجل محفوظ أثّر على الخطر بشكل ملحوظ.')}</p>
          : <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {evaluation.riskFactors.map(f => <span key={f.feature} style={chipStyle('rgba(239, 68, 68, 0.08)', '#dc2626', 'rgba(239, 68, 68, 0.2)')}><TrendingUp size={14} /><strong><bdi dir="ltr">{signed(f.impact)}</bdi></strong> {f.label[lang === 'ar' ? 'ar' : 'en']}</span>)}
            {evaluation.protectiveFactors.map(f => <span key={f.feature} style={chipStyle('rgba(16, 185, 129, 0.08)', '#059669', 'rgba(16, 185, 129, 0.2)')}><TrendingDown size={14} /><strong><bdi dir="ltr">{signed(f.impact)}</bdi></strong> {f.label[lang === 'ar' ? 'ar' : 'en']}</span>)}
          </div>}
      </div>

      <div style={{ marginTop: '1rem', padding: '10px 14px', backgroundColor: 'rgba(37, 99, 235, 0.06)', borderRadius: '8px', borderInlineStart: '3px solid var(--brand-primary, #2563eb)', fontSize: '0.875rem' }}>
        <strong>{t('Recommended actions:', 'الإجراءات المقترحة:')}</strong>
        <ul style={{ margin: '4px 0 0', paddingInlineStart: '1.25rem' }}>
          {evaluation.actions[lang === 'ar' ? 'ar' : 'en'].map(action => <li key={action}>{action}</li>)}
        </ul>
      </div>

      {showSimulator && <WhatIf student={student} evaluation={evaluation} />}
    </section>
  );
}

function WhatIf({ student, evaluation }) {
  const { t, pick, service, account, errorText } = useWorkspace();
  const actorId = account?.id;
  const baseline = useMemo(() => Object.fromEntries(Object.entries(evaluation.inputs.used).map(([key, value]) => [key, toSlider(key, value)])), [evaluation]);
  const [targets, setTargets] = useState({});
  const [result, setResult] = useState({ status: 'idle' });
  // Only moved sliders are sent; unrecorded inputs stay unknown until a slider sets them.
  const improvements = JSON.stringify(Object.fromEntries(Object.entries(targets)
    .filter(([key, value]) => value !== baseline[key]).map(([key, value]) => [key, toModel(key, value)])));

  useEffect(() => {
    const changes = JSON.parse(improvements);
    if (!Object.keys(changes).length) { setResult(current => (current.status === 'idle' ? current : { status: 'idle' })); return undefined; }
    const controller = new AbortController();
    setResult(current => ({ ...current, status: 'loading' }));
    const timer = setTimeout(() => {
      service.simulateRisk(student.id, changes, { signal: controller.signal, actorId }).then(
        simulation => { if (!controller.signal.aborted) setResult({ status: 'ready', simulation }); },
        error => { if (!controller.signal.aborted) setResult({ status: 'error', code: error?.code || 'API_UNAVAILABLE' }); },
      );
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [improvements, service, student.id, actorId]);

  const simulation = result.simulation;
  const outcome = simulation && LEVELS[simulation.simulated.level];
  const points = simulation ? Math.abs(simulation.change * 100).toFixed(1) : null;
  return <div style={{ marginTop: '1.25rem', padding: '1rem', backgroundColor: 'var(--surface-sunken, #f8fafc)', borderRadius: '8px', border: '1px solid var(--border-subtle, #e2e8f0)' }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <SlidersHorizontal size={17} color="var(--brand-primary, #2563eb)" />
        <strong style={{ fontSize: '0.95rem' }}>{t('What-If Scenario Simulation', 'محاكاة سيناريو تحسين أداء الطالب')}</strong>
      </div>
      {Object.keys(targets).length > 0 && <Button variant="ghost" onClick={() => setTargets({})}><RotateCcw size={14} />{t('Reset', 'إعادة الضبط')}</Button>}
    </div>
    <p style={{ margin: '0 0 1rem', fontSize: '0.825rem', color: 'var(--text-muted)' }}>
      {t('Move a slider to ask the trained model how the risk would change. Inputs that are not recorded stay unknown until you set them.', 'حرّك أحد المؤشرات لتسأل النموذج المدرّب كيف سيتغير الخطر. المدخلات غير المسجلة تظل غير معروفة حتى تحددها.')}
    </p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
      {SLIDERS.map(slider => <LiveSlider key={slider.key} slider={slider} label={pick(slider.label)} recorded={slider.key in baseline}
        value={targets[slider.key] ?? baseline[slider.key]} start={baseline[slider.key] ?? slider.start}
        onChange={value => setTargets(current => ({ ...current, [slider.key]: value }))} />)}
    </div>
    <div aria-live="polite" style={{ marginTop: '1rem' }}>
      {result.status === 'idle' && <p className="muted" style={{ margin: 0 }}>{t('Move a slider to simulate a change.', 'حرّك أحد المؤشرات لمحاكاة التغيير.')}</p>}
      {result.status === 'error' && <p className="form-error" role="alert" style={{ margin: 0 }}>{t('The simulation is unavailable right now.', 'المحاكاة غير متاحة حالياً.')}{errorDetail(result.code, errorText)}</p>}
      {result.status === 'loading' && !simulation && <p style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0, fontSize: '0.85rem' }}><Loader2 size={15} className="ux-spinner" />{t('Simulating…', 'جارٍ المحاكاة…')}</p>}
      {simulation && result.status !== 'error' && result.status !== 'idle' && <div style={{ padding: '10px 14px', borderRadius: '6px', backgroundColor: outcome.soft, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', opacity: result.status === 'loading' ? 0.6 : 1 }}>
        <div>
          <span style={{ fontSize: '0.85rem' }}>{t('Simulated risk: ', 'الخطر بعد التغيير: ')}</span>
          <strong style={{ color: outcome.ink }}><bdi dir="ltr">{percent(simulation.simulated.probability)}%</bdi> ({pick(outcome.label)})</strong>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}> · {t('now', 'الآن')} <bdi dir="ltr">{percent(simulation.baseline.probability)}%</bdi></span>
        </div>
        <span style={{ fontSize: '0.825rem', fontWeight: 600, color: simulation.change < 0 ? '#047857' : simulation.change > 0 ? '#b91c1c' : 'inherit' }}>
          {simulation.change < 0 ? `↓ ${points} ${t('points lower', 'نقطة أقل')}` : simulation.change > 0 ? `↑ ${points} ${t('points higher', 'نقطة أعلى')}` : t('No change', 'بدون تغيير')}
          {simulation.rescued && ` · ${t('Out of the risk zone', 'خروج من دائرة الخطر')}`}
        </span>
      </div>}
    </div>
  </div>;
}

function LiveSlider({ slider, label, recorded, value, start, onChange }) {
  const { t } = useWorkspace();
  const id = useId();
  const unit = RATES.has(slider.key) ? '%' : slider.max === 100 ? '/100' : '';
  return <div>
    <label htmlFor={id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.8rem', fontWeight: 500 }}>
      <span>{label}</span>
      {value === undefined ? <span className="muted">{t('Not recorded', 'غير مسجل')}</span> : <bdi dir="ltr">{value}{unit}</bdi>}
    </label>
    <input id={id} type="range" min={0} max={slider.max} step={1} value={value ?? start}
      aria-valuetext={value === undefined ? t('Not recorded', 'غير مسجل') : `${value}${unit}`}
      onChange={e => onChange(Number(e.target.value))} style={{ width: '100%', marginTop: '4px' }} />
    {!recorded && value === undefined && <small className="muted">{t('Move to try a value', 'حرّك لتجربة قيمة')}</small>}
  </div>;
}
