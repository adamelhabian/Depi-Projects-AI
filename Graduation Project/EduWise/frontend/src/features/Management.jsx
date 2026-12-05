import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Switch } from '@base-ui/react/switch';
import {
  ArrowUpRight, BookOpen, CheckCheck, ClipboardList, UsersRound, Wallet, Workflow,
  TrendingUp, BarChart3, Sparkles, Calendar, Layers, LoaderCircle, Send
} from 'lucide-react';
import { api } from '../data/api';
import { alertInFlight, alertKeyForDraft, automationErrorText, pollAlertStatus } from '../data/automationApi';
import { useAction, useWorkspace } from '../data/WorkspaceProvider';
import { calendarDate, eligible, outstanding } from '../domain/workspace';
import { Button, Feedback, Field, Heading, NoRecords, Status, Submit, Table, AnimatedCounter, InteractiveItem, AnimatedSegmented } from '../components/ui';
import { WorkspaceShortcuts, TeachingSpotlight } from '../components/workspace';
import { OverviewEvidence, OverviewAnalyticsWidget } from '../components/analytics';

function SecretaryFinancialPulse() {
  const { data, t, money } = useWorkspace();
  const uncollected = outstanding(data);
  const receiptsCount = data.payments.length;

  return (
    <section className="panel feature-card secretary-pulse-card" aria-label={t('Daily financial pulse', 'نبض التحصيلات اليومية')}>
      <div className="section-heading">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Wallet size={20} style={{ color: 'var(--md-sys-color-primary, #315da8)' }} />
          <h2 style={{ margin: 0 }}>{t('Collections & cash register pulse', 'نبض التحصيلات والخزينة')}</h2>
        </div>
        <a className="text-link" href="#payments">
          {t('Open payments ledger', 'فتح دفتر التحصيلات')}
          <ArrowUpRight size={14} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} />
        </a>
      </div>
      <p style={{ margin: '4px 0 16px', fontSize: '13px', color: 'var(--md-sys-color-on-surface-variant, #44474f)' }}>
        {t('Track daily receipt activity, active enrollments, and pending student dues in one glance.', 'متابعة حركة الإيصالات اليومية، اشتراكات الطلاب النشطة، والمستحقات المعلقة في مكان واحد.')}
      </p>
      <div className="stats-grid overview-stats" style={{ marginTop: '0', marginBottom: '16px' }}>
        <InteractiveItem as="a" className="stat-card metric-link" href="#payments">
          <div className="stat-top">
            <span>{t('Total receipts issued', 'إجمالي الإيصالات المسجلة')}</span>
            <ClipboardList size={18} />
          </div>
          <div className="stat-value">
            <AnimatedCounter value={receiptsCount} />
          </div>
          <p>{t('View recorded receipts', 'عرض الإيصالات المسجلة')} <ArrowUpRight size={13} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></p>
        </InteractiveItem>
        <InteractiveItem as="a" className="stat-card metric-link" href="#payments?outstanding=1">
          <div className="stat-top">
            <span>{t('Pending student dues', 'مستحقات طلاب معلقة')}</span>
            <Wallet size={18} />
          </div>
          <div className="stat-value">
            <AnimatedCounter value={money(uncollected)} />
          </div>
          <p>{t('Filter unpaid students', 'تصفية الطلاب غير المسددين')} <ArrowUpRight size={13} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></p>
        </InteractiveItem>
      </div>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
        <a href="#payments" className="btn btn-primary btn-sm">
          <Wallet size={15} />
          {t('Record a payment & issue receipt', 'تسجيل تحصيل وإصدار إيصال')}
        </a>
        <a href="#students" className="btn btn-secondary btn-sm">
          <UsersRound size={15} />
          {t('Browse student profiles', 'تصفح ملفات الطلاب')}
        </a>
      </div>
    </section>
  );
}

