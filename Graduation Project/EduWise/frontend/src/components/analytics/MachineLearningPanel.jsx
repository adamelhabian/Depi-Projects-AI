import { useEffect, useRef, useState } from 'react';
import { accountHeader, request } from '../../data/client';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { Field, Table } from '../ui/FeatureUi';
import { Button } from '../ui/Base';

function ModelResults({ source }) {
  const { t, pick, lang, can, account, money, errorText } = useWorkspace();
  const [rows, setRows] = useState(null), [studentId, selectStudent] = useState('');
  const [attendance, setAttendance] = useState(95), [simulation, setSimulation] = useState(null);
  const [months, setMonths] = useState(3), [growth, setGrowth] = useState(10), [forecast, setForecast] = useState(null);
  const [collection, setCollection] = useState('');
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function run(action, params, receive) {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(action); setError('');
    try {
      const result = await request({ method: 'post', url: '/risk/ml-' + action, headers: accountHeader(account.id),
        signal: abort.signal, timeout: 45000, data: { source, ...params } });
      receive(result);
    } catch (e) {
      if (!abort.signal.aborted) setError(e.code === 'INSUFFICIENT_HISTORY'
        ? t('The forecast needs 13 consecutive completed months with positive net receipts.', 'التوقع محتاج ١٣ شهر مكتمل ومتتالي بصافي تحصيل موجب.')
        : errorText(e));
    } finally {
      controller.current = null;
      if (!abort.signal.aborted) setBusy('');
    }
  }
  const pct = n => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(n);
  const score = n => new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }).format(n);
  const cash = egp => money(Math.round(egp * 100));
  return <>
    <Button disabled={!!busy} onClick={() => run('cohort', {}, result => {
      setRows(result.rows); selectStudent(result.rows[0]?.id ?? ''); setSimulation(null);
    })}>{t('Compare students', 'قارن الطلاب')}</Button>
    {rows?.length === 0 && <p>{t('Record attendance for an active student first.', 'سجّل حضور طالب نشط الأول.')}</p>}
    {rows?.length > 0 && <>
      <Table caption={t('Student predictions', 'نتائج الطلاب')} headers={[t('Student', 'الطالب'), t('Attendance', 'الحضور'), t('Homework', 'الواجبات'), t('Quiz average', 'متوسط الاختبارات'), t('Dropout score (0–1)', 'مؤشر الانسحاب (٠–١)'), t('Learner profile', 'تصنيف الطالب')]}>
        {rows.map(row => <tr key={row.id}><td>{pick(row.name)}</td><td>{pct(row.attendance)}</td>
          <td>{row.homework == null ? '—' : pct(row.homework)}</td><td>{row.quiz ?? '—'}</td>
          <td>{score(row.score)}</td><td>{row.segment[lang]}</td></tr>)}
      </Table>
      <h3>{t('What if attendance changes?', 'لو نسبة الحضور اتغيّرت؟')}</h3>
      <Field label={t('Student', 'الطالب')}><select disabled={!!busy} value={studentId} onChange={e => { selectStudent(e.target.value); setSimulation(null); }}>
        {rows.map(row => <option key={row.id} value={row.id}>{pick(row.name)}</option>)}</select></Field>
      <Field label={t('Target attendance (%)', 'نسبة الحضور المستهدفة (%)')}><input type="number" min="0" max="100" disabled={!!busy} value={attendance} onChange={e => { setAttendance(e.target.value); setSimulation(null); }} /></Field>
      <Button disabled={!!busy || attendance === '' || !Number.isInteger(+attendance) || +attendance < 0 || +attendance > 100}
        onClick={() => run('student', { studentId, attendance: +attendance }, setSimulation)}>{t('Simulate attendance', 'جرّب نسبة الحضور')}</Button>
      {simulation && <div aria-live="polite"><p>{t('Academic risk', 'المخاطر الدراسية')} <bdi>{simulation.academic.map(pct).join(' → ')}</bdi></p>
        <p>{t('Dropout score', 'مؤشر الانسحاب')} <bdi>{simulation.dropout.map(score).join(' → ')}</bdi></p>
        {simulation.factors.length > 0 && <p>{t('Factors increasing dropout risk', 'عوامل بتزوّد مؤشر الانسحاب')} · {simulation.factors.map(f => f[lang]).join(lang === 'ar' ? '، ' : ', ')}</p>}
        <ul>{simulation.actions[lang].map(action => <li key={action}>{action}</li>)}</ul></div>}
    </>}
    {can('payments') && <>
      <h3>{t('Revenue forecast', 'توقع الإيرادات')}</h3>
      <p>{source === 'examples' ? t('Based on 24 months of sample receipts.', 'مبني على تحصيلات افتراضية لمدة ٢٤ شهر.')
        : t('Based on completed months of saved receipts after refunds and voids.', 'مبني على الشهور المكتملة من التحصيل الفعلي بعد الاسترداد والإلغاء.')}</p>
      <Field label={t('Forecast months', 'عدد شهور التوقع')}><select value={months} disabled={!!busy} onChange={e => { setMonths(+e.target.value); setForecast(null); }}>
        {[1, 3, 6, 12].map(n => <option key={n}>{n}</option>)}</select></Field>
      <Field label={t('Change in active students', 'التغير في عدد الطلاب النشطين')}><select value={growth} disabled={!!busy} onChange={e => { setGrowth(+e.target.value); setForecast(null); }}>
        {[-10, 0, 10, 20].map(n => <option key={n} value={n}>{n}%</option>)}</select></Field>
      {source === 'examples' && <Field label={t('Scenario collection rate', 'نسبة التحصيل في السيناريو')}><select disabled={!!busy} value={collection} onChange={e => { setCollection(e.target.value); setForecast(null); }}>
        <option value="">{t('Keep historical rate (90%)', 'استخدم نسبة العينة (٩٠٪)')}</option>
        {[80, 90, 95, 100].map(n => <option key={n} value={n}>{n}%</option>)}</select></Field>}
      <Button disabled={!!busy} onClick={() => run('revenue', { months, growth, collection: collection ? +collection : null }, setForecast)}>{t('Forecast revenue', 'احسب الإيرادات المتوقعة')}</Button>
      {forecast && <><p>{t('Forecast total', 'إجمالي التوقع')} <strong>{cash(forecast.cards.horizon_total_egp)}</strong></p>
        {forecast.simulation && <p>{t('Total with the selected change', 'الإجمالي بعد التغير المحدد')} <strong>{cash(forecast.simulation.scenario_horizon_total_egp)}</strong></p>}
        <p>{t('Mean absolute error in model validation', 'متوسط الخطأ المطلق في اختبار الموديل')} · {cash(forecast.accuracy.mae_egp)} ({forecast.accuracy.mape_pct}%)</p>
        <Table caption={t('Monthly forecast', 'التوقع الشهري')} headers={[t('Month', 'الشهر'), t('Forecast', 'المتوقع'), t('Estimated range', 'النطاق التقديري')]}>
          {forecast.chart.map(p => <tr key={p.month}><td>{p.month}</td><td>{cash(p.predicted_revenue_egp)}</td><td>{cash(p.lower_egp)} – {cash(p.upper_egp)}</td></tr>)}
        </Table></>}
    </>}
    {busy && <p role="status">{t('Running the model…', 'جارٍ تشغيل الموديل…')}</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export default function MachineLearningPanel() {
  const { t, account } = useWorkspace();
  const [source, setSource] = useState('examples');
  return <section className="panel feature-card">
    <h2>{t('Machine learning', 'نماذج التعلم الآلي')}</h2>
    <Field label={t('Data source', 'مصدر البيانات')}><select value={source} onChange={e => setSource(e.target.value)}>
      <option value="examples">{t('Discussion samples', 'عينات المناقشة')}</option>
      <option value="workspace">{t('Saved workspace records', 'السجلات الفعلية للمركز')}</option>
    </select></Field>
    <ModelResults key={source + account.id} source={source} />
  </section>;
}
