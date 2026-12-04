import { attendanceSummary } from '../../src/domain/reports.js';
import { DomainError, eligible } from '../../src/domain/workspace.js';

/**
 * Model features for one student, built only from saved workspace records so
 * the browser can never supply its own feature values. The workspace records
 * attendance only; quiz, homework, midterm and participation stay unknown
 * (omitted), which the risk model handles as missing.
 *
 * @param {object} data Workspace data as returned by `workspace.read(user).data`.
 * @param {string} studentId
 * @returns {{ student_id: string, group_id: string, attendance_rate?: number, missed_sessions_count?: number }}
 */
export function studentSnapshot(data, studentId) {
  const student = data.students.find(s => s.id === studentId);
  if (!student) throw new DomainError('NOT_FOUND');
  const enrollment = data.enrollments
    .filter(e => e.studentId === studentId)
    .sort((a, b) => (b.endDate === null) - (a.endDate === null) || String(b.startDate).localeCompare(String(a.startDate)))[0];
  const sessionIds = new Set(data.sessions.filter(s => eligible(data, studentId, s)).map(s => s.id));
  const summary = attendanceSummary(data.attendance.filter(a => a.studentId === studentId && sessionIds.has(a.sessionId)));
  const snapshot = { student_id: studentId, group_id: enrollment?.groupId ?? 'unassigned' };
  if (summary.rate !== null) {
    snapshot.attendance_rate = Math.round(summary.rate * 10) / 1000; // percent to a 0-1 rate
    snapshot.missed_sessions_count = Math.min(summary.absent, 8); // the model's training range
  }
  return snapshot;
}