export function Overview() {
  const { data, role, account, isDemo, t, pick, money, date, can } = useWorkspace(), today = calendarDate();
  const todaySessions = data.sessions.filter(s => s.date === today), records = data.attendance.filter(a => todaySessions.some(s => s.id === a.sessionId));
  const dashboardSessions = role === 'teacher' ? data.sessions.filter(s => s.date >= today).sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)) : todaySessions;
  const metrics = [
    { label: t('Active students', 'الطلاب النشطون'), value: data.students.filter(s => s.status === 'active').length, icon: UsersRound, href: '#students' },
    { label: t('Today’s recorded attendance', 'سجلات حضور اليوم'), value: records.length, icon: ClipboardList, href: '#attendance' },
    can('payments') ? { label: t('Outstanding balance', 'الرصيد المتبقي'), value: money(outstanding(data)), icon: Wallet, href: '#payments?outstanding=1' } : { label: t('Ready sources', 'المصادر الجاهزة'), value: data.materials.filter(m => m.status === 'ready').length, icon: BookOpen, href: '#materials' },
    can('studio') ? { label: t('Exam drafts to review', 'اختبارات تنتظر المراجعة'), value: data.drafts.filter(d => d.kind === 'exam' && d.status === 'draft').length, icon: CheckCheck, href: '#studio' } : { label: t('Today’s sessions', 'حصص اليوم'), value: todaySessions.length, icon: ClipboardList, href: '#attendance' },
  ];
  const roles = { admin: [t('Your center, at a glance.', 'سنترك كله، في نظرة.'), t('Review collections, sessions and what needs your attention.', 'راجع التحصيلات والحصص والحاجات اللي محتاجة متابعتك.')], teacher: [t('More room for teaching.', 'مساحة أكبر للتدريس.'), t('Your assigned groups, lesson preparation and drafts to review.', 'مجموعاتك المخصصة وتحضير الحصص والمسودات المطلوبة للمراجعة.')], secretary: [t('A well-organized day starts here.', 'يوم منظم، يبدأ من هنا.'), t('Today’s sessions, the student directory and clear collections.', 'حصص اليوم ودليل الطلاب وتحصيلات واضحة.')] };
  const name = account ? pick(account.name) : t('Youssef', 'يوسف');
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(new Date()));
  const greeting = hour < 12 ? t(`Good morning, ${name}`, `صباح الخير، ${name}`) : t(`Good evening, ${name}`, `مساء الخير، ${name}`);
  return <><Heading title={greeting} description={`${date(today)} · ${isDemo ? t('Africa/Cairo · local demo observations', 'توقيت القاهرة · بيانات ديمو محلية') : t('Africa/Cairo', 'توقيت القاهرة')}`} />
    <section className="hero-banner compact-hero"><div className="hero-copy"><div className="hero-eyebrow"><span className="small-dot" />{t('MAKE ROOM FOR TEACHING', 'يوم تعليمي أهدى وأوضح')}</div><h2>{roles[role][0]}</h2><p>{roles[role][1]}</p><div className="hero-actions"><a className="btn btn-primary btn-sm" href={role === 'teacher' ? '#studio' : '#attendance'}>{role === 'teacher' ? t('Prepare a lesson', 'تجهيز حصة') : t('Open today’s register', 'فتح كشف اليوم')}<ArrowUpRight size={15} className="directional" /></a></div></div><div className="hero-image-wrap"><img className="hero-image" width="1536" height="1024" fetchPriority="high" src="/images/overview-teacher.webp" alt={t('Teacher preparing a lesson in a blue and cream studio', 'مدرّس يجهّز حصة في مساحة زرقاء وفاتحة')} /></div></section>
    <div className="stats-grid overview-stats">{metrics.map(({ label, value, icon: Icon, href }) => <InteractiveItem as="a" className="stat-card metric-link" key={label} href={href}><div className="stat-top"><span>{label}</span><Icon size={18} /></div><div className="stat-value"><AnimatedCounter value={value} /></div><p>{t('Open matching records', 'عرض السجلات المرتبطة')} <ArrowUpRight size={13} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></p></InteractiveItem>)}</div>
    <WorkspaceShortcuts />
    <div className="dashboard-two-col"><section className="panel feature-card"><div className="section-heading"><h2>{role === 'teacher' ? t('Today & upcoming sessions', 'حصص اليوم والحصص القادمة') : t('Today’s sessions', 'حصص اليوم')}</h2><a className="text-link" href="#attendance">{t('Open register', 'فتح الكشف')}</a></div>{dashboardSessions.length ? dashboardSessions.map(s => <InteractiveItem as="a" className="session-link" key={s.id} href={`#attendance?sessionId=${s.id}`}><span className="session-time"><bdi>{s.startTime}</bdi></span><span><strong>{pick(data.groups.find(g => g.id === s.groupId)?.name)}</strong><small>{pick(s.title)} · {date(s.date)} · {data.attendance.filter(a => a.sessionId === s.id).length} {t('recorded', 'سجلات')}</small></span><ArrowUpRight size={16} className="directional" /></InteractiveItem>) : <NoRecords action={t('Create a session', 'إنشاء حصة')} onAction={() => { location.hash = 'attendance'; }} />}</section><section className="panel feature-card"><h2>{role === 'teacher' ? t('Your assigned groups', 'مجموعاتك المخصصة') : t('A clear next step', 'خطوتك الجاية واضحة')}</h2>{role === 'teacher' ? data.groups.map(g => <InteractiveItem as="a" className="session-link" key={g.id} href={`#students?groupId=${g.id}`}>{pick(g.name)}<ArrowUpRight size={16} className="directional" /></InteractiveItem>) : <><p>{t('Not-recorded attendance is missing data, not absence. Use the session register before preparing a follow-up.', 'الحضور غير المسجل بيانات ناقصة، مش غياب. سجّل الحصة قبل تجهيز المتابعة.')}</p><a href="#students" className="btn btn-secondary">{t('Manage students & enrollments', 'إدارة الطلاب والاشتراكات')}</a>{can('analytics') && <a href="#analytics" className="text-link">{t('Review operational report', 'مراجعة تقرير العمليات')}</a>}{can('payments') && role === 'secretary' && <a href="#payments" className="text-link">{t('Review collections & receipt ledger', 'متابعة دفتر التحصيلات والإيصالات')} <ArrowUpRight size={14} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></a>}</>}</section></div>
    {isDemo && can('analytics') && <OverviewAnalyticsWidget />}
    {can('analytics') && <OverviewEvidence />}
    {role === 'secretary' && <SecretaryFinancialPulse />}
    <TeachingSpotlight />
  </>;
}
// Guardian Telegram alerts (signed-in accounts only). The alert service evaluates saved
// attendance and the risk model, writes the approved Arabic message itself and sends it
// through n8n to the guardian's verified Telegram chat. One idempotency key per draft
// means repeating or retrying a send never reaches the guardian twice.
const deliveryLabels = {
  not_sent: ['No delivery recorded for this draft', 'لا توجد حالة إرسال مسجلة لهذه المسودة'],
  not_needed: ['No alert needed · nothing was sent', 'لا حاجة لتنبيه · لم يُرسل شيء'],
  no_guardian_link: ['No verified guardian Telegram link · nothing was sent', 'لا يوجد ربط تليجرام موثّق لولي الأمر · لم يُرسل شيء'],
  dispatching: ['Confirmation pending for this send attempt', 'محاولة الإرسال في انتظار التأكيد'],
  accepted: ['Handed to n8n · waiting for Telegram', 'تم التسليم إلى n8n · في انتظار تليجرام'],
  pending: ['Recorded · waiting for n8n', 'تم التسجيل · في انتظار n8n'],
  sending: ['Sending on Telegram…', 'جارٍ الإرسال على تليجرام…'],
  telegram_accepted: ['Sent · Telegram accepted the message', 'تم الإرسال · تليجرام استلم الرسالة'],
  delivery_unknown: ['Delivery unknown · n8n could not confirm it', 'حالة الإرسال غير معروفة · n8n لم يؤكدها'],
  cancelled: ['Cancelled · nothing was sent', 'أُلغي · لم يُرسل شيء'],
  dispatch_unconfirmed: ['Not confirmed by n8n · retrying is safe', 'n8n لم يؤكد الاستلام · إعادة المحاولة آمنة'],
  unknown: ['Unrecognised delivery state', 'حالة إرسال غير معروفة'],
};
const deliveryHints = {
  not_needed: ['Fewer than 3 recorded absences and the risk model does not flag this student.', 'أقل من 3 غيابات مسجلة ونموذج المخاطر لا يعتبر الطالب معرضاً للتعثر.'],
  no_guardian_link: ['Add the guardian’s Telegram chat to the automation roster under this student’s code, then send again.', 'أضف محادثة تليجرام لولي الأمر في قائمة الأتمتة بكود الطالب، ثم أعد الإرسال.'],
  dispatch_unconfirmed: ['The alert is recorded, but n8n did not acknowledge it. Retrying hands the same alert over again; the guardian still gets at most one message.', 'التنبيه مسجل لكن n8n لم يؤكد استلامه. إعادة المحاولة تسلّم نفس التنبيه مرة أخرى؛ ولي الأمر يستلم رسالة واحدة على الأكثر.'],
  delivery_unknown: ['n8n tried to send but could not confirm delivery. Check with the guardian before contacting them again.', 'n8n حاول الإرسال لكنه لم يتأكد من التسليم. تأكد مع ولي الأمر قبل التواصل مرة أخرى.'],
  cancelled: ['The guardian link changed before n8n picked up the alert, so it was not sent.', 'ربط ولي الأمر تغيّر قبل أن يستلم n8n التنبيه، لذلك لم يُرسل.'],
};
const deliveryTone = { telegram_accepted: 'succeeded', not_needed: 'reviewed', delivery_unknown: 'failed', cancelled: 'failed', no_guardian_link: 'failed', dispatch_unconfirmed: 'failed' };
const sendable = new Set(['not_sent', 'not_needed', 'no_guardian_link', 'dispatching', 'dispatch_unconfirmed', 'pending']);

