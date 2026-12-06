import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, LoaderCircle } from 'lucide-react';
import { api } from '../../data/api';
import { automationErrorText } from '../../data/automationApi';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { chargeBalance, eligible, outstanding } from '../../domain/workspace';
import { attendanceSummary } from '../../domain/reports';
import { StudentForm } from '../../features/Operations';
import { Heading, Status, Table } from '../ui/FeatureUi';
import { Button, Modal } from '../ui/Base';
import { AcademicRiskCard } from './AcademicRiskCard';
import { StudentInsightsCard } from './StudentInsightsCard';

const PAGE_SIZE = 10;
const reviewLabels = {
  provisional: ['Provisional AI grade', 'درجة مبدئية بالذكاء الاصطناعي'],
  needs_review: ['Needs teacher review · unreadable answers', 'تحتاج مراجعة المعلم · إجابات غير مقروءة'],
  unknown: ['Unknown review state', 'حالة مراجعة غير معروفة'],
};
const feedbackLabels = {
  pending: ['Not confirmed yet', 'لم يتأكد بعد'],
  telegram_accepted: ['Sent to the student on Telegram', 'أُرسل للطالب على تليجرام'],
  delivery_unknown: ['Delivery unknown', 'حالة الإرسال غير معروفة'],
  unknown: ['Unknown', 'غير معروف'],
};
const questionLabels = { scored: ['Scored', 'مُصحح'], unanswered: ['Unanswered', 'بدون إجابة'], unreadable: ['Unreadable', 'غير مقروء'], unknown: ['Unknown', 'غير معروف'] };

