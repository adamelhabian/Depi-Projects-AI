// Browser calls to /api/automation/*. Import `request` and `accountHeader` from './client.js'.
// Every method here is spread into `api` in api.js. Authenticated mode only: the demo never calls them.
import { accountHeader, request } from './client.js';

export const automationApi = {
  /** Evaluate a student's saved attendance and, if follow-up is needed, send the guardian a real Telegram alert. */
  triggerAlert: (studentId, { idempotencyKey, actorId, draftId, signal } = {}) => request({
    method: 'post', url: '/automation/alerts/trigger', signal, timeout: 45_000,
    headers: { ...accountHeader(actorId), 'Idempotency-Key': idempotencyKey },
    data: { studentId, draftId },
  }),
  alertStatus: (eventId, { signal, actorId } = {}) => request({
    method: 'get', url: `/automation/alerts/${encodeURIComponent(eventId)}`, signal, headers: accountHeader(actorId),
  }),
  /** One page of graded Telegram homework, newest first. Pass the previous page's `nextBefore` as `before`. */
  studentHomework: (studentId, { signal, actorId, limit, before } = {}) => request({
    method: 'get', url: `/automation/homework/${encodeURIComponent(studentId)}`, signal, headers: accountHeader(actorId),
    params: { ...(limit && { limit }), ...(before && { before }) },
  }),
};

/** One key per draft, so a retried or repeated send (by any account) never alerts the guardian twice. */
export const alertKeyForDraft = draftId => `alert-${draftId}`;

/** Alert states that can still change: n8n has the event but Telegram delivery is not settled. */
export const alertInFlight = status => ['accepted', 'pending', 'sending'].includes(status);

const transient = new Set(['AI_UNAVAILABLE', 'AI_TIMEOUT', 'API_UNAVAILABLE', 'QUEUE_FULL']);

export function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Poll an alert until its delivery settles, with growing delays and a fixed cap.
 * Transient server errors are retried on the next tick; other errors and aborts reject.
 *
 * @param {(signal?: AbortSignal) => Promise<{ status: string }>} load Reads the alert once.
 * @returns {Promise<{ status: string } | null>} The last state read; still in flight if the cap was reached.
 */
export async function pollAlertStatus(load, { signal, onUpdate, delays = [1500, 3000, 6000, 10_000, 15_000, 15_000, 15_000, 15_000], sleep = wait } = {}) {
  let last = null;
  for (const delay of delays) {
    await sleep(delay, signal);
    try { last = await load(signal); }
    catch (error) {
      if (signal?.aborted || !transient.has(error?.code)) throw error;
      continue;
    }
    onUpdate?.(last);
    if (!alertInFlight(last.status)) break;
  }
  return last;
}

const messages = {
  AI_NOT_CONFIGURED: ['Telegram automation is not configured on the server yet.', 'أتمتة تليجرام غير مهيأة على السيرفر بعد.'],
  AI_UNAVAILABLE: ['The automation service is unavailable. Try again shortly.', 'خدمة الأتمتة غير متاحة. جرّب بعد قليل.'],
  AI_TIMEOUT: ['The automation service took too long to answer. Try again shortly.', 'خدمة الأتمتة اتأخرت في الرد. جرّب بعد قليل.'],
  QUEUE_FULL: ['The automation service is busy. Try again in a minute.', 'خدمة الأتمتة مشغولة. جرّب بعد دقيقة.'],
  AUTOMATION_ROSTER_CODE: ['Use a student code from the Telegram automation roster.', 'استخدم كود الطالب المسجل في قائمة أتمتة تليجرام.'],
  AUTOMATION_ROSTER_CHANGED: ['The student code changed after this alert was recorded. Check the saved delivery status.', 'تغيّر كود الطالب بعد تسجيل التنبيه. تحقّق من حالة الإرسال المحفوظة.'],
};
// What a failed alert request means for the guardian; reads such as homework lists omit it.
const sendingNotes = {
  AI_UNAVAILABLE: ['Retrying never sends twice.', 'إعادة المحاولة لا ترسل مرتين.'],
  AI_TIMEOUT: ['The alert may still go out. Retrying is safe and never sends twice.', 'قد يكون التنبيه في طريقه للإرسال. إعادة المحاولة آمنة ولا ترسل مرتين.'],
};

/** Bilingual text for automation-service failures, or null to fall back to the workspace's own error text. */
export function automationErrorText(error, lang, { sending = false } = {}) {
  const i = lang === 'ar' ? 1 : 0, text = messages[error?.code]?.[i];
  if (!text) return null;
  const note = sending ? sendingNotes[error.code]?.[i] : null;
  return note ? `${text} ${note}` : text;
}
