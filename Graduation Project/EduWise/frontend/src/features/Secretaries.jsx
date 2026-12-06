import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, UserCog, UserPlus } from 'lucide-react';
import { api } from '../data/api';
import { useWorkspace } from '../data/WorkspaceProvider';
import { Button, Field, Heading, NoRecords, Status } from '../components/ui';

import { PasswordField } from '../components/ui/PasswordField.jsx';

const PERMISSION_OPTIONS = [
  ['students', ['Students', 'الطلاب']],
  ['study_groups', ['Study groups', 'المجموعات الدراسية']],
  ['attendance', ['Attendance', 'الحضور']],
  ['payments', ['Payments', 'التحصيلات والمصاريف']],
  ['homework', ['Homework', 'الواجبات']],
  ['exams', ['Exams', 'الامتحانات']],
  ['grades', ['Grades', 'الدرجات']],
];

function SecretaryCard({ secretary, actorId, t, pick, errorText, onUpdated }) {
  const [permissions, setPermissions] = useState(() => ({ ...secretary.permissions }));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setPermissions({ ...secretary.permissions });
  }, [secretary]);

  const dirty = PERMISSION_OPTIONS.some(([key]) => Boolean(permissions[key]) !== Boolean(secretary.permissions?.[key]));

  async function savePermissions() {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await api.updateSecretaryPermissions(secretary.id, permissions, { actorId });
      onUpdated(updated);
      setFeedback(t('Permissions updated.', 'تم تحديث الصلاحيات.'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus() {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await api.updateSecretaryStatus(secretary.id, !secretary.isActive, { actorId });
      onUpdated(updated);
      setFeedback(updated.isActive ? t('Account activated.', 'تم تفعيل الحساب.') : t('Account deactivated.', 'تم إيقاف الحساب.'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="panel feature-card">
      <div className="section-heading" style={{ width: '100%' }}>
        <div>
          <h3>{secretary.fullName}</h3>
          <small dir="ltr">{secretary.email}</small>
        </div>
        <Status
          value={secretary.isActive ? 'present' : 'failed'}
          label={secretary.isActive ? t('Active', 'نشط') : t('Inactive', 'متوقف')}
        />
      </div>
      <fieldset className="secretary-perms" style={{ width: '100%' }}>
        <legend>{t('Module permissions', 'صلاحيات الأقسام')}</legend>
        <p>{t('Permissions apply within the teacher’s workspace. Billing access also depends on the center’s settings.', 'تسري الصلاحيات داخل مساحة المعلم. ويخضع الوصول إلى التحصيلات لإعدادات المركز.')}</p>
        {PERMISSION_OPTIONS.map(([key, label]) => (
          <label key={key} className="secretary-perm-item">
            <input
              type="checkbox"
              disabled={busy}
              checked={Boolean(permissions[key])}
              onChange={e => {
                setPermissions(prev => ({ ...prev, [key]: e.target.checked }));
                setFeedback(null);
              }}
            />
            <span>{pick(label)}</span>
          </label>
        ))}
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      {feedback && <p className="feedback" role="status">{feedback}</p>}
      <div className="row-actions">
        <Button type="button" disabled={busy || !dirty} onClick={savePermissions}>
          <ShieldCheck size={16} />
          {busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save permissions', 'حفظ الصلاحيات')}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={toggleStatus}>
          {secretary.isActive ? t('Deactivate', 'إيقاف الحساب') : t('Activate', 'تفعيل الحساب')}
        </Button>
      </div>
    </article>
  );
}

export function Secretaries() {
  const { t, pick, account, isDemo, errorText, logout } = useWorkspace();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [createSuccess, setCreateSuccess] = useState(null);

  const backendTeacher = !isDemo && account?.authSource === 'backend' && account?.role === 'teacher';
  const actorId = account?.id;

  const load = useCallback(async signal => {
    if (!backendTeacher) return;
    setLoading(true);
    setLoadError(null);
    try {
      const list = await api.listSecretaries({ signal, actorId });
      if (!signal?.aborted) setItems(list);
    } catch (e) {
      if (!signal?.aborted) setLoadError(errorText(e));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [backendTeacher, actorId, errorText]);

  useEffect(() => {
    if (!backendTeacher) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [backendTeacher, load]);

  async function handleCreate(event) {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);
    setCreateSuccess(null);
    try {
      const created = await api.createSecretary(form, { actorId });
      setItems(prev => [...prev, created]);
      setForm({ fullName: '', email: '', password: '' });
      setCreateSuccess(t('Secretary account created.', 'تم إنشاء حساب السكرتارية.'));
    } catch (e) {
      setCreateError(errorText(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <Heading
        title={t('Secretaries & permissions', 'السكرتارية والصلاحيات')}
        description={t('Create secretary accounts and manage their permissions.', 'أنشئ حسابات السكرتارية وحدد صلاحيات كل حساب.')}
      />
      {!backendTeacher ? (
        <section className="panel feature-card">
          <UserCog size={24} />
          <h2>{t('Teacher database account required', 'مطلوب تسجيل الدخول بحساب مدرّس مسجّل')}</h2>
          <p className="info-note">
            {t(
              'Sign in with your registered teacher account to manage your secretary team.',
              'سجّل الدخول بحساب المعلم لإدارة فريق السكرتارية وصلاحياته.'
            )}
          </p>
          {!isDemo ? (
            <Button variant="secondary" onClick={logout}>{t('Sign out to register or switch account', 'تسجيل الخروج للتسجيل أو التبديل')}</Button>
          ) : (
            <a className="btn btn-secondary" href={location.pathname}>{t('Open sign-in & teacher registration', 'فتح تسجيل الدخول وتسجيل المدرّس')}</a>
          )}
        </section>
      ) : (
        <div className="stack">
          <section className="panel feature-card">
            <div className="section-heading">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <UserPlus size={20} />
                <h2>{t('Add secretary account', 'إضافة حساب سكرتارية')}</h2>
              </div>
            </div>
            <form className="feature-form" onSubmit={handleCreate}>
              <div className="secretary-form-grid">
                <Field label={t('Full name', 'الاسم بالكامل')}>
                  <input required minLength={2} maxLength={150} value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} />
                </Field>
                <Field label={t('Email address', 'البريد الإلكتروني')}>
                  <input type="email" dir="ltr" required maxLength={254} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
                </Field>
                <PasswordField
                  label={t('Password · 8+ characters', 'كلمة المرور · 8 أحرف على الأقل')}
                  name="secretary_password"
                  autoComplete="new-password"
                  minLength={8}
                  value={form.password}
                  onChange={password => setForm(current => ({ ...current, password }))}
                  showLabel={t('Show password', 'إظهار كلمة المرور')}
                  hideLabel={t('Hide password', 'إخفاء كلمة المرور')}
                />
              </div>
              {createError && <p className="form-error" role="alert">{createError}</p>}
              {createSuccess && <p className="feedback" role="status">{createSuccess}</p>}
              <Button type="submit" disabled={creating}>
                <UserPlus size={16} />
                {creating ? t('Creating…', 'جارٍ الإنشاء…') : t('Create secretary', 'إنشاء حساب سكرتارية')}
              </Button>
            </form>
          </section>

          {loading ? (
            <div className="panel structural-loading" role="status">{t('Loading secretaries…', 'جارٍ تحميل حسابات السكرتارية…')}</div>
          ) : loadError ? (
            <section className="panel feature-card" role="alert">
              <p className="form-error">{loadError}</p>
              <Button onClick={() => load()}>{t('Retry', 'إعادة المحاولة')}</Button>
            </section>
          ) : items.length === 0 ? (
            <NoRecords action={t('Refresh', 'تحديث')} onAction={() => load()} />
          ) : (
            <div className="feature-grid secretary-cards">
              {items.map(sec => (
                <SecretaryCard
                  key={sec.id}
                  secretary={sec}
                  actorId={actorId}
                  t={t}
                  pick={pick}
                  errorText={errorText}
                  onUpdated={updated => setItems(prev => prev.map(item => (item.id === updated.id ? updated : item)))}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
