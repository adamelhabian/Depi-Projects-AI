import { useState } from 'react';
import MachineLearningPanel from './MachineLearningPanel';
import { useWorkspace } from '../../data/WorkspaceProvider';
import { calendarDate } from '../../domain/workspace';
import { attendanceSummary, operationalReport } from '../../domain/reports';
import { Field, Heading, Table, NoRecords } from '../ui/FeatureUi';
import { AnimatedCounter, InteractiveItem, AnimatedSegmented } from '../ui/MotionUi';
import {
  AttendanceTrendChart, GroupComparisonBars, StudentRetentionGauge,
  SyllabusCoverageCards, AiInsightsPanel
} from './AnalyticsCharts';
import {
  TrendingUp, UsersRound, Wallet, BookOpen, BarChart3, ArrowUpRight,
  AlertCircle, FileCheck2, ClipboardCheck
} from 'lucide-react';

export function OverviewEvidence() {
  const { data, t } = useWorkspace();
  const report = operationalReport(data, { from: calendarDate(), to: calendarDate() });
  return (
    <section className="panel feature-card">
      <h2>{t('Today’s register coverage', 'اكتمال كشف اليوم')}</h2>
      <p>{report.recorded} / {report.expected} {t('attendance records', 'سجل حضور')} · {report.missing} {t('not recorded', 'غير مسجل')}</p>
      <a className="text-link" href="#analytics">{t('Open evidence report', 'فتح تقرير السجلات')} <ArrowUpRight size={14} className="directional" style={{ display: 'inline', verticalAlign: 'middle', marginInlineStart: '4px' }} /></a>
    </section>
  );
}

