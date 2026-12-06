import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, Loader2, RefreshCw, ShieldAlert, TrendingDown, TrendingUp, Users } from 'lucide-react';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { Button } from '../ui/Base';

// Dropout risk (logistic regression) and learner segment (k-means), from the team's trained
// models through /api/risk/dropout and /api/risk/segment (server/routes/risk.mjs). Signed-in
// workspaces only; the demo has no model to call, so the card is hidden there.
export function StudentInsightsCard({ student, summary }) {
  const { isDemo, service } = useWorkspace();
  if (isDemo || typeof service?.predictDropout !== 'function') return null;
  return <LiveInsights key={student.id} student={student} summary={summary} />;
}

const LEVELS = {
  insufficient: { color: 'var(--text-muted, #64748b)', ink: '#475569', soft: 'rgba(100, 116, 139, 0.12)', Icon: HelpCircle },
  low: { color: 'var(--status-success, #10b981)', ink: '#047857', soft: 'rgba(16, 185, 129, 0.12)', Icon: CheckCircle2 },
  moderate: { color: 'var(--status-warning, #f59e0b)', ink: '#b45309', soft: 'rgba(245, 158, 11, 0.14)', Icon: AlertTriangle },
  high: { color: 'var(--status-danger, #ef4444)', ink: '#b91c1c', soft: 'rgba(239, 68, 68, 0.12)', Icon: ShieldAlert },
};
const SEGMENT_TONES = {
  'Engaged achievers': { ink: '#047857', soft: 'rgba(16, 185, 129, 0.12)' },
  'Steady middle': { ink: '#1d4ed8', soft: 'rgba(37, 99, 235, 0.10)' },
  'Needs support': { ink: '#b45309', soft: 'rgba(245, 158, 11, 0.14)' },
};
const chip = (background, color, border) => ({ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '4px 10px', borderRadius: '6px', fontSize: '0.825rem', backgroundColor: background, color, border: `1px solid ${border}` });
const percent = value => Math.round(value * 100);
const muted = { margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--text-muted, #64748b)' };
const column = { flex: '1 1 18rem', minWidth: 0 };

function useModel(call, studentId, actorId, inputs, attempt) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState(current => (current.loading ? current : { ...current, loading: true }));
    call(studentId, { signal: controller.signal, actorId }).then(
      result => { if (!controller.signal.aborted) setState({ loading: false, result }); },
      error => { if (!controller.signal.aborted) setState({ loading: false, code: error?.code || 'API_UNAVAILABLE' }); },
    );
    return () => controller.abort();
  }, [call, studentId, actorId, inputs, attempt]);
  return state;
}