// Graded Telegram homework (signed-in accounts only), matched to the bot roster by student code.
function TelegramHomework({ student }) {
  const { t, lang, pick, date, errorText, account, refresh } = useWorkspace();
  const [items, setItems] = useState([]), [nextBefore, setNextBefore] = useState(null), [phase, setPhase] = useState('loading'), [error, setError] = useState(null);
  const controller = useRef(null), refreshRef = useRef(refresh), actorId = account?.id;
  refreshRef.current = refresh;
  const load = useCallback(async before => {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setPhase(before ? 'more' : 'loading'); setError(null);
    try {
      const page = await api.studentHomework(student.id, { signal, actorId, limit: PAGE_SIZE, before });
      if (signal.aborted) return;
      setItems(previous => before ? [...previous, ...page.items.filter(item => !previous.some(p => p.id === item.id))] : page.items);
      setNextBefore(page.nextBefore); setPhase('ready');
    } catch (e) {
      if (signal.aborted) return;
      if (e.code === 'AUTH_REQUIRED') refreshRef.current();
      setError({ error: e, before }); setPhase('error');
    }
  }, [student.id, actorId]);
  useEffect(() => { setItems([]); setNextBefore(null); load(); return () => controller.current?.abort(); }, [load]);

  const number = value => new Intl.NumberFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en', { maximumFractionDigits: 2 }).format(value);
  const score = item => item.score === null || item.maxScore === null ? t('Awaiting teacher review', 'في انتظار مراجعة المعلم') : <bdi dir="ltr">{number(item.score)} / {number(item.maxScore)}{item.percentage === null ? '' : ` · ${number(item.percentage)}%`}</bdi>;
  const result = item => item.passed === null ? t('Not decided', 'لم يُحدد') : item.passed ? t('Passed', 'ناجح') : t('Below pass mark', 'أقل من درجة النجاح');
  return <section className="panel feature-card" aria-busy={phase === 'loading' || phase === 'more'}>
    <h2>{t('Assessment results', 'نتائج الاختبارات')}</h2>
    <p>{t('Homework graded by the Telegram bot. AI grades are provisional until a teacher reviews them; they are not final grades.', 'واجبات صححها بوت تليجرام. درجات الذكاء الاصطناعي مبدئية حتى يراجعها المعلم؛ وليست درجات نهائية.')}</p>
    {phase === 'loading' && <p role="status"><LoaderCircle size={15} className="ux-spinner" aria-hidden="true" /> {t('Loading graded homework…', 'جارٍ تحميل الواجبات المصححة…')}</p>}
    {phase !== 'loading' && !error && !items.length && <p role="status">{t('No graded Telegram homework for this student yet. Submissions appear here after the bot grades them.', 'لا توجد واجبات مصححة على تليجرام لهذا الطالب بعد. التسليمات تظهر هنا بعد تصحيح البوت لها.')}</p>}
    {items.length > 0 && <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{items.map(item => <li key={item.id} style={{ borderBlockEnd: '1px solid var(--border)', paddingBlockEnd: '16px' }}>
      <div className="section-heading"><h3><bdi dir="ltr">{item.assignmentCode || t('Homework', 'واجب')}</bdi></h3><span className="record-status" data-status={item.status === 'needs_review' ? 'failed' : undefined}>{pick(reviewLabels[item.status] || reviewLabels.unknown)}</span></div>
      <dl className="profile-facts">{[
        [t('Score', 'الدرجة'), score(item)],
        [t('Result', 'النتيجة'), result(item)],
        [t('Graded', 'تاريخ التصحيح'), item.gradedAt ? date(item.gradedAt, true) : '—'],
        [t('Feedback to student', 'الملاحظات للطالب'), pick(feedbackLabels[item.feedbackDelivery] || feedbackLabels.unknown)],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {item.feedbackAr && <p dir="rtl" lang="ar">{item.feedbackAr}</p>}
      {item.questions.length > 0 && <details><summary>{t('Extracted answers', 'الإجابات المستخرجة')} (<bdi>{item.questions.length}</bdi>)</summary><ol className="stack" style={{ paddingInlineStart: '20px', margin: 0 }}>{item.questions.map((q, index) => <li key={`${q.questionId}-${index}`}>
        <strong>{t('Question', 'السؤال')} <bdi dir="ltr">{q.questionId}</bdi></strong> · <bdi dir="ltr">{q.earnedScore === null ? '—' : number(q.earnedScore)} / {q.maxScore === null ? '—' : number(q.maxScore)}</bdi> · {pick(questionLabels[q.status] || questionLabels.unknown)}
        {q.studentAnswer && <p>{t('Answer read from the photo:', 'الإجابة المقروءة من الصورة:')} <bdi dir="auto">{q.studentAnswer}</bdi></p>}
        {q.explanationAr && <p dir="rtl" lang="ar">{q.explanationAr}</p>}
      </li>)}</ol></details>}
      {item.model && <small>{t('AI-assisted grading', 'تصحيح بمساعدة الذكاء الاصطناعي')}</small>}
    </li>)}</ol>}
    {error && <div role="alert" className="form-error">{automationErrorText(error.error, lang) ?? errorText(error.error)} <Button variant="secondary" onClick={() => load(error.before)}>{t('Retry', 'إعادة المحاولة')}</Button></div>}
    {nextBefore && !error && <Button variant="secondary" disabled={phase === 'more'} onClick={() => load(nextBefore)}>{phase === 'more' ? <><LoaderCircle size={15} className="ux-spinner" aria-hidden="true" />{t('Loading…', 'جارٍ التحميل…')}</> : t('Load more', 'عرض المزيد')}</Button>}
  </section>;
}

function AssessmentResults({ student }) {
  const { t, isDemo, account } = useWorkspace();
  // The demo stays fully client-side: no graded homework is fetched.
  if (!isDemo) return <TelegramHomework key={JSON.stringify([account?.id, student.id, student.code])} student={student} />;
  return <section className="panel feature-card"><h2>{t('Assessment results','نتائج الاختبارات')}</h2><p>{t('No approved student-linked grades are available. Essay demo suggestions are not final grades.','لا توجد درجات معتمدة مرتبطة بالطالب. اقتراحات تجربة المقالي ليست درجات نهائية.')}</p></section>;
}

export function StudentProfile({ student }) {
  const { data, t, pick, date, money, can, grade } = useWorkspace(), [edit, setEdit] = useState(false);
  const enrollments = data.enrollments.filter(e => e.studentId === student.id);
  const sessions = data.sessions.filter(s => eligible(data, student.id, s));
  const records = data.attendance.filter(a => a.studentId === student.id), summary = attendanceSummary(records);
  const payments = data.payments.filter(p => p.studentId === student.id), charges = data.charges.filter(c => c.studentId === student.id);
  const rawGrades = student.grade ? [student.grade] : [...new Set(enrollments.map(e => data.groups.find(g => g.id === e.groupId)?.grade).filter(Boolean))];
  const displayGrade = rawGrades.length ? rawGrades.map(g => grade(g)).join(' / ') : t('Not provided', 'غير مضاف');
  return <><a className="text-link profile-back" href="#students"><ArrowLeft size={16} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineEnd: '6px' }} />{t('Student directory', 'دليل الطلاب')}</a><Heading title={pick(student.name)} description={student.code}>{can('roster.write') && <Button onClick={()=>setEdit(true)}>{t('Edit profile','تعديل الملف')}</Button>}</Heading>
    <section className="panel feature-card"><Status value={student.status}/><dl className="profile-facts">{[[t('Phone','التليفون'),student.phone],[t('Guardian','ولي الأمر'),student.guardianName],[t('Guardian phone','تليفون ولي الأمر'),student.guardianPhone],[t('Grade','الصف'),displayGrade]].map(([label,value])=><div key={label}><dt>{label}</dt><dd><bdi>{value || t('Not provided','غير مضاف')}</bdi></dd></div>)}</dl><p className="profile-notes">{student.notes || t('No notes saved.','لا توجد ملاحظات محفوظة.')}</p></section>
    <div className="stats-grid profile-stats"><section className="stat-card"><span>{t('Attendance','الحضور')}</span><strong className="stat-value">{summary.rate === null ? '—' : `${summary.rate}%`}</strong><p>{summary.present} / {summary.denominator} · {t('Excused excluded','باستثناء بعذر')}</p></section><section className="stat-card"><span>{t('Absence','الغياب')}</span><strong className="stat-value">{summary.absent}</strong><p>{t('Saved records only','السجلات المحفوظة فقط')}</p></section>{can('payments') && <a className="stat-card metric-link" href={`#payments?studentId=${student.id}`}><span>{t('Outstanding','المتبقي')}</span><strong className="stat-value">{money(outstanding(data,student.id))}</strong><p>{t('Open financial records','فتح السجلات المالية')} <ArrowUpRight size={13} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></p></a>}</div>
    <AcademicRiskCard student={student} summary={summary} />
    <StudentInsightsCard student={student} summary={summary} />
    <section className="panel feature-card"><h2>{t('Enrollments','الاشتراكات')}</h2>{enrollments.length ? enrollments.map(e=><a className="session-link" key={e.id} href={`#students?groupId=${e.groupId}&status=all`}>{pick(data.groups.find(g=>g.id===e.groupId)?.name)} · {date(e.startDate)} — {e.endDate ? date(e.endDate) : t('Open-ended','مفتوح')}</a>) : <p>{t('No enrollments','لا توجد اشتراكات')}</p>}</section>

    <section className="panel ledger-panel"><h2>{t('Attendance history','سجل الحضور')}</h2><Table caption={t('Student sessions','حصص الطالب')} headers={[t('Session','الحصة'),t('Date','التاريخ'),t('Status','الحالة')]}>{sessions.map(s=><tr key={s.id}><td><a className="text-link" href={`#attendance?sessionId=${s.id}`}>{pick(s.title)}</a></td><td>{date(s.date)} · {s.startTime}</td><td><Status value={records.find(a=>a.sessionId===s.id)?.status || 'unrecorded'}/></td></tr>)}</Table></section>
    {can('payments') && <><section className="panel ledger-panel"><h2>{t('Charges','الرسوم')}</h2><Table caption={t('Student charges','رسوم الطالب')} headers={[t('Description','الوصف'),t('Due date','الاستحقاق'),t('Outstanding','المتبقي')]}>{charges.map(c=><tr key={c.id}><td><a className="text-link" href={`#payments?studentId=${student.id}`}>{pick(c.description)}</a></td><td>{date(c.dueDate)}</td><td>{money(chargeBalance(data,c))}</td></tr>)}</Table></section><section className="panel ledger-panel"><h2>{t('Payments','التحصيلات')}</h2><Table caption={t('Student receipts','إيصالات الطالب')} headers={[t('Reference','المرجع'),t('Date','التاريخ'),t('Original amount','المبلغ الأصلي')]}>{payments.map(p=><tr key={p.id}><td><a className="text-link" href={`#payments?studentId=${student.id}`}><bdi>{p.reference}</bdi></a></td><td>{date(p.createdAt,true)}</td><td>{money(p.amountMinor)}</td></tr>)}</Table></section></>}
    <AssessmentResults student={student} />
    <Modal open={edit} onClose={()=>setEdit(false)} title={t('Edit student','تعديل بيانات الطالب')} description={t('Details stay linked to the same student record.','البيانات تظل مرتبطة بنفس سجل الطالب.')}><StudentForm student={student} onDone={()=>setEdit(false)}/></Modal>
  </>;
}