function GuardianAlert({ draft, student }) {
  const { t, lang, pick, date, errorText, account, refresh } = useWorkspace();
  const key = alertKeyForDraft(draft.id), actorId = account?.id, name = pick(student.name);
  const [initialDelivery] = useState(draft.alertDelivery);
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [polling, setPolling] = useState(false);
  const [latestDelivery, setDelivery] = useState(null), [evaluation, setEvaluation] = useState(null), [error, setError] = useState(null);
  const savedDelivery = draft.alertDelivery;
  const delivery = !latestDelivery || savedDelivery?.updatedAt > (latestDelivery.updatedAt ?? '') ? savedDelivery : latestDelivery;
  // Cancel takes the initial focus so pressing Enter in the dialog never sends a real message.
  const controller = useRef(null), cancel = useRef(null);
  const knownUpdate = useRef(savedDelivery?.updatedAt);
  knownUpdate.current = savedDelivery?.updatedAt;

  const track = useCallback(async (task, sending = false) => {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    let latest;
    const update = next => {
      if (signal.aborted) return;
      latest = next;
      setDelivery(next);
    };
    setBusy(true); setPolling(false); setError(null);
    try {
      const next = await task(signal);
      update(next);
      if (signal.aborted || !next.eventId || !alertInFlight(next.status)) return;
      setBusy(false); setPolling(true);
      await pollAlertStatus(signal => api.alertStatus(next.eventId, { signal, actorId }), { signal, onUpdate: update });
    } catch (e) {
      if (signal.aborted) return;
      if (sending || e.code === 'AUTH_REQUIRED') refresh();
      setError({ error: e, sending });
    } finally {
      if (!signal.aborted) {
        setBusy(false); setPolling(false);
        if (latest?.updatedAt && latest.updatedAt !== knownUpdate.current) refresh();
      }
    }
  }, [actorId, refresh]);
  const check = useCallback(async (signal, eventId, allowMissing = false) => {
    try {
      return await api.alertStatus(eventId, { signal, actorId });
    } catch (e) {
      if (e.code !== 'NOT_FOUND' || !allowMissing) throw e;
      return { status: 'not_sent' };
    }
  }, [actorId]);
  useEffect(() => {
    if (initialDelivery?.eventId && (alertInFlight(initialDelivery.status) || ['dispatching', 'dispatch_unconfirmed'].includes(initialDelivery.status))) {
      track(signal => check(signal, initialDelivery.eventId));
    }
    return () => controller.current?.abort();
  }, [initialDelivery, check, track]);

  const send = () => {
    setConfirming(false);
    track(async signal => {
      const result = await api.triggerAlert(student.id, { idempotencyKey: key, actorId, draftId: draft.id, signal });
      if (!signal.aborted && 'shouldAlert' in result) setEvaluation(result);
      return result.delivery;
    }, true);
  };

  const status = delivery?.status ?? 'not_sent', hint = deliveryHints[status];
  const rosterChanged = savedDelivery && savedDelivery.rosterId !== student.code;
  const maySend = student.status === 'active' && !rosterChanged && sendable.has(status);
  const retrying = alertInFlight(status) || ['dispatching', 'dispatch_unconfirmed'].includes(status);
  const stalled = !busy && !polling && alertInFlight(status);
  const risk = evaluation?.riskProbability == null ? '' : ` (${Math.round(evaluation.riskProbability * 100)}%)`;
  const summary = evaluation && [
    evaluation.missedSessions !== null && t(`${evaluation.missedSessions} recorded absences`, `${evaluation.missedSessions} غياب مسجل`),
    evaluation.isAtRisk === null ? t('risk model: no result', 'نموذج المخاطر: لا توجد نتيجة') : evaluation.isAtRisk ? t(`risk model: needs support${risk}`, `نموذج المخاطر: يحتاج دعماً${risk}`) : t(`risk model: on track${risk}`, `نموذج المخاطر: مستقر${risk}`),
  ].filter(Boolean).join(' · ');
  return <section className="stack" aria-label={t('Guardian Telegram alert', 'تنبيه تليجرام لولي الأمر')} aria-busy={busy || polling}>
    <strong>{t('Guardian Telegram alert', 'تنبيه تليجرام لولي الأمر')} · <bdi>{name}</bdi></strong>
    <p className="info-note">{t('Approving sent nothing. Sending is a separate step: it checks saved attendance and the risk model, and may send a real Telegram message to the guardian.', 'الاعتماد لم يرسل شيئاً. الإرسال خطوة منفصلة: بيراجع الحضور المحفوظ ونموذج المخاطر، وممكن يبعت رسالة تليجرام حقيقية لولي الأمر.')}</p>
    <div role="status" aria-live="polite" className="stack">
      <p><span className="record-status" data-status={deliveryTone[status]}>{pick(deliveryLabels[status] || deliveryLabels.unknown)}</span>{delivery?.updatedAt && <small> · {date(delivery.updatedAt, true)}</small>}</p>
      {hint && <p>{pick(hint)}</p>}
      {rosterChanged && sendable.has(status) && <p>{automationErrorText({ code: 'AUTOMATION_ROSTER_CHANGED' }, lang)}</p>}
      {summary && <small>{t('Evaluation:', 'التقييم:')} {summary}</small>}
      {(busy || polling) && <p><LoaderCircle size={15} className="ux-spinner" aria-hidden="true" /> {busy ? t('Contacting the alert service…', 'جارٍ التواصل مع خدمة التنبيهات…') : t('Following Telegram delivery…', 'جارٍ متابعة الإرسال على تليجرام…')}</p>}
      {stalled && <p>{t('Telegram has not confirmed yet. Check again in a few minutes.', 'تليجرام لم يؤكد بعد. تحقق مرة أخرى بعد دقائق.')}</p>}
    </div>
    {error && <div role="alert" className="form-error">{automationErrorText(error.error, lang, { sending: error.sending }) ?? errorText(error.error)}</div>}
    <div className="row-actions">
      {maySend && <Button disabled={busy || polling} onClick={() => setConfirming(true)}><Send size={15} aria-hidden="true" />{retrying ? t('Retry Telegram alert…', 'إعادة محاولة التنبيه…') : t('Send Telegram alert…', 'إرسال تنبيه تليجرام…')}</Button>}
      <Button variant="secondary" disabled={busy || polling} onClick={() => track(signal => check(signal, delivery?.eventId ?? key, !delivery?.eventId))}>{t('Check delivery status', 'التحقق من حالة الإرسال')}</Button>
    </div>
    <AlertDialog.Root open={confirming} onOpenChange={open => { if (!open) setConfirming(false); }}><AlertDialog.Portal><AlertDialog.Backdrop className="modal-backdrop" /><AlertDialog.Popup className="modal-panel" initialFocus={cancel}><div className="stack">
      <AlertDialog.Title className="modal-title">{t('Send a real Telegram message to the guardian?', 'إرسال رسالة تليجرام حقيقية لولي الأمر؟')}</AlertDialog.Title>
      <AlertDialog.Description className="info-note">{t(`EduWise will check ${name}’s saved attendance and academic-risk evaluation. If follow-up is needed and the guardian has a verified Telegram link, the center’s standard Arabic alert is sent to the guardian right away. A sent message cannot be recalled.`, `هيراجع EduWise حضور ${name} المحفوظ وتقييم المخاطر الأكاديمية. لو الطالب محتاج متابعة ولولي الأمر ربط تليجرام موثّق، هتتبعت رسالة السنتر العربية المعتمدة لولي الأمر فوراً. الرسالة بعد إرسالها لا يمكن سحبها.`)}</AlertDialog.Description>
      <p>{t('The alert service writes the guardian message from verified records.', 'خدمة التنبيهات تكتب رسالة ولي الأمر من السجلات الموثّقة.')}</p>
      <p>{t('Sending this draft again never gives the guardian a second message.', 'إعادة إرسال هذه المسودة لا ترسل لولي الأمر رسالة ثانية.')}</p>
      <div className="row-actions"><Button onClick={send}><Send size={15} aria-hidden="true" />{t('Send Telegram alert', 'إرسال تنبيه تليجرام')}</Button><AlertDialog.Close ref={cancel} className="btn btn-secondary">{t('Cancel', 'إلغاء')}</AlertDialog.Close></div>
    </div></AlertDialog.Popup></AlertDialog.Portal></AlertDialog.Root>
  </section>;
}
function AutomationDraft({ draft }) {
  const { data, t, lang, pick, date, isDemo, can } = useWorkspace(), action = useAction(); const [content, setContent] = useState([...draft.content]), [dirty, setDirty] = useState(false); const i = lang === 'ar' ? 1 : 0;
  // Only signed-in absence drafts about a student this account can see can alert a guardian; the demo never sends.
  const student = !isDemo && can('automation.write') && draft.studentId ? data.students.find(s => s.id === draft.studentId) : null;
  const approvedLive = student && draft.status === 'approved' && !dirty;
  return <article className="panel feature-card"><div className="section-heading"><h3>{t('Follow-up draft', 'مسودة متابعة')}</h3>{approvedLive ? <span className="record-status" data-status="reviewed">{t('Approved', 'معتمد')}</span> : <Status value={dirty ? 'draft' : draft.status} />}</div><small>{date(draft.createdAt, true)} · <bdi>{draft.id}</bdi></small><form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('automation.edit', { draftId: draft.id, content }, () => setDirty(false)); }}><Field label={t('Message · English and Arabic stored separately', 'الرسالة · العربية والإنجليزية محفوظتان منفصلتين')}><textarea className="resize-none" disabled={draft.status === 'approved'} required maxLength={10000} value={content[i]} onChange={e => { setContent(content.map((x, j) => j === i ? e.target.value : x)); setDirty(true); }} /></Field><Feedback action={action} /><div className="row-actions"><Submit action={action} disabled={draft.status === 'approved' || !dirty}>{t('Save edit', 'حفظ التعديل')}</Submit><Button variant="secondary" disabled={dirty || action.busy || draft.status !== 'draft'} onClick={() => action.run('automation.review', { draftId: draft.id })}>{t('Mark reviewed', 'تأكيد المراجعة')}</Button><Button variant="secondary" disabled={dirty || action.busy || draft.status !== 'reviewed'} onClick={() => action.run('automation.approve', { draftId: draft.id })}>{t('Approve draft', 'اعتماد المسودة')}</Button></div></form>{approvedLive ? <GuardianAlert draft={draft} student={student} /> : <p className="info-note">{student ? t('Approval does not send a message. Once approved, you can send the guardian a Telegram alert as a separate, confirmed step.', 'اعتماد المسودة لا يرسل رسالة. بعد الاعتماد، يمكنك إرسال تنبيه تليجرام لولي الأمر كخطوة منفصلة بتأكيد.') : t('Delivery unavailable. Approval does not send a message.', 'الإرسال غير متاح. اعتماد المسودة لا يرسل رسالة.')}</p>}{draft.reviewedAt && <small>{t('Reviewed:', 'تمت المراجعة:')} {date(draft.reviewedAt, true)}</small>}{draft.approvedAt && <small>{t('Approved:', 'تم الاعتماد:')} {date(draft.approvedAt, true)}</small>}</article>;
}
function WorkflowCard({ flow }) {
  const { data, t, pick, isDemo } = useWorkspace();
  const action = useAction();
  const [sessionId, setSession] = useState(() => {
    const requested = new URLSearchParams(location.hash.split('?')[1]).get('sessionId');
    return data.sessions.find(s => s.id === requested)?.id || data.sessions[0]?.id || '';
  });
  const absence = flow.id === 'absence';
  const records = data.attendance.filter(record => record.sessionId === sessionId);
  const hasEvidence = absence ? records.some(record => record.status === 'absent') : records.length > 0;
  const alreadyRan = data.automationRuns.some(run =>
    run.workflowId === flow.id && run.sessionId === sessionId && run.status === 'succeeded');
  return <section className="panel feature-card">
    <Workflow size={25} />
    <h2>{absence ? t('Absence follow-up', 'متابعة الغياب') : t('Session summary', 'ملخص الحصة')}</h2>
    <p>{absence ? t('Recorded absence → draft parent update. Not-recorded students are excluded.', 'غياب مسجل ← مسودة رسالة لولي الأمر. غير المسجلين مستبعدين.') : t('Recorded session attendance → summary draft. No scheduled weekly run.', 'سجلات حضور الحصة ← مسودة ملخص. لا يوجد تشغيل أسبوعي مجدول.')}</p>
    <label className="switch-label"><Switch.Root className="flow-switch" checked={flow.enabled} disabled={action.busy} onCheckedChange={enabled => action.run('automation.configure', { workflowId: flow.id, enabled })}><Switch.Thumb className="flow-switch-thumb" /></Switch.Root>{t('Workflow active · demo', 'سير العمل مفعّل · تجريبي')}</label>
    <Field label={t('Trigger event · session', 'الحدث المحفّز · الحصة')}>
      <select value={sessionId} onChange={e => setSession(e.target.value)}>
        {data.sessions.map(s => <option key={s.id} value={s.id}>{s.date} · {s.startTime} · {pick(data.groups.find(g => g.id === s.groupId)?.name)} · {pick(s.title)}</option>)}
      </select>
    </Field>
    {alreadyRan ? <p role="status">{t('Drafts for this run are in the review outbox below.', 'مسودات التشغيل ده موجودة في صندوق المراجعة تحت.')}</p> : sessionId && !hasEvidence && <div role="status">
      <p>{absence
        ? t('No saved absences for this session. In the register, select Absent and save the student’s record.', 'مفيش غياب مسجّل للحصة دي. افتح الكشف، اختار «غائب» للطالب واحفظ التسجيل.')
        : t('Save an attendance record for this session to prepare a summary.', 'سجّل حضور طالب في الحصة دي عشان تجهّز الملخص.')}</p>
      <a className="text-link" href={`#attendance?sessionId=${encodeURIComponent(sessionId)}&from=automations`}>{t('Open this session’s register', 'افتح كشف الحصة دي')}</a>
    </div>}
    <Button disabled={!flow.enabled || action.busy || !hasEvidence || alreadyRan} onClick={() => action.run('automation.run', { workflowId: flow.id, sessionId })}>{t('Run once · demo', 'تشغيل مرة · تجريبي')}</Button>
    <Feedback action={action} />
    <p className="info-note">{isDemo ? t('Scheduling and delivery are unavailable until integrated.', 'الجدولة والإرسال غير متاحين قبل الربط.') : absence ? t('Runs only prepare drafts. An approved absence draft can send the guardian a Telegram alert after you confirm. Scheduling is unavailable.', 'التشغيل يجهّز مسودات فقط. مسودة الغياب المعتمدة يمكنها إرسال تنبيه تليجرام لولي الأمر بعد تأكيدك. الجدولة غير متاحة.') : t('Runs only prepare drafts. Session summaries are not delivered, and scheduling is unavailable.', 'التشغيل يجهّز مسودات فقط. ملخصات الحصص لا تُرسل، والجدولة غير متاحة.')}</p>
  </section>;
}
export function Automations() {
  const { data, t, date, errorText, isDemo } = useWorkspace(), drafts = data.drafts.filter(d => d.kind === 'automation');
  return <><Heading title={t('Automations', 'الأتمتة')} description={t('Configure → run → edit → review → approve. Delivery remains separate.', 'إعداد ← تشغيل ← تعديل ← مراجعة ← اعتماد. الإرسال خطوة مستقلة.')} /><div className="feature-grid two-columns">{data.workflows.map(f => <WorkflowCard key={f.id} flow={f} />)}</div><section className="panel ledger-panel"><h2>{t('Run history', 'سجل التشغيل')}</h2><Table caption={t('Automation runs', 'مرات تشغيل الأتمتة')} headers={[t('Event key', 'مفتاح الحدث'), t('State', 'الحالة'), t('Started / completed', 'البداية / الانتهاء'), t('Result', 'النتيجة')]}>{data.automationRuns.map(r => <tr key={r.id}><td><bdi dir="ltr">{r.eventKey}</bdi></td><td><Status value={r.status} /></td><td>{date(r.startedAt, true)}<small className="cell-detail">{date(r.completedAt, true)}</small></td><td>{r.failure ? errorText(r.failure) : `${r.draftIds.length} ${t('drafts', 'مسودات')}`}</td></tr>)}</Table>{!data.automationRuns.length && <p className="info-note">{t('No runs yet. Activate a workflow and select a recorded session.', 'لم يتم التشغيل بعد. فعّل سير العمل واختار حصة مسجلة.')}</p>}</section><h2 className="subheading">{isDemo ? t('Review outbox · nothing is sent', 'صندوق المراجعة · لم يتم إرسال شيء') : t('Review outbox · sending is a separate, confirmed step', 'صندوق المراجعة · الإرسال خطوة منفصلة بتأكيد')}</h2><div className="feature-grid two-columns">{drafts.map(d => <AutomationDraft key={d.id} draft={d} />)}</div>{!drafts.length && <NoRecords action={t('Record a session first', 'تسجيل الحصة أولاً')} onAction={() => { location.hash = 'attendance'; }} />}</>;
}
export { default as Analytics } from '../components/analytics/OperationalAnalytics';

