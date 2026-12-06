import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  RefreshCw,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from 'lucide-react';
import { accountHeader, request } from '../../data/client';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { Field } from '../ui/FeatureUi';
import { Button } from '../ui/Base';

function riskTier(row) {
  if (row?.level === 'high' || row?.level === 'medium' || row?.level === 'low') return row.level;
  const s = Number(row?.score ?? 0);
  if (s >= 0.65) return 'high';
  if (s >= 0.35) return 'medium';
  return 'low';
}

function RevenueForecastChart({ chart, cash, t }) {
  if (!chart?.length) return null;
  const maxVal = Math.max(...chart.map(p => Number(p.upper_egp ?? p.predicted_revenue_egp ?? 0)), 1);
  return (
    <div className="insights-rev-bars" role="img" aria-label={t('Monthly projected collections chart', 'رسم التحصيل الشهري المتوقع')}>
      {chart.map(point => {
        const predicted = Number(point.predicted_revenue_egp ?? 0);
        const upper = Number(point.upper_egp ?? predicted);
        const lower = Number(point.lower_egp ?? predicted);
        const pct = Math.max(10, Math.min(100, Math.round((predicted / maxVal) * 100)));
        const upperPct = Math.max(pct, Math.min(100, Math.round((upper / maxVal) * 100)));
        const monthLabel = String(point.month || '').slice(0, 7);
        return (
          <div key={point.month} className="insights-rev-col" title={`${monthLabel}: ${cash(predicted)} (${cash(lower)} – ${cash(upper)})`}>
            <span className="insights-rev-val">{cash(predicted)}</span>
            <div className="insights-rev-track">
              <div className="insights-rev-range" style={{ height: `${upperPct}%` }} />
              <div className="insights-rev-fill" style={{ height: `${pct}%` }} />
            </div>
            <span className="insights-rev-month" dir="ltr">{monthLabel}</span>
          </div>
        );
      })}
    </div>
  );
}