function Pending({ state, onRetry }) {
  const { t } = useWorkspace();
  if (state.loading) return <p role="status" style={{ ...muted, display: 'flex', alignItems: 'center', gap: '8px', marginTop: '0.75rem' }}><Loader2 size={16} className="ux-spinner" />{t('Analyzing student records…', 'جارٍ تحليل سجلات الطالب…')}</p>;
  const message = state.code === 'INSUFFICIENT_DATA'
    ? t('Record attendance for this student first.', 'سجّل حضور الطالب أولاً.')
    : t('Could not load student insights right now.', 'تعذر تحميل مؤشرات الطالب حالياً.');
  return <div className={state.code === 'INSUFFICIENT_DATA' ? 'info-note' : 'form-error'} style={{ marginTop: '0.75rem', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
    <span style={{ flex: 1 }}>{message}</span>
    {state.code !== 'INSUFFICIENT_DATA' && <Button variant="ghost" onClick={onRetry}><RefreshCw size={14} />{t('Try again', 'إعادة المحاولة')}</Button>}
  </div>;
}

function LiveInsights({ student, summary }) {
  const { t, lang, service, account } = useWorkspace();
  const actorId = account?.id;
  const inputs = `${summary.rate}|${summary.absent}`;
  const [attempt, setAttempt] = useState(0);
  const dropoutState = useModel(service.predictDropout, student.id, actorId, inputs, attempt);
  const segmentState = useModel(service.studentSegment, student.id, actorId, inputs, attempt);
  const retry = () => setAttempt(n => n + 1);
  const side = lang === 'ar' ? 'ar' : 'en';
  const dropout = dropoutState.result, segment = segmentState.result;
  const level = LEVELS[dropout?.level] ?? LEVELS.moderate;
  const estimated = dropout?.level !== 'insufficient'; // attendance alone gives no reliable percentage
  const tone = SEGMENT_TONES[segment?.label.en] ?? SEGMENT_TONES['Steady middle'];
  const signed = value => `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;

  return <section className="panel feature-card student-insights-panel" style={{ marginTop: '1.25rem', borderInlineStart: `4px solid ${dropout ? level.color : 'var(--border-subtle, #e2e8f0)'}` }} aria-busy={dropoutState.loading || segmentState.loading}>
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <Users size={20} color="var(--brand-primary, #2563eb)" />
      <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600 }}>{t('Continuity & Study Profile', 'استمرارية الطالب وأسلوب التعلم')}</h2>
    </div>
    <p style={muted}>{t('Tracks attendance continuity and learning patterns from this student’s saved center records.', 'يتابع استمرارية الطالب ونمط تعلمه بناءً على سجلاته الفعلية بالمركز.')}</p>

    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', marginTop: '1rem' }}>
      <div style={column}>
        <h3 style={{ fontSize: '0.95rem', fontWeight: 600, margin: 0 }}>{t('Continuity outlook', 'مؤشر الاستمرارية')}</h3>
        {!dropout ? <Pending state={dropoutState} onRetry={retry} /> : <>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '0.6rem', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 12px', borderRadius: '9999px', fontSize: '0.85rem', fontWeight: 600, backgroundColor: level.soft, color: level.ink }}>
              <level.Icon size={15} />{dropout.category[side]}
            </span>
            {estimated && <strong style={{ fontSize: '1.4rem' }}><bdi dir="ltr">{percent(dropout.probability)}%</bdi></strong>}
          </div>
          {estimated && <div style={{ marginTop: '0.6rem' }}>
            <div style={{ position: 'relative', height: '8px', borderRadius: '9999px', background: 'var(--surface-muted, #e2e8f0)', direction: 'ltr' }}>
              <div style={{ width: `${percent(dropout.probability)}%`, height: '100%', borderRadius: '9999px', background: level.color }} />
              <div title={t('Decision threshold', 'حد القرار')} style={{ position: 'absolute', top: '-3px', left: `${percent(dropout.threshold)}%`, width: '2px', height: '14px', background: 'var(--text-primary, #0f172a)' }} />
            </div>
            <p style={{ ...muted, fontSize: '0.78rem' }}>{t('Threshold', 'حد القرار')} <bdi dir="ltr">{percent(dropout.threshold)}%</bdi></p>
          </div>}
          {(dropout.riskFactors.length > 0 || dropout.protectiveFactors.length > 0) && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '0.6rem' }}>
            {dropout.riskFactors.map(f => <span key={f.feature} style={chip('rgba(239, 68, 68, 0.08)', '#dc2626', 'rgba(239, 68, 68, 0.2)')}><TrendingUp size={14} /><strong style={{ whiteSpace: 'nowrap' }}><bdi dir="ltr">{signed(f.impact)}</bdi></strong> {f.label[side]}</span>)}
            {dropout.protectiveFactors.map(f => <span key={f.feature} style={chip('rgba(16, 185, 129, 0.08)', '#059669', 'rgba(16, 185, 129, 0.2)')}><TrendingDown size={14} /><strong style={{ whiteSpace: 'nowrap' }}><bdi dir="ltr">{signed(f.impact)}</bdi></strong> {f.label[side]}</span>)}
          </div>}
          <p style={{ margin: '0.75rem 0 0', fontSize: '0.875rem' }}>{dropout.action[side]}</p>
        </>}
      </div>

      <div style={column}>
        <h3 style={{ fontSize: '0.95rem', fontWeight: 600, margin: 0 }}>{t('Study group', 'نمط التعلم')}</h3>
        {!segment ? <Pending state={segmentState} onRetry={retry} /> : <>
          <div style={{ marginTop: '0.6rem' }}>
            <span style={{ display: 'inline-flex', padding: '4px 12px', borderRadius: '9999px', fontSize: '0.9rem', fontWeight: 600, backgroundColor: tone.soft, color: tone.ink }}>{segment.label[side]}</span>
          </div>
          <p style={{ margin: '0.6rem 0 0', fontSize: '0.875rem' }}>{segment.description[side]}</p>
          <p style={muted}>{t(`${percent(segment.share)}% of similar learners share this profile.`, `${percent(segment.share)}% من الطلاب ذوي السجلات المماثلة يتبعون نفس النمط.`)}</p>
        </>}
      </div>
    </div>
    <p style={{ ...muted, fontSize: '0.78rem', marginTop: '1rem' }}>{t('Based on saved attendance only. Quiz, homework and fee records would make these predictions sharper.', 'مبني على الحضور المحفوظ فقط. تسجيل الكويزات والواجبات والمصروفات يجعل التوقع أدق.')}</p>
  </section>;
}