export default function OperationalAnalytics() {
  const { data, isDemo, questionBankCount, t, pick, date, money, can, dateRangeError } = useWorkspace();
  const today = calendarDate();
  const [periodPreset, setPeriodPreset] = useState('month');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);

  const handlePeriodChange = (preset) => {
    setPeriodPreset(preset);
    const now = new Date();
    if (preset === 'week') {
      const past = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      setFrom(calendarDate(past));
      setTo(today);
    } else if (preset === 'month') {
      setFrom(`${today.slice(0, 7)}-01`);
      setTo(today);
    } else if (preset === 'term') {
      setFrom('2026-09-01');
      setTo(today);
    }
  };

  const handleFromChange = (val) => {
    setFrom(val);
    setPeriodPreset('custom');
  };

  const handleToChange = (val) => {
    setTo(val);
    setPeriodPreset('custom');
  };

  const dateError = dateRangeError(from, to);
  const isValid = !dateError;
  const report = isValid ? operationalReport(data, { from, to, groupId: selectedGroup }) : null;
  const link = student => `#students?studentId=${encodeURIComponent(student.id)}&status=all`;
  const absences = report
    ? report.students
        .map(student => ({ student, ...attendanceSummary(report.records.filter(r => r.studentId === student.id)) }))
        .filter(s => s.absent > 0)
    : [];
  const totalStudentsCount = data.students.filter(s => s.status === 'active').length;

  const groupMetrics = report
    ? data.groups
        .filter(g => !selectedGroup || g.id === selectedGroup)
        .map(g => {
          const gSessions = report.sessions.filter(s => s.groupId === g.id);
          const gSessionIds = new Set(gSessions.map(s => s.id));
          const gRecords = report.records.filter(r => gSessionIds.has(r.sessionId));
          const stats = attendanceSummary(gRecords);
          const enrolled = data.enrollments.filter(e => e.groupId === g.id && e.status === 'active').length;
          return {
            id: g.id,
            name: pick(g.name),
            sessionsCount: gSessions.length,
            enrolled,
            ...stats,
          };
        })
    : [];

  const reviewedExams = (data.drafts || []).filter(d => d.kind === 'exam' && d.status === 'reviewed').length;
  const reviewedAlerts = (data.drafts || []).filter(d => d.kind === 'alert' && d.approvedAt).length;
  const registerPct = report?.expected ? Math.round((report.recorded / report.expected) * 100) : 0;

  return (
    <>
      <Heading
        title={t('Insights & Executive Analytics', 'التحليلات والتقارير')}
        description={can('payments') ? t(
          'Calculated from saved registers and receipts in the selected period.',
          'محسوبة من كشوف الحضور والإيصالات المحفوظة خلال الفترة المحددة.'
        ) : t('Based on saved registers for the selected period.', 'تستند المؤشرات إلى كشوف الحضور المحفوظة للفترة المحددة.')}
      />

      {/* Unified Period & Date Filter Bar */}
      <section className="analytics-controls-card" aria-label={t('Report filters', 'عوامل تصفية التقرير')}>
        <div className="analytics-controls-top">
          <div className="toolbar-segment-wrap">
            <AnimatedSegmented
              layoutId="analytics-period-pill"
              ariaLabel={t('Select time period', 'اختر الفترة الزمنية')}
              selected={periodPreset}
              onChange={handlePeriodChange}
              items={[
                ['week', t('This week', 'هذا الأسبوع')],
                ['month', t('This month', 'هذا الشهر')],
                ['term', t('Full term', 'الفصل الدراسي')],
                ['custom', t('Custom range', 'تاريخ مخصص')],
              ]}
            />
          </div>

          <div className="analytics-date-group-row">
            <Field label={t('Group', 'المجموعة')}>
              <select value={selectedGroup} onChange={e => setSelectedGroup(e.target.value)}>
                <option value="">{t('All groups', 'كل المجموعات')}</option>
                {data.groups.map(g => (
                  <option key={g.id} value={g.id}>{pick(g.name)}</option>
                ))}
              </select>
            </Field>
            <Field label={t('From · Cairo date', 'من · تاريخ القاهرة')}>
              <input type="date" value={from} onChange={e => handleFromChange(e.target.value)} />
            </Field>
            <Field label={t('To · Cairo date', 'إلى · تاريخ القاهرة')}>
              <input type="date" value={to} onChange={e => handleToChange(e.target.value)} />
            </Field>
          </div>
        </div>

        {dateError ? (
          <p role="alert" className="form-error">{dateError}</p>
        ) : (
          <p className="analytics-formula-note">
            <span>{from && to ? `${date(from)} — ${date(to)}` : ''}</span>
            <span> · </span>
            <span>{t('Attendance = (present + late) ÷ recorded excluding excused. Missing records are never absence.', 'نسبة الحضور = (حاضر + متأخر) ÷ عدد السجلات باستثناء الغياب بعذر. غير المسجل ليس غيابًا.')}</span>
          </p>
        )}
      </section>

      {dateError ? (
        <section className="panel feature-card" role="region" aria-label={t('Date range validation', 'التحقق من الفترة')}>
          <p className="form-error" role="alert" style={{ fontSize: '15px', fontWeight: 600 }}>{dateError}</p>
          <p className="info-note">{t('Choose a valid date range to view operational insights and session records.', 'اختر فترة تاريخ صحيحة لعرض التحليلات وسجلات الحصص.')}</p>
        </section>
      ) : (
        <>
          {/* Top Executive KPI Cards */}
          <div className="stats-grid report-stats analytics-kpi-grid">
            <InteractiveItem className="stat-card analytics-kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">{t('Recorded attendance rate', 'نسبة الحضور المسجّل')}</span>
                <span className="kpi-icon-wrap"><TrendingUp size={18} /></span>
              </div>
              <div className="kpi-value-row">
                <strong className="stat-value kpi-value">
                  {report.rate === null ? '—' : <AnimatedCounter value={report.rate} suffix="%" />}
                </strong>
                <span className="kpi-badge positive">{report.present} / {report.denominator}</span>
              </div>
              <div className="kpi-progress-bar">
                <div className="kpi-progress-fill success-fill" style={{ width: `${report.rate ?? 0}%` }} />
              </div>
              <span className="kpi-subtext">
                {report.denominator ? `${report.present} ${t('present out of', 'حاضر من')} ${report.denominator}` : t('No sessions recorded', 'لا توجد حصص مسجلة')}
              </span>
            </InteractiveItem>

            <InteractiveItem className="stat-card analytics-kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">{t('Active students', 'الطلاب النشطون')}</span>
                <span className="kpi-icon-wrap"><UsersRound size={18} /></span>
              </div>
              <div className="kpi-value-row">
                <strong className="stat-value kpi-value"><AnimatedCounter value={totalStudentsCount} /></strong>
                <span className="kpi-badge positive">{t('active', 'نشط')}</span>
              </div>
              <span className="kpi-subtext">
                {t('Across your workspace', 'في مساحة العمل')}
              </span>
            </InteractiveItem>

            {can('payments') ? (
              <InteractiveItem className="stat-card analytics-kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">{t('Net collections', 'صافي التحصيلات')}</span>
                  <span className="kpi-icon-wrap"><Wallet size={18} /></span>
                </div>
                <div className="kpi-value-row">
                  <strong className="stat-value kpi-value">{money(report.netMinor)}</strong>
                  <span className="kpi-badge positive">{report.receipts.length} {t('receipts', 'إيصالات')}</span>
                </div>
                <span className="kpi-subtext">
                  {t('Receipts minus adjustments in period', 'إيصالات الفترة ناقص تعديلات الفترة')}
                </span>
              </InteractiveItem>
            ) : (
              <InteractiveItem className="stat-card analytics-kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">{t('Exam Question Bank', 'بنك أسئلة الاختبارات')}</span>
                  <span className="kpi-icon-wrap"><BookOpen size={18} /></span>
                </div>
                <div className="kpi-value-row">
                  <strong className="stat-value kpi-value"><AnimatedCounter value={questionBankCount} /></strong>
                </div>
                <span className="kpi-subtext">{t('Built-in practice questions', 'أسئلة تدريبية مدمجة')}</span>
              </InteractiveItem>
            )}

            <InteractiveItem className="stat-card analytics-kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">{t('Sessions in period', 'الحصص خلال الفترة')}</span>
                <span className="kpi-icon-wrap"><BarChart3 size={18} /></span>
              </div>
              <div className="kpi-value-row">
                <strong className="stat-value kpi-value"><AnimatedCounter value={report.sessions.length} /></strong>
                <span className="kpi-badge neutral">{report.missing} {t('missing', 'غير مسجل')}</span>
              </div>
              <div className="kpi-progress-bar">
                <div className="kpi-progress-fill" style={{ width: `${registerPct}%` }} />
              </div>
              <span className="kpi-subtext">
                {report.recorded} / {report.expected} {t('attendance records', 'سجل حضور')}
              </span>
            </InteractiveItem>
          </div>

          {/* Machine Learning Suite (Clearly structured & visually interactive) */}
          {!isDemo && <MachineLearningPanel />}

          {/* Workspace Visual Charts */}
          {isDemo ? (
            <>
              <div className="analytics-charts-grid">
                <AttendanceTrendChart period={periodPreset} customSessions={report.sessions} />
                <GroupComparisonBars />
              </div>
              <div className="analytics-charts-grid">
                <StudentRetentionGauge />
                <SyllabusCoverageCards />
              </div>
              <AiInsightsPanel />
            </>
          ) : (
            <div className="analytics-charts-grid">
              {/* Real Group Attendance Breakdown from Saved Registers */}
              <div className="chart-card">
                <div className="chart-header">
                  <div>
                    <h3>{t('Group Attendance Breakdown', 'أداء الحضور حسب المجموعة')}</h3>
                    <p>{t('Live attendance percentage computed from saved session registers in this period', 'نسب الحضور الفعلية المحسوبة من سجلات الحصص في هذه الفترة')}</p>
                  </div>
                </div>
                {groupMetrics.length ? (
                  <div className="group-bars-list">
                    {groupMetrics.map(g => (
                      <div key={g.id} className="group-bar-item">
                        <div className="group-bar-header">
                          <div className="group-bar-title-wrap">
                            <strong>{g.name}</strong>
                            <span className="group-count-tag">{g.enrolled} {t('students', 'طلاب')} · {g.sessionsCount} {t('sessions', 'حصص')}</span>
                          </div>
                          <div className="group-bar-badges">
                            <span className="bar-badge attendance-badge">
                              {g.rate === null ? t('No logs', 'لا توجد سجلات') : `${g.rate}% (${g.present}/${g.denominator})`}
                            </span>
                          </div>
                        </div>
                        <div className="metric-bar-track">
                          <div className="metric-bar-fill attendance-fill" style={{ width: `${g.rate ?? 0}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="info-note">{t('No groups match the current filter.', 'لا توجد مجموعات مطابقة للتصفية الحالية.')}</p>
                )}
              </div>

              {/* Real Workspace Operational Pulse */}
              <div className="chart-card">
                <div className="chart-header">
                  <div>
                    <h3>{t('Operational Readiness & Follow-up', 'جاهزية المتابعة والعمليات')}</h3>
                    <p>{t('Real-time center activity derived from attendance, exams, and guardian alerts', 'ملخص مباشر لنشاط المركز من كشوف الحضور والاختبارات والتنبيهات')}</p>
                  </div>
                </div>
                <div className="ws-pulse-list">
                  <div className="ws-pulse-item">
                    <span className="ws-pulse-icon is-blue"><ClipboardCheck size={17} /></span>
                    <div>
                      <strong>{registerPct}% {t('register coverage', 'اكتمال تسجيل الحضور')}</strong>
                      <small>{report.recorded} {t('recorded out of', 'مسجّل من أصل')} {report.expected}</small>
                    </div>
                  </div>
                  <div className="ws-pulse-item">
                    <span className="ws-pulse-icon is-amber"><AlertCircle size={17} /></span>
                    <div>
                      <strong>{absences.length} {t('students with recorded absences', 'طلاب لديهم غياب مسجّل')}</strong>
                      <small><a className="text-link" href="#automations">{t('Review in Automations', 'المتابعة في الأتمتة')}</a></small>
                    </div>
                  </div>
                  <div className="ws-pulse-item">
                    <span className="ws-pulse-icon is-green"><FileCheck2 size={17} /></span>
                    <div>
                      <strong>{reviewedExams} {t('reviewed exams', 'اختبارات مراجعة')} · {reviewedAlerts} {t('approved alerts', 'تنبيهات معتمدة')}</strong>
                      <small><a className="text-link" href="#studio">{t('Open AI Studio', 'فتح استوديو الاختبارات')}</a></small>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Session Evidence & Absence Follow-up */}
          <section className="panel ledger-panel">
            <h2>{t('Session evidence', 'سجلات الحصص')}</h2>
            {report.sessions.length ? (
              <Table
                caption={t('Session evidence', 'بيانات الحصص')}
                headers={[
                  t('Session', 'الحصة'),
                  t('Recorded', 'المسجل'),
                  t('Present / late', 'حاضر / متأخر'),
                  t('Absent', 'غائب'),
                  t('Excused', 'بعذر'),
                  t('Attendance', 'الحضور'),
                ]}
              >
                {report.sessions.map(s => {
                  const counts = attendanceSummary(report.records.filter(r => r.sessionId === s.id));
                  return (
                    <tr key={s.id}>
                      <td>
                        <a className="text-link" href={`#attendance?sessionId=${s.id}`}>
                          {pick(data.groups.find(g => g.id === s.groupId)?.name)}
                          <small className="cell-detail">{date(s.date)} · {s.startTime}</small>
                        </a>
                      </td>
                      <td data-sort-value={counts.recorded}>{counts.recorded}</td>
                      <td data-sort-value={counts.present}>{counts.present}</td>
                      <td data-sort-value={counts.absent}>{counts.absent}</td>
                      <td data-sort-value={counts.excused}>{counts.excused}</td>
                      <td data-sort-value={counts.rate ?? -1}>{counts.rate === null ? '—' : `${counts.rate}%`}</td>
                    </tr>
                  );
                })}
              </Table>
            ) : (
              <NoRecords filtered action={t('Show this month', 'عرض الشهر الحالي')} onAction={() => { setFrom(`${today.slice(0, 7)}-01`); setTo(today); setPeriodPreset('month'); }} />
            )}
          </section>

          <section className="panel feature-card">
            <h2>{t('Recorded absence follow-up', 'متابعة الغياب المسجّل')}</h2>
            <p className="info-note">{t('Operational list from saved attendance logs. Use Automations to send Telegram guardian notifications.', 'قائمة متابعة من سجلات الغياب المحفوظة. استخدم الأتمتة لإرسال تنبيهات تليجرام لولي الأمر.')}</p>
            {absences.length ? (
              <Table
                caption={t('Students with recorded absence', 'طلاب لديهم غياب مسجّل')}
                headers={[t('Student', 'الطالب'), t('Absences', 'مرات الغياب'), t('Attendance', 'الحضور')]}
              >
                {absences.map(({ student, absent, rate }) => (
                  <tr key={student.id}>
                    <td><a className="text-link" href={link(student)}>{pick(student.name)}</a></td>
                    <td data-sort-value={absent}>{absent}</td>
                    <td data-sort-value={rate ?? -1}>{rate === null ? '—' : `${rate}%`}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p>{t('No recorded absences in this period.', 'لا يوجد غياب مسجّل خلال هذه الفترة.')}</p>
            )}
          </section>
        </>
      )}
    </>
  );
}