function RetentionSection({ source, onSwitchSource }) {
  const { t, pick, lang, account, errorText } = useWorkspace();

  const [rows, setRows] = useState(null);
  const [studentId, selectStudent] = useState('');
  const [attendance, setAttendance] = useState(95);
  const [simulation, setSimulation] = useState(null);

  const [busyCohort, setBusyCohort] = useState(false);
  const [busySim, setBusySim] = useState(false);
  const [cohortError, setCohortError] = useState('');
  const [simError, setSimError] = useState('');

  const aborts = useRef({ cohort: null, student: null });

  const abortAll = useCallback(() => {
    aborts.current.cohort?.abort();
    aborts.current.student?.abort();
    aborts.current = { cohort: null, student: null };
  }, []);

  useEffect(() => abortAll, [abortAll]);

  const fetchCohort = useCallback(async () => {
    aborts.current.cohort?.abort();
    const controller = new AbortController();
    aborts.current.cohort = controller;
    setBusyCohort(true);
    setCohortError('');
    try {
      const result = await request({
        method: 'post',
        url: '/risk/ml-cohort',
        headers: accountHeader(account.id),
        signal: controller.signal,
        timeout: 45000,
        data: { source },
      });
      if (controller.signal.aborted) return;
      const nextRows = result.rows || [];
      setRows(nextRows);
      selectStudent(prev => (nextRows.some(r => r.id === prev) ? prev : (nextRows[0]?.id ?? '')));
      setSimulation(null);
    } catch (e) {
      if (!controller.signal.aborted) setCohortError(errorText(e));
    } finally {
      if (aborts.current.cohort === controller) aborts.current.cohort = null;
      if (!controller.signal.aborted) setBusyCohort(false);
    }
  }, [account.id, errorText, source]);

  const runSimulation = useCallback(async () => {
    if (!studentId) return;
    aborts.current.student?.abort();
    const controller = new AbortController();
    aborts.current.student = controller;
    setBusySim(true);
    setSimError('');
    try {
      const result = await request({
        method: 'post',
        url: '/risk/ml-student',
        headers: accountHeader(account.id),
        signal: controller.signal,
        timeout: 45000,
        data: { source, studentId, attendance: +attendance },
      });
      if (!controller.signal.aborted) setSimulation(result);
    } catch (e) {
      if (!controller.signal.aborted) setSimError(errorText(e));
    } finally {
      if (aborts.current.student === controller) aborts.current.student = null;
      if (!controller.signal.aborted) setBusySim(false);
    }
  }, [account.id, attendance, errorText, source, studentId]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    fetchCohort();
    return () => abortAll();
  }, [source, account.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pct = n => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 }).format(n);

  const summary = useMemo(() => {
    if (!rows?.length) return { total: 0, low: 0, medium: 0, high: 0 };
    let low = 0, medium = 0, high = 0;
    for (const r of rows) {
      const tier = riskTier(r);
      if (tier === 'high') high++;
      else if (tier === 'medium') medium++;
      else low++;
    }
    return { total: rows.length, low, medium, high };
  }, [rows]);

  const tierLabels = {
    low: t('On track', 'مستقر'),
    medium: t('Needs check-in', 'تحت المتابعة'),
    high: t('Priority support', 'يحتاج دعماً عاجلاً'),
  };

  return (
    <section className="panel insights-feature-card" aria-label={t('Student retention and support watch', 'متابعة انتظام الطلاب والأولويات')}>
      <div className="insights-card-head">
        <div>
          <div className="insights-title-row">
            <Users size={19} className="insights-head-icon" />
            <h2>{t('Student Retention & Support Watch', 'متابعة انتظام الطلاب وأولويات الدعم')}</h2>
          </div>
          <p>{t('Monitors attendance, homework, and quiz trends to spot learners who need early encouragement.', 'يرصد انتظام الحضور والواجبات والكويزات لتحديد الطلاب الأكثر احتياجاً للمتابعة المبكرة.')}</p>
        </div>

        <div className="insights-head-actions">
          <div className="segmented" role="group" aria-label={t('Student view source', 'نطاق عرض الطلاب')}>
            <button type="button" className={source === 'workspace' ? 'selected' : ''} onClick={() => onSwitchSource('workspace')}>
              {t('Center students', 'طلاب المركز')}
            </button>
            <button type="button" className={source === 'examples' ? 'selected' : ''} onClick={() => onSwitchSource('examples')}>
              {t('Sample cohort', 'نموذج توضيحي')}
            </button>
          </div>
          <Button variant="secondary" disabled={busyCohort} onClick={fetchCohort}>
            <RefreshCw size={14} className={busyCohort ? 'spin-icon' : ''} />
            {busyCohort ? t('Updating…', 'جارٍ التحديث…') : t('Refresh', 'تحديث')}
          </Button>
        </div>
      </div>

      {cohortError && <p role="alert" className="form-error">{cohortError}</p>}

      {rows?.length === 0 && !busyCohort && (
        <div className="insights-empty-note">
          <p>{t('No active students in this workspace have saved attendance logs yet. Record attendance in a session to populate live student status, or view the sample cohort.', 'لا يوجد طلاب نشطون بسجلات حضور محفوظة بعد. سجّل حضور حصة لعرض حالة طلاب المركز، أو جرّب النموذج التوضيحي.')}</p>
          <Button variant="secondary" onClick={() => onSwitchSource('examples')}>{t('View sample cohort', 'عرض النموذج التوضيحي')}</Button>
        </div>
      )}

      {rows?.length > 0 && (
        <>
          <div className="insights-status-summary">
            <span><i className="ml-dot low" />{t('On track', 'مستقر')}: <strong>{summary.low}</strong></span>
            <span><i className="ml-dot med" />{t('Needs check-in', 'تحت المتابعة')}: <strong>{summary.medium}</strong></span>
            <span><i className="ml-dot high" />{t('Priority support', 'دعم عاجل')}: <strong>{summary.high}</strong></span>
          </div>

          <div className="table-scroll">
            <table className="data-table insights-clean-table">
              <thead>
                <tr>
                  <th scope="col">{t('Student', 'الطالب')}</th>
                  <th scope="col">{t('Attendance & Homework', 'الحضور والواجبات')}</th>
                  <th scope="col">{t('Quiz avg', 'متوسط الاختبارات')}</th>
                  <th scope="col">{t('Support priority', 'أولوية المتابعة')}</th>
                  <th scope="col">{t('Learning group', 'نمط التعلم')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const tier = riskTier(row);
                  const selected = row.id === studentId;
                  const scorePct = Math.round(Number(row.score || 0) * 100);
                  return (
                    <tr
                      key={row.id}
                      className={selected ? 'ml-row-selected' : 'ml-row-clickable'}
                      onClick={() => { selectStudent(row.id); setSimulation(null); }}
                    >
                      <td><strong>{pick(row.name)}</strong></td>
                      <td>
                        <span>{pct(row.attendance)} {t('attendance', 'حضور')}</span>
                        {row.homework != null && <small className="cell-detail">{pct(row.homework)} {t('homework', 'واجبات')}</small>}
                      </td>
                      <td>{row.quiz ?? '—'}</td>
                      <td>
                        <div className="insights-priority-cell">
                          <span className={`ml-risk-pill is-${tier}`}>{tierLabels[tier]} · {scorePct}%</span>
                          <div className="ml-mini-track">
                            <div className={`ml-mini-fill is-${tier}`} style={{ width: `${Math.min(100, Math.max(8, scorePct))}%` }} />
                          </div>
                        </div>
                      </td>
                      <td><span className="ml-segment-pill">{row.segment[lang]}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="insights-planner-strip">
            <div className="insights-planner-title">
              <SlidersHorizontal size={16} />
              <div>
                <strong>{t('Attendance Improvement Planner', 'مخطط أثر الالتزام بالحضور')}</strong>
                <small>{t('Select a student above and preview how higher attendance lowers their risk.', 'اختر طالباً من الجدول لمعاينة كيف يقلل رفع حضوره من احتمالية التعثر.')}</small>
              </div>
            </div>

            <div className="insights-planner-controls">
              <Field label={t('Student', 'الطالب')}>
                <select disabled={busySim} value={studentId} onChange={e => { selectStudent(e.target.value); setSimulation(null); }}>
                  {rows.map(row => <option key={row.id} value={row.id}>{pick(row.name)}</option>)}
                </select>
              </Field>
              <Field label={`${t('Target attendance', 'الحضور المستهدف')}: ${attendance}%`}>
                <div className="ml-slider-wrap">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    disabled={busySim}
                    value={attendance}
                    onChange={e => { setAttendance(e.target.value); setSimulation(null); }}
                  />
                </div>
              </Field>
              <Button
                disabled={busySim || attendance === '' || !Number.isInteger(+attendance) || +attendance < 0 || +attendance > 100}
                onClick={runSimulation}
              >
                {busySim ? t('Checking…', 'جارٍ التقدير…') : t('Preview impact', 'معاينة الأثر')}
              </Button>
            </div>

            {simError && <p role="alert" className="form-error">{simError}</p>}

            {simulation && (
              <div className="insights-planner-result" aria-live="polite">
                <div className="insights-impact-pills">
                  <div className="insights-impact-chip">
                    <span>{t('Academic struggle likelihood', 'احتمال التعثر الدراسي')}</span>
                    <div className="ml-sim-flow">
                      <strong>{pct(simulation.academic[0])}</strong>
                      <ArrowRight size={14} className="directional" />
                      <strong className={simulation.academic[1] <= simulation.academic[0] ? 'ml-improved' : 'ml-worsened'}>
                        {pct(simulation.academic[1])}
                      </strong>
                    </div>
                  </div>
                  <div className="insights-impact-chip">
                    <span>{t('Drop-off risk', 'خطر الانسحاب')}</span>
                    <div className="ml-sim-flow">
                      <strong>{pct(simulation.dropout[0])}</strong>
                      <ArrowRight size={14} className="directional" />
                      <strong className={simulation.dropout[1] <= simulation.dropout[0] ? 'ml-improved' : 'ml-worsened'}>
                        {pct(simulation.dropout[1])}
                      </strong>
                    </div>
                  </div>
                </div>

                {simulation.factors.length > 0 && (
                  <div className="ml-factors-row">
                    <span className="ml-sub-label"><AlertTriangle size={13} /> {t('Main attention drivers:', 'أبرز أسباب الاحتياج للدعم:')}</span>
                    <div className="ml-chips">
                      {simulation.factors.map(f => <span key={f.en || f[lang]} className="ml-chip">{f[lang]}</span>)}
                    </div>
                  </div>
                )}

                {simulation.actions?.[lang]?.length > 0 && (
                  <ul className="ml-actions-list">
                    {simulation.actions[lang].map(action => (
                      <li key={action}><CheckCircle2 size={14} /><span>{action}</span></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function RevenueSection({ source, onSwitchSource }) {
  const { t, lang, account, money, errorText } = useWorkspace();
  const [months, setMonths] = useState(3);
  const [growth, setGrowth] = useState(10);
  const [collection, setCollection] = useState('');
  const [forecast, setForecast] = useState(null);
  const [busyRev, setBusyRev] = useState(false);
  const [revError, setRevError] = useState('');
  const abortRef = useRef(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const fetchRevenue = useCallback(async (opts = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyRev(true);
    setRevError('');
    const nextMonths = opts.months ?? months;
    const nextGrowth = opts.growth ?? growth;
    const nextCollection = opts.collection !== undefined ? opts.collection : collection;
    try {
      const result = await request({
        method: 'post',
        url: '/risk/ml-revenue',
        headers: accountHeader(account.id),
        signal: controller.signal,
        timeout: 45000,
        data: { source, months: nextMonths, growth: nextGrowth, collection: nextCollection ? +nextCollection : null },
      });
      if (!controller.signal.aborted) setForecast(result);
    } catch (e) {
      if (!controller.signal.aborted) {
        setForecast(null);
        setRevError(
          e.code === 'INSUFFICIENT_HISTORY'
            ? t(
                'Monthly collection forecasts unlock once at least 13 consecutive completed months of center receipts are recorded.',
                'توقعات التحصيل الشهري تتفعّل تلقائياً عند تسجيل 13 شهراً متتالياً من الإيصالات الفعلية للمركز.'
              )
            : errorText(e)
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!controller.signal.aborted) setBusyRev(false);
    }
  }, [account.id, collection, errorText, growth, months, source, t]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    fetchRevenue({ months: 3, growth: 10, collection: '' });
    return () => abortRef.current?.abort();
  }, [source, account.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const cash = egp => money(Math.round(Number(egp || 0) * 100));

  return (
    <section className="panel insights-feature-card" aria-label={t('Expected collections outlook', 'توقعات التحصيل القادمة')}>
      <div className="insights-card-head">
        <div>
          <div className="insights-title-row">
            <TrendingUp size={19} className="insights-head-icon is-green" />
            <h2>{t('Expected Collections Outlook', 'توقعات التحصيل القادمة')}</h2>
          </div>
          <p>
            {source === 'examples'
              ? t('Sample 24-month receipt trend projected across upcoming months and enrollment scenarios.', 'محاكاة لتوقعات التحصيل القادمة استناداً إلى سجل 24 شهراً ونمو أعداد الطلاب.')
              : t('Projected monthly center receipts based on completed historical collections after refunds.', 'تقدير التحصيلات الشهرية القادمة بناءً على الشهور المكتملة من إيصالات المركز.')}
          </p>
        </div>

        <Button variant="secondary" disabled={busyRev} onClick={() => fetchRevenue()}>
          {busyRev ? t('Updating…', 'جارٍ الحساب…') : t('Update outlook', 'تحديث التوقعات')}
        </Button>
      </div>

      <div className="insights-rev-controls">
        <Field label={t('Period ahead', 'فترة التوقع')}>
          <select value={months} disabled={busyRev} onChange={e => { const v = +e.target.value; setMonths(v); fetchRevenue({ months: v }); }}>
            {[1, 3, 6, 12].map(n => <option key={n} value={n}>{n} {t('months', 'أشهر')}</option>)}
          </select>
        </Field>
        <Field label={t('Enrollment growth', 'نمو عدد الطلاب')}>
          <select value={growth} disabled={busyRev} onChange={e => { const v = +e.target.value; setGrowth(v); fetchRevenue({ growth: v }); }}>
            {[-10, 0, 10, 20].map(n => <option key={n} value={n}>{n > 0 ? `+${n}%` : `${n}%`}</option>)}
          </select>
        </Field>
        {source === 'examples' && (
          <Field label={t('Collection efficiency', 'نسبة التحصيل')}>
            <select disabled={busyRev} value={collection} onChange={e => { const v = e.target.value; setCollection(v); fetchRevenue({ collection: v }); }}>
              <option value="">{t('Historical rate (90%)', 'النسبة الاعتيادية (٩٠٪)')}</option>
              {[80, 90, 95, 100].map(n => <option key={n} value={n}>{n}%</option>)}
            </select>
          </Field>
        )}
      </div>

      {revError && (
        <div className="insights-empty-note" role="status">
          <p>{revError}</p>
          {source === 'workspace' && (
            <Button variant="secondary" onClick={() => onSwitchSource('examples')}>{t('Preview with sample history', 'معاينة بسجل توضيحي')}</Button>
          )}
        </div>
      )}

      {forecast && (
        <div className="insights-rev-body">
          <div className="insights-rev-visual">
            <div className="insights-rev-totals">
              <div className="insights-rev-stat">
                <span>{t('Baseline projection', 'التقدير الأساسي')}</span>
                <strong>{cash(forecast.cards.horizon_total_egp)}</strong>
              </div>
              {forecast.simulation && (
                <div className="insights-rev-stat is-accent">
                  <span>{t('With growth scenario', 'بعد تغير الطلاب')}</span>
                  <strong>{cash(forecast.simulation.scenario_horizon_total_egp)}</strong>
                </div>
              )}
              <div className="insights-rev-stat">
                <span>{t('Typical variance', 'هامش الدقة')}</span>
                <strong>± {forecast.accuracy.mape_pct}%</strong>
              </div>
            </div>

            <RevenueForecastChart chart={forecast.chart} cash={cash} t={t} />
          </div>

          <div className="table-scroll">
            <table className="data-table insights-clean-table">
              <thead>
                <tr>
                  <th scope="col">{t('Month', 'الشهر')}</th>
                  <th scope="col">{t('Expected revenue', 'المتوقع')}</th>
                  <th scope="col">{t('Estimated range', 'النطاق المتوقع')}</th>
                </tr>
              </thead>
              <tbody>
                {forecast.chart.map(p => (
                  <tr key={p.month}>
                    <td dir="ltr">{String(p.month).slice(0, 7)}</td>
                    <td><strong>{cash(p.predicted_revenue_egp)}</strong></td>
                    <td>{cash(p.lower_egp)} – {cash(p.upper_egp)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

export default function MachineLearningPanel() {
  const { can, account } = useWorkspace();
  const [source, setSource] = useState('workspace');

  return (
    <div className="insights-smart-stack">
      <RetentionSection key={`ret-${source}-${account.id}`} source={source} onSwitchSource={setSource} />
      {can('payments') && <RevenueSection key={`rev-${source}-${account.id}`} source={source} onSwitchSource={setSource} />}
    </div>
  );
}
