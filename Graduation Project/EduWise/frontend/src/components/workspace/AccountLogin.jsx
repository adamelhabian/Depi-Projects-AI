import { useEffect, useState } from 'react';
import { Globe2, GraduationCap, ShieldCheck, Sparkles, UserCheck } from 'lucide-react';
import { useWorkspace } from '../../data/WorkspaceProvider.jsx';
import { Button, Logo } from '../ui';
import { Field } from '../ui/FeatureUi.jsx';

import { PasswordField } from '../ui/PasswordField.jsx';

export function AccountLogin() {
  const { t, lang, setLang, login, registerTeacher, authBusy, checkingSession, sessionError, clearSessionError, errorText, restoreSession } = useWorkspace();
  const [mode, setMode] = useState('signin');
  const [signInForm, setSignInForm] = useState({ email: '', password: '' });
  const [signUpForm, setSignUpForm] = useState({ fullName: '', email: '', password: '', specialization: '' });

  useEffect(() => {
    document.title = `${mode === 'signup' ? t('Sign up', 'إنشاء حساب') : t('Sign in', 'تسجيل الدخول')} · EduFlow AI`;
  }, [lang, mode]);

  const switchMode = next => {
    if (next === mode) return;
    setMode(next);
    clearSessionError();
  };

  return (
    <main className="account-page">
      <div className="account-shell">
        <aside className="account-showcase" aria-hidden="true">
          <div className="account-showcase-top">
            <Logo />
            <span className="account-pill">
              <GraduationCap size={15} />
              {t('Teacher Portal', 'بوابة المدرّس')}
            </span>
          </div>

          <div className="account-showcase-copy">
            <h2>
              {mode === 'signup'
                ? t('Set up your teacher workspace in seconds.', 'ابدأ مساحة عملك كمدرّس في ثوانٍ.')
                : t('Manage your classes, exams, and team in one place.', 'أدِر مجموعاتك وامتحاناتك وفريقك في مكان واحد.')}
            </h2>
            <p>
              {t(
                'Connect student attendance, AI exam generation, risk insights, and secretary permissions seamlessly.',
                'اربط الحضور، وتوليد الامتحانات بالذكاء الاصطناعي، ومؤشرات التعثر، وصلاحيات السكرتارية بسهولة.'
              )}
            </p>
          </div>

          <ul className="account-highlights">
            <li>
              <span className="account-highlights-icon"><UserCheck size={17} /></span>
              <div>
                <strong>{t('Teacher & Secretary Roles', 'حسابات المدرّس والسكرتارية')}</strong>
                <small>{t('Register as a teacher, add secretaries, and control each module permission.', 'سجّل كمدرّس، أضف السكرتارية، وتحكّم في صلاحية كل قسم.')}</small>
              </div>
            </li>
            <li>
              <span className="account-highlights-icon"><Sparkles size={17} /></span>
              <div>
                <strong>{t('AI Studio & Academic Risk', 'استوديو الذكاء الاصطناعي ومؤشرات المخاطر')}</strong>
                <small>{t('Generate bilingual exams from PDFs and spot at-risk students early.', 'ولّد امتحانات من المذكرات واكتشف الطلاب المعرضين للتعثر مبكراً.')}</small>
              </div>
            </li>
            <li>
              <span className="account-highlights-icon"><ShieldCheck size={17} /></span>
              <div>
                <strong>{t('Cloud records & Telegram alerts', 'سجلات سحابية وتنبيهات تليجرام')}</strong>
                <small>{t('Keep your center records together and follow up with families on Telegram.', 'احفظ سجلات المركز وتابع مع أولياء الأمور عبر تليجرام.')}</small>
              </div>
            </li>
          </ul>
        </aside>

        <section className="account-panel">
          <div className="account-panel-header">
            <div className="account-mobile-brand">
              <Logo small />
            </div>
            <span className="account-pill">
              <GraduationCap size={14} />
              {mode === 'signup' ? t('Teacher Sign Up', 'حساب مدرّس') : t('Workspace Access', 'دخول المنصة')}
            </span>
            <Button variant="ghost" onClick={() => setLang(lang === 'en' ? 'ar' : 'en')}>
              <Globe2 size={17} /> {t('العربية', 'English')}
            </Button>
          </div>

          <div className="account-tabs" role="tablist" aria-label={t('Authentication mode', 'وضع الدخول')}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              className={mode === 'signin' ? 'selected' : ''}
              onClick={() => switchMode('signin')}
            >
              {t('Sign in', 'تسجيل الدخول')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={mode === 'signup' ? 'selected' : ''}
              onClick={() => switchMode('signup')}
            >
              {t('Sign up', 'إنشاء حساب')}
            </button>
          </div>

          <div className="account-panel-title">
            <h1>{mode === 'signup' ? t('Create teacher account', 'إنشاء حساب مدرّس جديد') : t('Welcome back', 'أهلاً بعودتك')}</h1>
            <p>
              {mode === 'signup'
                ? t('Register a new teacher account to manage groups and secretaries.', 'سجّل حساب مدرّس جديد لإدارة المجموعات وحسابات السكرتارية.')
                : t('Sign in with your center, teacher, or secretary account.', 'سجّل الدخول بحساب المركز أو المدرّس أو السكرتارية.')}
            </p>
          </div>

          {checkingSession ? (
            <div className="auth-skeleton" role="status" aria-label={t('Checking your session', 'جارٍ التحقق من الجلسة')}><i /><i /><i /></div>
          ) : mode === 'signup' ? (
            <form
              key="signup-form"
              className="account-form"
              autoComplete="off"
              onSubmit={event => {
                event.preventDefault();
                registerTeacher(signUpForm);
              }}
            >
              <Field label={t('Full name', 'الاسم بالكامل')}>
                <input
                  name="teacher_full_name"
                  type="text"
                  autoComplete="off"
                  required
                  minLength={2}
                  maxLength={150}
                  placeholder={t('e.g. Dr. Ahmed Hassan', 'مثال: أ. أحمد حسن')}
                  value={signUpForm.fullName}
                  onChange={e => setSignUpForm(f => ({ ...f, fullName: e.target.value }))}
                />
              </Field>
              <Field label={t('Email address', 'البريد الإلكتروني')}>
                <input
                  name="teacher_signup_email"
                  type="email"
                  dir="ltr"
                  autoComplete="off"
                  required
                  maxLength={254}
                  placeholder="name@example.com"
                  value={signUpForm.email}
                  onChange={e => setSignUpForm(f => ({ ...f, email: e.target.value }))}
                />
              </Field>
              <PasswordField
                label={t('Password · 8+ characters', 'كلمة المرور · 8 أحرف على الأقل')}
                name="teacher_signup_password"
                autoComplete="new-password"
                minLength={8}
                value={signUpForm.password}
                onChange={password => setSignUpForm(f => ({ ...f, password }))}
                showLabel={t('Reveal entered characters', 'عرض الأحرف المدخلة')}
                hideLabel={t('Mask entered characters', 'إخفاء الأحرف المدخلة')}
              />
              <Field label={t('Specialization · optional', 'التخصص · اختياري')}>
                <input
                  name="teacher_specialization"
                  type="text"
                  autoComplete="off"
                  maxLength={100}
                  value={signUpForm.specialization}
                  onChange={e => setSignUpForm(f => ({ ...f, specialization: e.target.value }))}
                  placeholder={t('e.g. Physics', 'مثال: الفيزياء')}
                />
              </Field>
              {sessionError && <p className="form-error" role="alert">{errorText(sessionError)}</p>}
              <Button type="submit" className="account-submit" disabled={authBusy}>
                {authBusy ? t('Creating account…', 'جارٍ إنشاء الحساب…') : t('Sign up as Teacher', 'إنشاء حساب مدرّس')}
              </Button>
            </form>
          ) : (
            <form
              key="signin-form"
              className="account-form"
              onSubmit={event => {
                event.preventDefault();
                login(signInForm.email, signInForm.password);
              }}
            >
              <Field label={t('Email address', 'البريد الإلكتروني')}>
                <input
                  name="signin_email"
                  type="email"
                  dir="ltr"
                  autoComplete="username"
                  required
                  maxLength={254}
                  placeholder="name@example.com"
                  value={signInForm.email}
                  onChange={e => setSignInForm(f => ({ ...f, email: e.target.value }))}
                />
              </Field>
              <PasswordField
                label={t('Password', 'كلمة المرور')}
                name="signin_password"
                autoComplete="current-password"
                maxLength={256}
                value={signInForm.password}
                onChange={password => setSignInForm(f => ({ ...f, password }))}
                showLabel={t('Reveal entered characters', 'عرض الأحرف المدخلة')}
                hideLabel={t('Mask entered characters', 'إخفاء الأحرف المدخلة')}
              />
              {mode === 'signin' && <details className="password-help"><summary>{t('Forgot password?', 'هل نسيت كلمة المرور؟')}</summary><p>{t('Contact your center administrator to recover access to your account.', 'تواصل مع مسؤول المركز لاستعادة الوصول إلى حسابك.')}</p></details>}
              {sessionError && <p className="form-error" role="alert">{errorText(sessionError)}</p>}
              <Button type="submit" className="account-submit" disabled={authBusy}>
                {authBusy ? t('Signing in…', 'جارٍ تسجيل الدخول…') : t('Sign in', 'تسجيل الدخول')}
              </Button>
              {sessionError?.code === 'API_UNAVAILABLE' && (
                <Button variant="secondary" className="account-submit" disabled={authBusy} onClick={() => restoreSession()}>
                  {t('Retry connection', 'إعادة الاتصال')}
                </Button>
              )}
            </form>
          )}

          <div className="account-footer">
            <button
              type="button"
              className="account-footer-switch"
              onClick={() => switchMode(mode === 'signin' ? 'signup' : 'signin')}
            >
              {mode === 'signin'
                ? t('New teacher? Sign up', 'مدرّس جديد؟ أنشئ حساب')
                : t('Already have an account? Sign in', 'عندك حساب؟ سجّل الدخول')}
            </button>
            <a className="text-link" href="?mode=demo">{t('Try sample demo', 'جرّب النسخة التجريبية')}</a>
          </div>
        </section>
      </div>
    </main>
  );
}
