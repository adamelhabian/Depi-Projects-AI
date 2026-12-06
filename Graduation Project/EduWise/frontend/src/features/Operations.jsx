import { countedRecords } from '../locales/i18n';
import { useState, useSyncExternalStore } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Plus, Download, UsersRound } from 'lucide-react';
import { useAction, useWorkspace } from '../data/WorkspaceProvider';
import { attendanceInputs, riskEvaluations } from '../data/riskApi';
import { calendarDate, chargeBalance, eligible, outstanding } from '../domain/workspace';
import { Button, Modal, cn, Field, Feedback, Heading, NoRecords, Status, Submit, Table, SearchField, AnimatedSegmented, InteractiveItem } from '../components/ui';
import { exportStudentCsv } from '../utils/exports';
import { attendanceSummary } from '../domain/reports';
import { StudentProfile } from '../components/workspace';

function Confirmation({ open, onClose, title, children }) {
  const { t } = useWorkspace();
  return <AlertDialog.Root open={open} onOpenChange={v => { if (!v) onClose(); }}><AlertDialog.Portal><AlertDialog.Backdrop className="modal-backdrop" /><AlertDialog.Popup className="modal-panel"><AlertDialog.Title className="modal-title">{title}</AlertDialog.Title><AlertDialog.Description className="info-note">{t('The original record and its history will be retained. This action is audited.', 'السجل الأصلي وتاريخه هيفضلوا محفوظين. العملية بتتسجل للمراجعة.')}</AlertDialog.Description>{children}<AlertDialog.Close className="btn btn-secondary">{t('Cancel', 'إلغاء')}</AlertDialog.Close></AlertDialog.Popup></AlertDialog.Portal></AlertDialog.Root>;
}
export function StudentForm({ student, onDone }) {
  const { t, grade } = useWorkspace(), action = useAction();
  const [form, setForm] = useState({ studentId: student?.id, code: student?.code || '', nameEn: student?.name[0] || '', nameAr: student?.name[1] || '', phone: student?.phone || '', guardianName: student?.guardianName || '', guardianPhone: student?.guardianPhone || '', grade: student?.grade || '', notes: student?.notes || '' });
  const input = (key, label, props = {}) => <Field label={label}><input required={['code','nameEn','nameAr'].includes(key)} maxLength={key === 'code' ? 40 : 100} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} {...props} /></Field>;
  return <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('student.save', form, onDone); }}>
    {input('code', t('Student code · unique in center', 'كود الطالب · فريد داخل المركز'), { dir: 'ltr' })}
    {input('nameEn', t('English name', 'الاسم بالإنجليزية'), { dir: 'ltr' })}{input('nameAr', t('Arabic name', 'الاسم بالعربية'), { dir: 'rtl' })}
    {input('phone', t('Phone · optional', 'التليفون · اختياري'), { dir: 'ltr', type: 'tel' })}{input('guardianName', t('Guardian name · optional','اسم ولي الأمر · اختياري'))}{input('guardianPhone',t('Guardian phone · optional','تليفون ولي الأمر · اختياري'),{dir:'ltr',type:'tel'})}
    <small>{t('For Telegram alerts on a saved phone, open @EduWiseBot once from that Telegram account and share the phone number (or send /link + phone).', 'لاستلام تنبيهات تليجرام على الرقم المسجل، افتح @EduWiseBot مرة واحدة من حساب تليجرام وشارك رقم الهاتف (أو أرسل ‎/link مع الرقم).')}</small>
    <Field label={t('Grade · optional', 'الصف · اختياري')}><select value={form.grade} onChange={e => setForm({ ...form, grade: e.target.value })}><option value="">{t('Not specified', 'غير محدد')}</option><option value="12">{grade('12')}</option><option value="11">{grade('11')}</option></select></Field>
    <Field label={t('Notes · optional','ملاحظات · اختياري')}><textarea className="resize-none" maxLength={2000} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></Field><Feedback action={action} /><Submit action={action} />
  </form>;
}
function EnrollmentForm({ student }) {
  const { data, t, pick, date, dateRangeError } = useWorkspace(), action = useAction();
  const [groupId, setGroup] = useState(data.groups.find(g => g.status === 'active')?.id || ''), [startDate, setStart] = useState(calendarDate()), [endDate, setEnd] = useState('');
  const dateError = endDate ? dateRangeError(startDate, endDate) : null;
  return <div className="stack"><h3>{t('Enrollment history', 'تاريخ الاشتراكات')}</h3>{data.enrollments.filter(e => e.studentId === student.id).map(e => <p key={e.id}>{pick(data.groups.find(g => g.id === e.groupId)?.name)} · {date(e.startDate)} — {e.endDate ? date(e.endDate) : t('Open-ended', 'مفتوح')}</p>)}
    <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); if (dateError) return; action.run('enrollment.save', { studentId: student.id, groupId, startDate, endDate }); }}>
      <Field label={t('Additional group', 'مجموعة إضافية')}><select required value={groupId} onChange={e => setGroup(e.target.value)}>{data.groups.filter(g => g.status === 'active').map(g => <option key={g.id} value={g.id}>{pick(g.name)}</option>)}</select></Field>
      <Field label={t('Start date', 'تاريخ البداية')}><input type="date" required value={startDate} onChange={e => setStart(e.target.value)} /></Field>
      <Field label={t('End date · optional', 'تاريخ النهاية · اختياري')}><input type="date" value={endDate} onChange={e => setEnd(e.target.value)} /></Field>
      {dateError && <p role="alert" className="form-error">{dateError}</p>}
      <Feedback action={action} /><Submit action={action} disabled={Boolean(dateError)}>{t('Add enrollment', 'إضافة اشتراك')}</Submit>
    </form><p className="info-note">{t('Enrollment defines session eligibility. A payment is not an enrollment; outstanding fees do not automatically block attendance.', 'الاشتراك يحدد أهلية حضور الحصص. التحصيل مش اشتراك، والمتأخرات لا تمنع الحضور تلقائياً.')}</p>
  </div>;
}
function GroupForm({ onDone }) {
  const { t, grade } = useWorkspace(), action = useAction(); const [form, setForm] = useState({ nameEn: '', nameAr: '', subject: 'physics', grade: '12' });
  return <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('group.save', form, onDone); }}>
    <Field label={t('English name', 'الاسم بالإنجليزية')}><input required value={form.nameEn} onChange={e => setForm({ ...form, nameEn: e.target.value })} /></Field>
    <Field label={t('Arabic name', 'الاسم بالعربية')}><input required value={form.nameAr} onChange={e => setForm({ ...form, nameAr: e.target.value })} /></Field>
    <Field label={t('Subject', 'المادة')}><input required value={form.subject} onChange={e => setForm({ ...form, subject: e.target.value })} /></Field>
    <Field label={t('Grade', 'الصف')}><select value={form.grade} onChange={e => setForm({ ...form, grade: e.target.value })}><option value="12">{grade('12')}</option><option value="11">{grade('11')}</option></select></Field>
    <Feedback action={action} /><Submit action={action} />
  </form>;
}
const badgeTones = { safe: ['rgba(16, 185, 129, 0.12)', '#047857'], watch: ['rgba(245, 158, 11, 0.14)', '#b45309'], risk: ['rgba(239, 68, 68, 0.12)', '#b91c1c'] };
function Badge({ tone, title, children }) {
  const [backgroundColor, color] = badgeTones[tone];
  return <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600, backgroundColor, color }}>{children}</span>;
}
const modelLevels = { low: ['safe', 'Low', 'منخفض'], moderate: ['watch', 'Watch', 'متابعة'], high: ['risk', 'High', 'مرتفع'] };
// The list never calls the model (one request per row would be costly). It shows the
// result a student profile fetched in this tab while the attendance behind it is
// unchanged, and otherwise the attendance rule, named as such. The demo keeps its badge.
function RiskBadges({ studentId, evidence }) {
  const { t, isDemo, account } = useWorkspace();
  useSyncExternalStore(riskEvaluations.subscribe, riskEvaluations.version);
  const flagged = evidence.rate < 60 || evidence.absent >= 3;
  if (isDemo) return <Badge tone={flagged ? 'risk' : 'safe'}>{flagged ? t('Attendance risk', 'خطر بسبب الغياب') : t('Attendance OK', 'الحضور منتظم')}</Badge>;
  const saved = riskEvaluations.get(account?.id, studentId);
  const evaluation = saved?.inputs === attendanceInputs(evidence) ? saved.evaluation : null;
  const [tone, en, ar] = modelLevels[evaluation?.level] ?? [];
  return <>
    {tone && <Badge tone={tone} title={t('Result of the trained risk model, from saved attendance only.', 'نتيجة نموذج المخاطر المدرّب، من الحضور المحفوظ فقط.')}>
      {t('AI', 'ذكاء اصطناعي')} <bdi dir="ltr">{Math.round(evaluation.probability * 100)}%</bdi> · {t(en, ar)}
    </Badge>}
    {(flagged || !tone) && <Badge tone={flagged ? 'risk' : 'safe'} title={t('Attendance rule: under 60% or 3+ recorded absences. Open the profile for the AI evaluation.', 'قاعدة الحضور: أقل من 60% أو 3 غيابات مسجلة فأكثر. افتح ملف الطالب لتقييم الذكاء الاصطناعي.')}>
      {flagged ? t('Attendance risk', 'خطر بسبب الغياب') : t('Attendance OK', 'الحضور منتظم')}
    </Badge>}
  </>;
}
export function Students() {
  const { data, t, pick, can, money } = useWorkspace();
  const params = new URLSearchParams(location.hash.split('?')[1]);
  const [query, setQuery] = useState(params.get('q') || ''), [status, setStatus] = useState(params.get('status') === 'all' ? '' : 'active'), [group, setGroup] = useState(params.get('groupId') || ''), [tab, setTab] = useState('students');
  const [modal, setModal] = useState(null), [archive, setArchive] = useState(null), [reason, setReason] = useState(''); const archiveAction = useAction();
  const rows = data.students.filter(s => (!status || s.status === status) && (!query || [s.code, ...s.name, s.phone].join(' ').toLowerCase().includes(query.toLowerCase())) && (!group || data.enrollments.some(e => e.studentId === s.id && e.groupId === group)));
  const reset = () => { setQuery(''); setStatus(''); setGroup(''); };
  const profile = data.students.find(s => s.id === params.get('studentId'));
  if (profile) return <StudentProfile student={profile} />;
  return <><Heading title={t('Students & groups', 'الطلاب والمجموعات')} description={t('One profile. Multiple enrollments. History that stays.', 'ملف واحد، اشتراكات متعددة، وتاريخ محفوظ.')}>
    <Button variant="secondary" onClick={() => exportStudentCsv(rows, data, { pick, money, t })}><Download size={16} />{t('CSV', 'تصدير CSV')}</Button>
    {can('roster.write') && <Button onClick={() => setModal({ type: tab === 'students' ? 'add' : 'group' })}><Plus size={16} />{tab === 'students' ? t('Add student', 'إضافة طالب') : t('Add group', 'إضافة مجموعة')}</Button>}</Heading>
    <AnimatedSegmented layoutId="students-tab" ariaLabel={t('Directory section', 'قسم الدليل')} selected={tab} onChange={setTab} items={[['students', t('Students', 'الطلاب')], ['groups', t('Groups', 'المجموعات')]]} />
    {tab === 'students' ? <section className="panel"><div className="filter-bar"><SearchField label={t('Search name, code or phone', 'بحث بالاسم أو الكود أو التليفون')} value={query} onChange={setQuery} placeholder={t('Name, code, or phone…', 'الاسم أو الكود أو الهاتف…')} /><Field label={t('Status', 'الحالة')}><select value={status} onChange={e => setStatus(e.target.value)}><option value="">{t('All', 'الكل')}</option><option value="active">{t('Active', 'نشط')}</option><option value="archived">{t('Archived', 'مؤرشف')}</option></select></Field><Field label={t('Group · any enrollment', 'المجموعة · أي اشتراك')}><select value={group} onChange={e => setGroup(e.target.value)}><option value="">{t('All groups', 'كل المجموعات')}</option>{data.groups.map(g => <option key={g.id} value={g.id}>{pick(g.name)}</option>)}</select></Field></div>
      <Table caption={t('Student directory', 'دليل الطلاب')} headers={[t('Student', 'الطالب'), t('Groups', 'المجموعات'), t('Attendance & Retention', 'الحضور والمتابعة'), t('Status', 'الحالة'), ...(can('payments') ? [t('Outstanding', 'المتبقي')] : []), t('Actions', 'إجراءات')]}>{rows.map(s => {
        const evidence = attendanceSummary(data.attendance.filter(a => a.studentId === s.id));
        return <tr key={s.id}>
          <td><a className="text-link student-profile-link" href={`#students?studentId=${s.id}&status=all`}><strong><bdi>{pick(s.name)}</bdi></strong></a><small className="cell-detail"><bdi dir="ltr">{s.code}</bdi>{s.phone && <> · <bdi dir="ltr">{s.phone}</bdi></>}</small></td>
          <td>{data.enrollments.filter(e => e.studentId === s.id).map(e => <span key={e.id} className="cell-detail">{pick(data.groups.find(g => g.id === e.groupId)?.name)}</span>)}</td>
          <td>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="bar-badge attendance-badge">{evidence.rate === null ? t('No attendance evidence', 'لا توجد بيانات حضور') : `${evidence.rate}% ${t('attendance', 'حضور')}`}</span>
              {evidence.absent > 0 && <span className="record-status">{countedRecords(evidence.absent, 'absence', t('en', 'ar'))}</span>}
              {evidence.rate !== null && <RiskBadges studentId={s.id} evidence={evidence} />}
            </div>
          </td>
          <td><Status value={s.status} /></td>
          {can('payments') && <td>{money(outstanding(data, s.id))}</td>}
          <td>{can('roster.write') ? <div className="row-actions"><Button variant="ghost" onClick={() => setModal({ type: 'edit', student: s })}>{t('Edit', 'تعديل')}</Button><Button variant="ghost" disabled={s.status !== 'active'} onClick={() => setModal({ type: 'enroll', student: s })}>{t('Enroll', 'اشتراك')}</Button>{s.status === 'active' && <Button variant="ghost" className="btn-archive" onClick={() => { setReason(''); setArchive({ type: 'student', id: s.id }); archiveAction.clear(); }}>{t('Archive', 'أرشفة')}</Button>}</div> : <a className="text-link" href={`#students?studentId=${s.id}&status=all`}>{t('View profile','عرض الملف')}</a>}</td>
        </tr>;
      })}</Table>{!rows.length && <NoRecords filtered={Boolean(query || status || group)} onAction={reset} />}
    </section> : <div className="feature-grid">{data.groups.map(g => <InteractiveItem className="panel feature-card" key={g.id}><UsersRound size={24} /><h2>{pick(g.name)}</h2><Status value={g.status} /><p>{data.enrollments.filter(e => e.groupId === g.id && !e.endDate).length} {t('open enrollments', 'اشتراكات مفتوحة')}</p><Button variant="secondary" onClick={() => { setGroup(g.id); setTab('students'); }}>{t('View students', 'عرض الطلاب')}</Button>{can('roster.write') && g.status === 'active' && <Button variant="ghost" className="btn-archive" onClick={() => { setReason(''); setArchive({ type: 'group', id: g.id }); archiveAction.clear(); }}>{t('Archive group', 'أرشفة المجموعة')}</Button>}</InteractiveItem>)}</div>}
    <Modal open={Boolean(modal)} onClose={() => setModal(null)} title={modal?.type === 'enroll' ? t('Group enrollment', 'اشتراك في مجموعة') : modal?.type === 'group' ? t('New group', 'مجموعة جديدة') : t('Student profile', 'ملف الطالب')} description={t('Stable records stay linked to their history.', 'السجلات ثابتة ومربوطة بتاريخها.')}>
      {modal && (modal.type === 'enroll' ? <EnrollmentForm student={modal.student} /> : modal.type === 'group' ? <GroupForm onDone={() => setModal(null)} /> : <StudentForm student={modal.student} onDone={() => setModal(null)} />)}
    </Modal>
    <Confirmation open={Boolean(archive)} onClose={() => setArchive(null)} title={t('Archive record?', 'أرشفة السجل؟')}><form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); archiveAction.run(`${archive.type}.archive`, { [archive.type === 'student' ? 'studentId' : 'groupId']: archive.id, reason }, () => setArchive(null)); }}><Field label={t('Reason', 'السبب')}><textarea className="resize-none" required maxLength={400} value={reason} onChange={e => setReason(e.target.value)} /></Field><Feedback action={archiveAction} /><Submit action={archiveAction}>{t('Confirm archive', 'تأكيد الأرشفة')}</Submit></form></Confirmation>
  </>;
}
function SessionForm({ onDone }) {
  const { data, t, pick } = useWorkspace(), action = useAction(); const [form, setForm] = useState({ groupId: data.groups.find(g => g.status === 'active')?.id || '', date: calendarDate(), startTime: '18:00', title: '' });
  const change = key => e => setForm({ ...form, [key]: e.target.value });
  return <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('session.save', form, onDone); }}><Field label={t('Group', 'المجموعة')}><select required value={form.groupId} onChange={change('groupId')}>{data.groups.filter(g => g.status === 'active').map(g => <option key={g.id} value={g.id}>{pick(g.name)}</option>)}</select></Field><Field label={t('Session title', 'عنوان الحصة')}><input required maxLength={200} value={form.title} onChange={change('title')} /></Field><Field label={t('Date · Africa/Cairo', 'التاريخ · توقيت القاهرة')}><input type="date" required value={form.date} onChange={change('date')} /></Field><Field label={t('Start time · Africa/Cairo', 'وقت البداية · توقيت القاهرة')}><input type="time" required value={form.startTime} onChange={change('startTime')} /></Field><Feedback action={action} /><Submit action={action} /></form>;
}
const attendanceOptions = [['present', 'Present', 'حاضر'], ['late', 'Late', 'متأخر'], ['absent', 'Absent', 'غائب'], ['excused', 'Excused', 'بعذر']];
function AttendanceRow({ student, session }) {
  const { data, t, date, pick, employee } = useWorkspace(); const action = useAction();
  const record = data.attendance.find(a => a.studentId === student.id && a.sessionId === session.id);
  const [editedStatus, setStatus] = useState(''), [reason, setReason] = useState('');
  const status = editedStatus || record?.status || 'present';
  return <tr><td><bdi>{pick(student.name)}</bdi><small className="cell-detail"><bdi dir="ltr">{student.code}</bdi></small></td><td><Status value={record?.status || 'unrecorded'} />{record && <small className="cell-detail">{date(record.updatedAt, true)} · <bdi>{employee(record.actorId)}</bdi></small>}</td><td>{!record ? <div className="attendance-pills">
    {attendanceOptions.map(([id, en, ar]) => <Button key={id} variant="secondary" disabled={action.busy} onClick={() => action.run('attendance.record', { studentId: student.id, sessionId: session.id, status: id })}>{t(en, ar)}</Button>)}
    <Feedback action={action} />
  </div> : <form noValidate className="attendance-form" onSubmit={e => { e.preventDefault(); action.run('attendance.record', { studentId: student.id, sessionId: session.id, status, ...(record ? { reason, expectedUpdatedAt: record.updatedAt } : {}) }); }}><Field label={t('Attendance state', 'حالة الحضور')}><select value={status} onChange={e => setStatus(e.target.value)}>{attendanceOptions.map(([id, en, ar]) => <option key={id} value={id}>{t(en, ar)}</option>)}</select></Field>{record && <Field label={t('Correction reason', 'سبب التصحيح')}><input required maxLength={400} value={reason} onChange={e => setReason(e.target.value)} /></Field>}<Submit action={action}>{record ? t('Correct', 'تصحيح') : t('Record', 'تسجيل')}</Submit><Feedback action={action} /></form>}{record?.history.length > 0 && <details><summary>{t('Correction history', 'تاريخ التصحيحات')}</summary>{record.history.map((h, i) => <p key={i}><Status value={h.status} /> · {date(h.updatedAt, true)} · {employee(h.actorId)}</p>)}<p>{record.reason}</p></details>}</td></tr>;
}
export function Attendance() {
  const { data, t, pick, date, execute, refresh, errorText } = useWorkspace();
  const [bulkBusy, setBulkBusy] = useState(false), [bulkError, setBulkError] = useState(null);
  const requested = new URLSearchParams(location.hash.split('?')[1]).get('sessionId');
  const initial = data.sessions.find(s => s.id === requested) || data.sessions.find(s => s.date === calendarDate());
  const [day, setDay] = useState(initial?.date || calendarDate()), [selected, setSelected] = useState(initial?.id || ''), [query, setQuery] = useState(''), [adding, setAdding] = useState(false);
  const sessions = data.sessions.filter(s => s.date === day), session = sessions.find(s => s.id === selected) || sessions[0];
  const people = session ? data.students.filter(s => eligible(data, s.id, session) && (s.status === 'active' || data.attendance.some(a => a.studentId === s.id && a.sessionId === session.id)) && [s.code, ...s.name].join(' ').toLowerCase().includes(query.toLowerCase())) : [];
  const unmarked = session ? data.students.filter(student => student.status === 'active' && eligible(data, student.id, session)
    && !data.attendance.some(row => row.sessionId === session.id && row.studentId === student.id)) : [];
  async function markAllPresent() {
    if (bulkBusy || !session) return;
    setBulkBusy(true); setBulkError(null);
    let revision = data.revision;
    try {
      for (const student of unmarked) {
        const result = await execute('attendance.record', { studentId: student.id, sessionId: session.id, status: 'present' }, crypto.randomUUID(), revision);
        revision = result.data.revision;
      }
    } catch (error) { setBulkError(errorText(error)); await refresh(); }
    finally { setBulkBusy(false); }
  }
  return <><Heading title={t('Sessions & attendance', 'الحصص والحضور')} description={t('One student × one session. Unrecorded never means absent.', 'طالب × حصة. غير المسجل لا يعني غائباً.')}><Button onClick={() => setAdding(true)}><Plus size={16} />{t('Add session', 'إضافة حصة')}</Button></Heading><section className="panel"><div className="filter-bar"><Field label={t('Session date · Cairo', 'تاريخ الحصة · القاهرة')}><input type="date" value={day} onChange={e => { setDay(e.target.value); setSelected(''); }} /></Field><Field label={t('Session', 'الحصة')}><select value={session?.id || ''} onChange={e => setSelected(e.target.value)}>{!sessions.length && <option value="">{t('No sessions', 'لا توجد حصص')}</option>}{sessions.map(s => <option key={s.id} value={s.id}>{s.startTime} · {pick(data.groups.find(g => g.id === s.groupId)?.name)} · {pick(s.title)}</option>)}</select></Field><SearchField label={t('Find student or code', 'البحث عن طالب')} value={query} onChange={setQuery} placeholder={t('Name or code…', 'الاسم أو الكود…')} /></div>{session && <p className="info-note">{date(session.date)} · <bdi>{session.startTime}</bdi> · {people.length} {t('eligible students in this view', 'طلاب مؤهلين في هذا العرض')}</p>}{session && <Button variant="secondary" disabled={bulkBusy || !unmarked.length} onClick={markAllPresent}>{t('Mark all unrecorded present','تسجيل حضور جميع الطلاب غير المسجّلين')} ({unmarked.length})</Button>}
    {bulkError && <p role="alert">{bulkError}</p>}<Table caption={t('Session attendance', 'حضور الحصة')} headers={[t('Student', 'الطالب'), t('Recorded state', 'الحالة المسجلة'), t('Record / correct', 'تسجيل / تصحيح')]}>{people.map(s => <AttendanceRow key={`${session.id}/${s.id}`} student={s} session={session} />)}</Table>{!people.length && <NoRecords action={t('Add a session', 'إضافة حصة')} onAction={() => setAdding(true)} />}</section><Modal open={adding} onClose={() => setAdding(false)} title={t('Create session', 'إنشاء حصة')} description={t('Separate sessions on one day have separate registers.', 'لكل حصة في نفس اليوم كشف حضور مستقل.')}><SessionForm onDone={result => { const added = result.data.sessions.at(-1); setDay(added.date); setSelected(added.id); setAdding(false); }} /></Modal></>;
}
function ChargeForm({ onDone }) {
  const { data, t, pick } = useWorkspace(), action = useAction();
  const [form, setForm] = useState({ studentId: data.students[0]?.id || '', amount: '', discount: '0', discountReason: '', dueDate: calendarDate(), description: '' });
  const change = key => e => setForm({ ...form, [key]: e.target.value });
  return <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('charge.create', form, onDone); }}><Field label={t('Student', 'الطالب')}><select required value={form.studentId} onChange={change('studentId')}>{data.students.map(s => <option key={s.id} value={s.id}>{pick(s.name)} · {s.code}</option>)}</select></Field>{[['description', 'Charge description', 'وصف الرسوم'], ['amount', 'Charge · EGP', 'الرسوم · جنيه'], ['discount', 'Discount · EGP', 'الخصم · جنيه'], ['discountReason', 'Discount reason', 'سبب الخصم']].map(([key, en, ar]) => <Field label={t(en, ar)} key={key}><input required={key !== 'discountReason' || Number(form.discount) > 0} inputMode={key === 'amount' || key === 'discount' ? 'decimal' : undefined} value={form[key]} onChange={change(key)} /></Field>)}<Field label={t('Due date', 'تاريخ الاستحقاق')}><input type="date" required value={form.dueDate} onChange={change('dueDate')} /></Field><Feedback action={action} /><Submit action={action}>{t('Create charge', 'إنشاء رسوم')}</Submit></form>;
}
function PaymentForm({ charge, onDone }) {
  const { data, t, money, paymentMethod } = useWorkspace(), action = useAction();
  const [amount, setAmount] = useState((chargeBalance(data, charge) / 100).toFixed(2)), [reference, setReference] = useState(''), [method, setMethod] = useState('cash');
  return <form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('payment.record', { studentId: charge.studentId, chargeId: charge.id, amount, reference, method }, onDone); }}><p className="info-note">{t('Remaining on this charge:', 'المتبقي على الرسوم:')} {money(chargeBalance(data, charge))}</p><Field label={t('Payment amount · EGP (partial allowed)', 'مبلغ التحصيل · جنيه (يسمح بالجزئي)')}><input required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></Field><Field label={t('Payment reference · unique in center', 'مرجع التحصيل · فريد داخل المركز')}><input required dir="ltr" maxLength={80} value={reference} onChange={e => setReference(e.target.value)} /></Field><Field label={t('Method', 'الطريقة')}><select value={method} onChange={e => setMethod(e.target.value)}><option value="cash">{paymentMethod('cash')}</option><option value="transfer">{paymentMethod('transfer')}</option><option value="card">{paymentMethod('card')}</option></select></Field><Feedback action={action} /><Submit action={action}>{t('Record payment', 'تسجيل تحصيل')}</Submit></form>;
}
export function Payments() {
  const { data, isDemo, t, pick, money, date, paymentMethod, employee, dateRangeError } = useWorkspace();
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [receipt, setReceipt] = useState(null);
  const [filter, setFilter] = useState(new URLSearchParams(location.hash.split('?')[1]).get('outstanding') ? 'due' : 'all'), [studentId, setStudent] = useState(new URLSearchParams(location.hash.split('?')[1]).get('studentId') || ''), [modal, setModal] = useState(null), [adjust, setAdjust] = useState(null), [type, setType] = useState('refund'), [amount, setAmount] = useState(''), [reason, setReason] = useState('');
  const dateError = dateRangeError(from, to);
  const isValid = !dateError;
  const inPeriod = event => {
    if (!isValid) return false;
    const day = calendarDate(new Date(event.createdAt));
    return (!from || day >= from) && (!to || day <= to);
  };
  const periodReceipts = isValid ? data.payments.filter(p => (!studentId || p.studentId === studentId) && inPeriod(p)) : [];
  const periodAdjustments = isValid ? data.adjustments.filter(a => inPeriod(a) && (!studentId || data.payments.find(p=>p.id===a.paymentId)?.studentId === studentId)) : [];
  const net = isValid ? periodReceipts.reduce((n,p)=>n+p.amountMinor,0) - periodAdjustments.reduce((n,a)=>n+a.amountMinor,0) : 0;
  const adjustment = useAction(); const charges = data.charges.filter(c => (!studentId || c.studentId === studentId) && (filter !== 'due' || chargeBalance(data, c) > 0));
  return <><Heading title={t('Charges & collections', 'الرسوم والتحصيلات')} description={t('Exact EGP balances. Partial payments. No erased receipts.', 'أرصدة دقيقة بالجنيه، تحصيل جزئي، وإيصالات محفوظة.')}><Button onClick={() => setModal('charge')}><Plus size={16} />{t('Create charge', 'إنشاء رسوم')}</Button></Heading><InteractiveItem className="financial-summary panel"><span>{t('Outstanding balance', 'إجمالي المتبقي')}</span><strong>{money(outstanding(data))}</strong><small>{t('Charges − discounts − net allocated receipts. Includes archived students.', 'الرسوم − الخصومات − صافي الإيصالات المخصصة. يشمل الطلاب المؤرشفين.')}</small></InteractiveItem><section className="panel"><div className="filter-bar"><Field label={t('Balance filter', 'فلتر الرصيد')}><select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">{t('All charges', 'كل الرسوم')}</option><option value="due">{t('Outstanding only', 'المتبقي فقط')}</option></select></Field><Field label={t('Student', 'الطالب')}><select value={studentId} onChange={e => setStudent(e.target.value)}><option value="">{t('All students', 'كل الطلاب')}</option>{data.students.map(s => <option key={s.id} value={s.id}>{pick(s.name)} · {s.code}</option>)}</select></Field></div><Table caption={t('Charges', 'الرسوم')} headers={[t('Student / charge', 'الطالب / الرسوم'), t('Gross', 'الإجمالي'), t('Discount', 'الخصم'), t('Outstanding', 'المتبقي'), t('Action', 'إجراء')]}>{charges.map(c => <tr key={c.id}><td><strong>{pick(data.students.find(s => s.id === c.studentId)?.name)}</strong><small className="cell-detail">{pick(c.description)} · {date(c.dueDate)}</small></td><td data-sort-value={c.grossMinor}>{money(c.grossMinor)}</td><td data-sort-value={c.discountMinor}>{money(c.discountMinor)}<small className="cell-detail">{c.discountReason}</small></td><td data-sort-value={chargeBalance(data, c)}>{money(chargeBalance(data, c))}</td><td><Button variant="secondary" disabled={chargeBalance(data, c) === 0} onClick={() => setModal(c)}>{t('Record payment', 'تسجيل تحصيل')}</Button></td></tr>)}</Table>{!charges.length && <NoRecords action={t('Create charge', 'إنشاء رسوم')} onAction={() => setModal('charge')} />}</section>
    <section className="panel ledger-panel"><h2>{t('Receipt ledger · immutable originals', 'دفتر التحصيلات · الأصول محفوظة')}</h2><div className="filter-bar"><Field label={t('Receipts from','التحصيلات من')}><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></Field><Field label={t('Receipts to','التحصيلات إلى')}><input type="date" value={to} onChange={e=>setTo(e.target.value)}/></Field><Button variant="secondary" onClick={()=>{setFrom(calendarDate());setTo(calendarDate());}}>{t('Today','اليوم')}</Button><Button variant="ghost" onClick={()=>{setFrom('');setTo('');}}>{t('All dates','كل التواريخ')}</Button></div>
      {dateError ? <p role="alert" className="form-error" style={{ margin: '14px 20px', fontWeight: 500 }}>{dateError}</p> : <p className="info-note">{t('Net collections in selected receipt period','صافي التحصيلات في فترة الإيصالات المحددة')}: {money(net)} · {periodReceipts.length} {t('receipts','إيصالات')}</p>}
      {dateError ? <div style={{ padding: '24px' }}><p className="form-error" role="alert" style={{ fontSize: '15px', fontWeight: 600 }}>{dateError}</p><p className="info-note">{t('Please correct the date filter to see receipt transactions.', 'يرجى تصحيح فلتر التاريخ لعرض إيصالات التحصيل.')}</p></div> : <Table caption={t('Receipt history', 'تاريخ التحصيلات')} headers={[t('Reference', 'المرجع'), t('Student', 'الطالب'), t('Original amount', 'المبلغ الأصلي'), t('Adjustments', 'التعديلات'), t('Action', 'إجراء')]}>{periodReceipts.map(p => { const changes = data.adjustments.filter(a => a.paymentId === p.id), reversed = changes.reduce((n, a) => n + a.amountMinor, 0); return <tr key={p.id}><td><a className="text-link" href={`#students?studentId=${p.studentId}&status=all`}><bdi dir="ltr">{p.reference}</bdi></a><small className="cell-detail">{t('Method','الطريقة')}: {paymentMethod(p.method)}</small><small className="cell-detail">{date(p.createdAt, true)} · <bdi>{employee(p.createdBy)}</bdi></small></td><td>{pick(data.students.find(s => s.id === p.studentId)?.name)}</td><td data-sort-value={p.amountMinor}>{money(p.amountMinor)}</td><td>{changes.length ? changes.map(a => <span className="cell-detail" key={a.id}>{a.type === 'refund' ? t('Refund', 'استرداد') : t('Void', 'إلغاء')} · {money(a.amountMinor)} · {a.reason} · {date(a.createdAt, true)} · {employee(a.createdBy)}</span>) : '—'}</td><td><div className="row-actions"><Button variant="secondary" onClick={()=>setReceipt(p)}>{t('View receipt','عرض الإيصال')}</Button><Button variant="ghost" className="btn-archive" disabled={reversed === p.amountMinor} onClick={() => { setAdjust(p); setType('refund'); setAmount(''); setReason(''); adjustment.clear(); }}>{t('Refund / void', 'استرداد / إلغاء')}</Button></div></td></tr>; })}</Table>}
    </section>
    <Modal open={Boolean(receipt)} onClose={()=>setReceipt(null)} title={t('Payment receipt','إيصال تحصيل')} description={t('Original receipt with linked adjustments.','الإيصال الأصلي مع التعديلات المرتبطة به.')} className="receipt-modal">{receipt && <><article className="receipt-document"><div className="receipt-header"><h2>EduFlow AI · {pick(data.center.name)}</h2><span className="receipt-badge">{t('Official payment receipt', 'إيصال تحصيل رسمي')}</span></div><div className="receipt-grid"><p><strong>{t('Receipt reference', 'رقم الإيصال')}:</strong> <bdi dir="ltr">{receipt.reference}</bdi></p><p><strong>{t('Student', 'الطالب')}:</strong> {pick(data.students.find(s=>s.id===receipt.studentId)?.name)}</p><p><strong>{t('Date & time', 'التاريخ والوقت')}:</strong> {date(receipt.createdAt, true)}</p><div className="receipt-amount-block"><span>{t('Amount paid', 'المبلغ المدفوع')}:</span><strong>{money(receipt.amountMinor)}</strong></div><p><strong>{t('Payment method', 'طريقة الدفع')}:</strong> {paymentMethod(receipt.method)}</p><p><strong>{t('Recorded by', 'سجّله')}:</strong> {employee(receipt.createdBy)}</p></div>{data.adjustments.filter(a=>a.paymentId===receipt.id).length > 0 && <div className="receipt-adjustments"><h3>{t('Adjustments', 'التعديلات')}</h3>{data.adjustments.filter(a=>a.paymentId===receipt.id).map(a=><p key={a.id}>{a.type === 'refund' ? t('Refund', 'استرداد') : t('Void', 'إلغاء')} · {money(a.amountMinor)} · {a.reason} · {date(a.createdAt, true)} · {t('By:', 'بواسطة:')} {employee(a.createdBy)}</p>)}</div>}<div className="receipt-footer"><p className="audit-note">{t('Receipt ID', 'معرّف الإيصال')}: <bdi>{receipt.id}</bdi></p>{isDemo && <small>{t('Local demonstration receipt', 'إيصال ديمو محلي')}</small>}</div></article><div className="receipt-actions"><Button onClick={()=>window.print()}>{t('Print / Save PDF','طباعة / حفظ PDF')}</Button></div></>}</Modal>
    <Modal open={Boolean(modal)} onClose={() => setModal(null)} title={modal === 'charge' ? t('New charge', 'رسوم جديدة') : t('Record payment', 'تسجيل تحصيل')} description={t('The transaction is saved with an audit record.', 'العملية بتتحفظ بسجل مراجعة.')}>
      {modal && (modal === 'charge' ? <ChargeForm onDone={() => setModal(null)} /> : <PaymentForm charge={modal} onDone={() => setModal(null)} />)}
    </Modal><Confirmation open={Boolean(adjust)} onClose={() => setAdjust(null)} title={t('Financial adjustment', 'تعديل مالي')}><form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); adjustment.run('payment.adjust', { paymentId: adjust.id, type, amount, reason }, () => setAdjust(null)); }}><Field label={t('Adjustment type', 'نوع التعديل')}><select value={type} onChange={e => setType(e.target.value)}><option value="refund">{t('Partial / full refund', 'استرداد جزئي / كامل')}</option><option value="void">{t('Void remaining receipt value', 'إلغاء القيمة المتبقية للإيصال')}</option></select></Field>{type === 'refund' && <Field label={t('Refund · EGP', 'الاسترداد · جنيه')}><input required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></Field>}<Field label={t('Reason · required', 'السبب · مطلوب')}><textarea className="resize-none" required maxLength={400} value={reason} onChange={e => setReason(e.target.value)} /></Field><Feedback action={adjustment} /><Submit action={adjustment}>{t('Confirm adjustment', 'تأكيد التعديل')}</Submit></form></Confirmation>
  </>;
}
