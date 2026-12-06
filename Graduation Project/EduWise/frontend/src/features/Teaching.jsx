import { useEffect, useRef, useState } from 'react';
import { BookOpen, FileText, Plus, Sparkles, Eye, ArrowUpRight, ChevronDown, ChevronUp, Printer, CheckCircle2 } from 'lucide-react';
import { useAction, useWorkspace } from '../data/WorkspaceProvider';
import { ragApi } from '../data/ragApi.js';
import { QUESTION_TYPE_LABELS, RAG_MAX_PER_TYPE } from '../domain/content.js';
import { MAX_PDF_BYTES, QUESTION_TYPES, isStoredMaterial, questionType } from '../domain/workspace.js';
import { Button, Modal, cn, Feedback, Field, Heading, NoRecords, Status, Submit, SearchField, AnimatedSegmented, InteractiveItem } from '../components/ui';
import { ContextBanner, PreparationSteps } from '../components/workspace';
import { exportExamSlides, exportExamWord, printExam } from '../utils/exports';

const pendingJob = job => job?.status === 'queued' || job?.status === 'running';
const pollRetryCodes = ['AI_UNAVAILABLE', 'AI_TIMEOUT', 'API_UNAVAILABLE', 'CONFLICT', 'QUEUE_FULL'];

function useRagConfig(actorId, refresh) {
  const [config, setConfig] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!actorId) return;
    const controller = new AbortController();
    setError(null);
    setConfig(null);
    ragApi.ragConfig({ actorId, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setConfig(result);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setError(error);
      if (error.code === 'AUTH_REQUIRED') refresh();
    });
    return () => controller.abort();
  }, [actorId, attempt, refresh]);

  return { config, error, retry: () => setAttempt(value => value + 1) };
}

function RagProblem({ error }) {
  const { errorText } = useWorkspace();
  return <p role="alert" className="form-error">{errorText(error)} <bdi>({error.code ?? error})</bdi></p>;
}

async function pdfHeader(file, maxBytes = MAX_PDF_BYTES) {
  if (!/\.pdf$/i.test(file.name) || file.size > maxBytes || !file.size) throw { code: 'PDF_LIMIT' };
  const header = await file.slice(0, 5).text();
  if (header !== '%PDF-') throw { code: 'PDF_HEADER' };
  return header;
}

export function Materials() {
  const { data, t, pick, errorText, grade: formatGrade, isDemo, account, refresh, readOnly } = useWorkspace();
  const actorId = account?.id, action = useAction(), fileRef = useRef(null);
  const transfer = useRef(null), registrationLock = useRef(false), uploadAttempt = useRef(null);
  const { config, error: configError, retry: retryConfig } = useRagConfig(actorId, refresh);
  const [reading, setReading] = useState(false), [fileError, setFileError] = useState(null);
  const [grade, setGrade] = useState('12'), [pendingFile, setPendingFile] = useState(null);
  const [progress, setProgress] = useState(0), [uploaded, setUploaded] = useState(null);
  const [query, setQuery] = useState(new URLSearchParams(location.hash.split('?')[1]).get('q') || '');
  const [filter, setFilter] = useState('all'), [preview, setPreview] = useState(null);
  useEffect(() => () => transfer.current?.abort(), [actorId]);

  const sources = isDemo ? data.materials : data.materials.filter(m => m.storage !== 'demo-bank');
  const materials = sources.filter(m => (filter === 'all' || m.status === filter)
    && (!query.trim() || m.title.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const ready = m => isDemo ? m.status === 'ready' : isStoredMaterial(m);
  const busy = reading || action.busy;
  const openPicker = () => fileRef.current?.click();
  const sourceNote = m => {
    if (m.storage === 'demo-bank') return t('Curated question-bank fixture. Demo references are not verified against a stored PDF.', 'عينة بنك أسئلة. مراجع العرض التجريبي غير مطابقة مع PDF مخزن أو موثّق.');
    if (ready(m)) return t('This PDF is ready to use as a source for an exam draft.', 'ملف PDF جاهز للاستخدام كمصدر لمسودة اختبار.');
    return errorText(m.failure);
  };
  const pages = m => m.pages ? m.pages + ' ' + t('illustrative pages', 'صفحات توضيحية') : '';

  async function registerDemo(file) {
    if (!file || registrationLock.current) return;
    registrationLock.current = true;
    setReading(true);
    setFileError(null);
    setPendingFile(null);
    try {
      const header = await pdfHeader(file);
      setPendingFile(file);
      const saved = await action.run('content.material', { name: file.name, size: file.size, header, subject: 'physics', grade });
      if (saved) setPendingFile(null);
    } catch (error) {
      setFileError(error);
    } finally {
      registrationLock.current = false;
      setReading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function selectFile(event) {
    const file = event.target.files?.[0];
    if (isDemo) {
      registerDemo(file);
      return;
    }
    event.target.value = '';
    if (!file || transfer.current) return;
    setFileError(null);
    setUploaded(null);
    setPendingFile(file);
    uploadAttempt.current = null;
  }

  async function uploadFile() {
    if (transfer.current || !pendingFile || !config || config.upload === 'unavailable') return;
    const controller = new AbortController();
    transfer.current = controller;
    setReading(true);
    setProgress(0);
    setFileError(null);
    try {
      await pdfHeader(pendingFile, config.maxBytes);
      if (controller.signal.aborted) return;
      if (uploadAttempt.current?.grade !== grade) {
        uploadAttempt.current = { grade, key: crypto.randomUUID(), pathname: uploadAttempt.current?.pathname };
      }
      const attempt = uploadAttempt.current;
      const { material } = await ragApi.ragUploadMaterial({
        config, file: pendingFile, subject: 'physics', grade, actorId, signal: controller.signal,
        pathname: attempt.pathname, idempotencyKey: attempt.key,
        onStored: pathname => { attempt.pathname = pathname; },
        onProgress: value => { if (!controller.signal.aborted) setProgress(value); },
      });
      if (controller.signal.aborted) return;
      setPendingFile(null);
      setUploaded(material);
      uploadAttempt.current = null;
      await refresh();
    } catch (error) {
      if (controller.signal.aborted) return;
      setFileError(error);
      if (['UPLOAD_MISSING', 'PDF_HEADER', 'PDF_TOO_LARGE'].includes(error.code) && uploadAttempt.current) {
        uploadAttempt.current.pathname = undefined;
      }
      if (error.code === 'AUTH_REQUIRED') refresh();
    } finally {
      transfer.current = null;
      if (!controller.signal.aborted) setReading(false);
    }
  }

  return <>
    <Heading title={t('Material library', 'مكتبة المذكرات')} description={isDemo
      ? t('Ready demo chapters, with honest document-processing states.', 'فصول تجريبية جاهزة وحالة تجهيز واضحة لكل مستند.')
      : t('Upload PDFs for exam generation.', 'ارفع ملفات PDF لاستخدامها في توليد الاختبارات.')}>

    </Heading>
    <section className="panel upload-panel">
      <BookOpen size={26} />
      <div>
        <h2>{isDemo ? t('Your source library, before the first question.', 'مصادر شرحك، قبل أول سؤال.') : t('PDF upload', 'رفع ملفات PDF')}</h2>
        <p>{isDemo
          ? t('PDF · up to 15 MB. This demo validates the header and saves metadata only. No bytes are uploaded, stored or indexed.', 'PDF حتى 15 ميجابايت. العرض التجريبي بيفحص الترويسة ويحفظ بيانات الملف فقط. المحتوى لا يُرفع ولا يُخزّن ولا يُفهرس.')
          : t('Maximum file size is 15 MB.', 'الحد الأقصى لحجم الملف 15 ميجابايت.')}</p>
      </div>
      <Field label={t('Grade for new entries', 'الصف للملفات الجديدة')}>
        <select value={grade} disabled={!isDemo && busy} onChange={event => setGrade(event.target.value)}>
          <option value="12">{formatGrade('12')}</option>
          <option value="11">{formatGrade('11')}</option>
        </select>
      </Field>
      <Button disabled={busy || readOnly} onClick={openPicker}><Plus size={16} />
        {isDemo ? t('Register PDF metadata', 'تسجيل بيانات PDF') : t('Choose PDF', 'اختيار PDF')}
      </Button>
      <input ref={fileRef} type="file" accept=".pdf,application/pdf" className="sr-only"
        aria-label={isDemo ? t('Choose PDF', 'اختيار PDF') : t('Choose PDF file', 'اختيار ملف PDF')} disabled={busy || readOnly} onChange={selectFile} />
      {isDemo ? <>
        <div role="status">{reading && t('Validating PDF locally…', 'جارٍ فحص PDF محلياً…')}</div>
        {fileError && <p role="alert" className="form-error">{errorText(fileError)}</p>}
        <Feedback action={action} />
        {pendingFile && action.error && <Button variant="secondary" disabled={busy} onClick={() => registerDemo(pendingFile)}>
          {t('Retry metadata registration', 'إعادة محاولة تسجيل البيانات')}
        </Button>}
      </> : <>
        {pendingFile && <div className="row-actions">
          <bdi>{pendingFile.name}</bdi>
          <Button disabled={busy || readOnly || !config || config.upload === 'unavailable'} onClick={uploadFile}>
            {fileError ? t('Retry upload', 'إعادة محاولة الرفع') : t('Upload PDF', 'رفع الملف')}
          </Button>
        </div>}
        {reading && <div role="status">
          {progress < 1 ? t('Uploading PDF…', 'جارٍ رفع ملف PDF…') : t('Saving material…', 'جارٍ حفظ المذكرة…')}
          <progress max={1} value={progress} aria-label={t('Upload progress', 'تقدم الرفع')} />
        </div>}
        {uploaded && <p role="status" className="success-text">{t('PDF ready for use', 'ملف PDF جاهز للاستخدام')} · <bdi>{pick(uploaded.title)}</bdi></p>}
        {fileError && <RagProblem error={fileError} />}
        {config?.upload === 'unavailable' && <RagProblem error="UPLOAD_UNAVAILABLE" />}
        {configError && <><RagProblem error={configError} /><Button variant="secondary" onClick={retryConfig}>{t('Retry connection', 'إعادة الاتصال')}</Button></>}
      </>}
    </section>
    <div className="library-controls">
      <SearchField label={t('Find a source', 'ابحث عن مذكرة')} value={query} onChange={setQuery} placeholder={t('Search by title…', 'ابحث بعنوان المذكرة…')} />
      <AnimatedSegmented layoutId="materials-filter" ariaLabel={t('Material status', 'حالة المذكرة')} selected={filter} onChange={setFilter}
        items={[[ 'all', t('All sources', 'كل المصادر') ], [ 'ready', t('Ready', 'جاهزة') ], [ 'failed', t('Needs attention', 'تحتاج متابعة') ]]} />
      <p role="status">{materials.length} {t('sources', 'مصادر')}</p>
    </div>
    <div className="feature-grid material-grid">{materials.map((m, i) =>
      <InteractiveItem as="article" className="panel material-record" key={m.id}>
        <button type="button" className={cn('material-preview', 'material-preview-' + i % 3)}
          aria-label={t('Preview source details: ', 'معاينة بيانات المصدر: ') + pick(m.title)} onClick={() => setPreview(m)}>

          <span className="material-cover-label"><FileText size={17} />PDF · {m.subject} · {formatGrade(m.grade)}</span>
          <span className="material-preview-action"><Eye size={17} />{t('View details', 'عرض البيانات')}</span>
        </button>
        <div className="feature-card">
          <Status value={m.status} label={isStoredMaterial(m) ? t('Ready', 'جاهز') : undefined} /><h2>{pick(m.title)}</h2><p>{[pages(m), formatGrade(m.grade)].filter(Boolean).join(' · ')}</p>
          <details className="material-source-note"><summary>{t('About this source', 'عن هذا المصدر')}</summary><p>{sourceNote(m)}</p></details>
          {ready(m)
            ? <a className="btn btn-secondary" href={'#studio?materialId=' + encodeURIComponent(m.id)}>{t('Prepare from this source', 'تجهيز من المصدر')}<ArrowUpRight size={16} className="directional" /></a>
            : <Button variant="secondary" onClick={openPicker}>{t('Reselect original PDF', 'إعادة اختيار PDF الأصلي')}</Button>}
        </div>
      </InteractiveItem>
    )}</div>
    {!materials.length && (!isDemo && !sources.length
      ? <NoRecords action={t('Choose a PDF', 'اختيار ملف PDF')} onAction={openPicker} />
      : <NoRecords action={t('Clear library filters', 'مسح فلاتر المكتبة')} onAction={() => { setQuery(''); setFilter('all'); }} />)}
    <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview ? pick(preview.title) : ''}
      description={isDemo ? t('Source metadata preview, not a PDF viewer.', 'معاينة بيانات المصدر، وليست عرض صفحات PDF.') : t('Saved details for this source.', 'البيانات المحفوظة لهذا المصدر.')} closeLabel={t('Close preview', 'إغلاق المعاينة')}>
      {preview && <div className="source-preview-details">
        <img src={preview.image || '/images/materials-blue.webp'} width="1536" height="1024" alt="" />
        <div className="preview-metadata"><Status value={preview.status} label={isStoredMaterial(preview) ? t('Ready', 'جاهز') : undefined} /><span>{formatGrade(preview.grade)}</span>{pages(preview) && <span>{pages(preview)}</span>}</div>
        <p className="info-note">{preview.storage === 'demo-bank'
          ? t('Ready demo question bank. This photograph illustrates preparation; it is not the original document.', 'بنك أسئلة تجريبي جاهز. الصورة توضيحية للتحضير وليست المستند الأصلي.')
          : sourceNote(preview)}</p>
        {ready(preview) && <a className="btn btn-primary" href={'#studio?materialId=' + encodeURIComponent(preview.id)}
          onClick={() => setPreview(null)}>{t('Prepare from this source', 'تجهيز من المصدر')}<ArrowUpRight size={16} className="directional" /></a>}
      </div>}
    </Modal>
  </>;
}

function QuestionTextFields({ label, value, onChange, input = false, bilingual, required = false, maxLength, compact = false }) {
  const { lang, t } = useWorkspace();
  const fields = (bilingual ? [0, 1] : [lang === 'ar' ? 1 : 0]).map(index => {
    const language = index ? t('Arabic', 'العربية') : t('English', 'الإنجليزية');
    const props = {
      required, maxLength, dir: bilingual ? (index ? 'rtl' : 'ltr') : 'auto',
      lang: index ? 'ar' : 'en', value: value?.[index] ?? '',
      onChange: event => {
        const updated = [...(value ?? ['', ''])];
        updated[index] = event.target.value;
        onChange(updated);
      },
    };
    return <Field key={index} label={bilingual ? label + ' · ' + language : label}>
      {input ? <input {...props} /> : <textarea className={cn('resize-none', compact && 'studio-compact-area')} rows={compact ? 2 : 3} {...props} />}
    </Field>;
  });
  return bilingual ? <div className="choice-grid">{fields}</div> : fields;
}

function questionPreviewAnswer(question, type, optionName, pick, t) {
  if (type === 'mcq') {
    const idx = question.choices.findIndex(c => c.id === question.correctChoiceId);
    const ch = question.choices[idx];
    return idx >= 0 && ch ? `${optionName(idx)} · ${pick(ch.label)}` : '';
  }
  if (type === 'true_false') return question.correct ? t('True', 'صح') : t('False', 'خطأ');
  return pick(question.answer || ['', '']);
}

function QuestionEditor({ question, number, update, rag, disabled, expanded, onToggle }) {
  const { data, t, pick } = useWorkspace();
  const type = questionType(question);
  const options = { bilingual: rag, compact: true };
  const material = data.materials.find(m => m.id === question.citation.materialId);
  const optionName = index => String.fromCharCode(65 + index);
  const stemPreview = pick(question.text) || t('Untitled question', 'سؤال بدون نص');
  const answerPreview = questionPreviewAnswer(question, type, optionName, pick, t);
  const explanationText = type === 'true_false' ? question.answer : question.explanation;
  const hasExplanation = Boolean((explanationText?.[0] || '').trim() || (explanationText?.[1] || '').trim());

  return (
    <div className={cn('studio-q-card', expanded && 'is-open')}>
      <button type="button" className="studio-q-summary" aria-expanded={expanded} onClick={onToggle}>
        <span className="studio-q-num" dir="ltr">{number}</span>
        <div className="studio-q-summary-body">
          <div className="studio-q-badges">
            <span className="studio-q-type">{pick(QUESTION_TYPE_LABELS[type])}</span>
            {rag && question.marks !== undefined && question.marks !== '' && (
              <span className="studio-q-marks">{question.marks} {Number(question.marks) === 1 ? t('mark', 'درجة') : t('marks', 'درجات')}</span>
            )}
            {answerPreview && <span className="studio-q-ans"><CheckCircle2 size={12} /> {answerPreview}</span>}
          </div>
          <p className="studio-q-preview">{stemPreview}</p>
        </div>
        <span className="studio-q-chevron" aria-hidden="true">
          {expanded ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
        </span>
      </button>

      {expanded && (
        <fieldset className="question-editor studio-q-body" disabled={disabled}>
          <legend className="sr-only">{t('Question', 'السؤال')} {number}</legend>
          <QuestionTextFields {...options} required maxLength={3000} label={t('Question text', 'نص السؤال')} value={question.text}
            onChange={text => update({ text })} />

          {type === 'mcq' && (
            <div className="studio-choices-list">
              {question.choices.map((choice, index) => (
                <div key={choice.id} className="studio-choice-item">
                  <QuestionTextFields {...options} input required maxLength={1000}
                    label={t('Choice', 'اختيار') + ' ' + optionName(index)} value={choice.label}
                    onChange={label => update({ choices: question.choices.map(c => c.id === choice.id ? { ...c, label } : c) })} />
                </div>
              ))}
            </div>
          )}

          <div className="studio-q-meta-row">
            {type === 'mcq' ? (
              <Field label={t('Correct choice · teacher only', 'الاختيار الصحيح · للمدرّس فقط')}>
                <select value={question.correctChoiceId} onChange={event => update({ correctChoiceId: event.target.value })}>
                  {question.choices.map((choice, index) => <option key={choice.id} value={choice.id}>{optionName(index)} · {pick(choice.label)}</option>)}
                </select>
              </Field>
            ) : type === 'true_false' ? (
              <Field label={t('Correct answer · teacher only', 'الإجابة الصحيحة · للمدرّس فقط')}>
                <select value={String(question.correct)} onChange={event => update({ correct: event.target.value === 'true' })}>
                  <option value="true">{t('True', 'صح')}</option><option value="false">{t('False', 'خطأ')}</option>
                </select>
              </Field>
            ) : (
              <div className="studio-answer-wide">
                <QuestionTextFields {...options} required maxLength={4000}
                  label={type === 'fill_blank' ? t('Correct fill · teacher only', 'إجابة الفراغ · للمدرّس فقط') : t('Model answer · teacher only', 'الإجابة النموذجية · للمدرّس فقط')}
                  value={question.answer} onChange={answer => update({ answer })} />
              </div>
            )}

            {rag && (
              <div className="studio-marks-field">
                <Field label={t('Marks', 'الدرجة')}>
                  <input type="number" min={1} max={100} required value={question.marks}
                    onChange={event => update({ marks: event.target.value === '' ? '' : event.target.valueAsNumber })} />
                </Field>
              </div>
            )}
          </div>

          {(type === 'mcq' || type === 'true_false') && (
            <details className="studio-explanation-details" open={hasExplanation}>
              <summary>{t('Explanation · teacher only (optional)', 'التفسير · للمدرّس فقط (اختياري)')}</summary>
              <QuestionTextFields {...options} maxLength={4000}
                label={t('Explanation', 'التفسير')}
                value={explanationText}
                onChange={val => update(type === 'true_false' ? { answer: val } : { explanation: val })} />
            </details>
          )}

          <p className="source-note">{rag
            ? <>{t('Source PDF', 'ملف PDF المصدر')} · <bdi>{pick(material?.title)}</bdi></>
            : <>{t('Demo reference, not a verified citation:', 'مرجع توضيحي غير موثّق:')} {pick(material?.title)} · <bdi>{question.citation.materialId}</bdi> · {t('illustrative page', 'صفحة توضيحية')} {question.citation.demoPage}</>}
          </p>
        </fieldset>
      )}
    </div>
  );
}

function Shortfalls({ counts }) {
  const { pick, t } = useWorkspace();
  const types = QUESTION_TYPES.filter(type => counts?.[type] > 0);
  if (!types.length) return null;
  return <div className="info-note">
    <p>{t('The source yielded fewer valid questions than requested.', 'نتج عن المصدر عدد أسئلة صالحة أقل من العدد المطلوب.')}</p>
    <ul>{types.map(type => <li key={type}>{pick(QUESTION_TYPE_LABELS[type])} · {t('missing', 'المتبقي')} {counts[type]}</li>)}</ul>
  </div>;
}

function ExamEditor({ draft }) {
  const { data, t, pick, lang, errorText, readOnly } = useWorkspace(), action = useAction();
  const [edits, setEdits] = useState(null), [variant, setVariant] = useState('A');
  const [exportBusy, setExportBusy] = useState(false), [exportError, setExportError] = useState(null);
  const [openIds, setOpenIds] = useState(() => (draft.questions?.[0]?.id ? [draft.questions[0].id] : []));
  const rag = draft.provenance === 'rag';
  const version = draft.editVersion ?? 0;
  const questions = edits?.questions ?? draft.questions;
  const dirty = Boolean(edits);
  const changedElsewhere = rag && dirty && edits.version !== version;
  const ready = draft.status === 'reviewed' && !dirty;
  const totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
  const allOpen = questions.length > 0 && questions.every(q => openIds.includes(q.id));

  const toggleQuestion = id => setOpenIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  const toggleAll = () => setOpenIds(allOpen ? [] : questions.map(q => q.id));

  const modify = (id, patch) => setEdits(previous => ({
    version: previous?.version ?? version,
    questions: (previous?.questions ?? draft.questions).map(q => q.id === id ? { ...q, ...patch } : q),
    changed: new Set([...(previous?.changed ?? []), id]),
  }));

  function save(event) {
    event.preventDefault();
    if (rag && (!dirty || changedElsewhere)) return;
    const fields = rag
      ? { expectedVersion: edits.version, questionUpdates: questions.filter(q => edits.changed.has(q.id)) }
      : { questions };
    action.run('content.exam.edit', { draftId: draft.id, ...fields }, () => setEdits(null));
  }

  async function exportFile(format, audience) {
    if (exportBusy || !ready) return;
    setExportBusy(true);
    setExportError(null);
    try {
      const options = { lang, variant, audience, centerName: data?.center ? pick(data.center.name) : undefined };
      if (format === 'word') await exportExamWord(draft, options);
      else if (format === 'slides') await exportExamSlides(draft, options);
      else printExam(draft, options);
    } catch {
      setExportError({ code: 'EXPORT' });
    } finally {
      setExportBusy(false);
    }
  }

  return <section className="panel editor-panel studio-editor-panel">
    <div className="section-heading studio-editor-head">
      <div>
        <h2>{pick(draft.title)}</h2>
        <p>{questions.length} {t('questions', 'أسئلة')}{totalMarks > 0 ? ` · ${totalMarks} ${t('marks', 'درجة')}` : ''} · {rag
          ? t('Generated from a PDF · teacher review required', 'مولّدة من ملف PDF · تتطلب مراجعة المدرّس')
          : t('Demo bank · editable draft · teacher review required', 'بنك تجريبي · مسودة قابلة للتعديل · تتطلب مراجعة المدرّس')}</p>
      </div>
      <Status value={dirty ? 'draft' : draft.status} />
    </div>

    <form noValidate className="studio-editor-form" onSubmit={save}>
      {/* Sticky/Top Action & Export Bar so teacher never scrolls past all questions to save/review/print */}
      <div className="studio-sticky-bar">
        <div className="row-actions">
          {rag && (!dirty || changedElsewhere)
            ? <Button type="submit" disabled>{t('Save edits as draft', 'حفظ التعديلات كمسودة')}</Button>
            : <Submit action={action}>{t('Save edits as draft', 'حفظ التعديلات كمسودة')}</Submit>}
          <Button variant="secondary" disabled={dirty || action.busy || readOnly || draft.status === 'reviewed'}
            onClick={() => action.run('content.exam.review', { draftId: draft.id, ...(rag && { expectedVersion: version }) })}>
            {t('Mark teacher-reviewed', 'تأكيد مراجعة المدرّس')}
          </Button>
          <span className="studio-variant-inline">
            <label htmlFor="studio-variant-top">{t('Variant', 'النموذج')}</label>
            <select id="studio-variant-top" value={variant} onChange={event => setVariant(event.target.value)}>
              {['A', 'B', 'C'].map(value => <option key={value}>{value}</option>)}
            </select>
          </span>
        </div>

        <div className="studio-export-compact">
          <div className="studio-export-group">
            <span className="studio-export-label">{t('Student:', 'الطالب:')}</span>
            <Button variant="secondary" disabled={!ready || exportBusy} onClick={() => exportFile('print', 'student')}
              aria-label={t('Print / save PDF', 'طباعة / حفظ PDF') + ' · ' + t('student', 'الطالب')}>
              <Printer size={14} /> PDF
            </Button>
            <Button variant="ghost" disabled={!ready || exportBusy} onClick={() => exportFile('word', 'student')}
              aria-label={'Word · ' + t('student', 'الطالب')}>Word</Button>
            <Button variant="ghost" disabled={!ready || exportBusy} onClick={() => exportFile('slides', 'student')}
              aria-label={'PowerPoint · ' + t('student', 'الطالب')}>PPT</Button>
          </div>
          <div className="studio-export-group">
            <span className="studio-export-label">{t('Answer key:', 'الإجابة:')}</span>
            <Button variant="secondary" disabled={!ready || exportBusy} onClick={() => exportFile('print', 'key')}
              aria-label={t('Print / save PDF', 'طباعة / حفظ PDF') + ' · ' + t('answer key', 'نموذج الإجابة')}>
              <Printer size={14} /> PDF
            </Button>
            <Button variant="ghost" disabled={!ready || exportBusy} onClick={() => exportFile('word', 'key')}
              aria-label={'Word · ' + t('answer key', 'نموذج الإجابة')}>Word</Button>
            <Button variant="ghost" disabled={!ready || exportBusy} onClick={() => exportFile('slides', 'key')}
              aria-label={'PowerPoint · ' + t('answer key', 'نموذج الإجابة')}>PPT</Button>
          </div>
        </div>
      </div>

      {!ready && <p className="info-note">{t('Save any edits, then click "Mark teacher-reviewed" to unlock PDF, Word & PowerPoint exports. Variants B and C shuffle question order and MCQ choices.', 'احفظ أي تعديلات ثم اضغط "تأكيد مراجعة المدرّس" لتفعيل التصدير (PDF / Word / PPT). النماذج B وC تعيد ترتيب الأسئلة والاختيارات تلقائياً.')}</p>}
      {exportError && <p className="form-error" role="alert">{errorText(exportError)}</p>}
      <Feedback action={action} />
      {changedElsewhere && <div className="row-actions">
        <p role="alert" className="form-error">{t('A newer version of this draft was saved.', 'تم حفظ إصدار أحدث من هذه المسودة.')}</p>
        <Button variant="secondary" onClick={() => { setEdits(null); action.clear(); }}>{t('Load saved questions', 'تحميل الأسئلة المحفوظة')}</Button>
      </div>}

      <Shortfalls counts={draft.shortfalls} />

      <div className="studio-questions-toolbar">
        <strong>{t('Questions', 'الأسئلة')} ({questions.length})</strong>
        <Button variant="ghost" onClick={toggleAll}>
          {allOpen ? t('Collapse all', 'طي الكل') : t('Expand all', 'فتح الكل')}
        </Button>
      </div>

      <div className="studio-questions-list">
        {questions.map((q, i) => (
          <QuestionEditor
            key={q.id}
            question={q}
            number={i + 1}
            update={patch => modify(q.id, patch)}
            rag={rag}
            disabled={action.busy || readOnly}
            expanded={openIds.includes(q.id)}
            onToggle={() => toggleQuestion(q.id)}
          />
        ))}
      </div>
    </form>
  </section>;
}

function RagJobStatus({ job, onDraft }) {
  const { account, t, refresh } = useWorkspace();
  const actorId = account.id;
  const [observed, setObserved] = useState(null), [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const active = pendingJob(job);
  const jobId = job.id;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timeout, delay = 800;
    const next = () => {
      timeout = window.setTimeout(check, delay);
      delay = Math.min(delay * 2, 6400);
    };
    async function check() {
      try {
        const { job: result } = await ragApi.ragExamStatus(jobId, { actorId, signal: controller.signal });
        if (controller.signal.aborted) return;
        setError(null);
        setObserved(result);
        if (pendingJob(result)) next();
        else {
          if (result.draftId) onDraft(result.draftId);
          refresh();
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setError(error);
        if (pollRetryCodes.includes(error.code)) next();
        if (error.code === 'AUTH_REQUIRED') refresh();
      }
    }
    if (attempt) check();
    else next();
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [active, actorId, attempt, jobId, onDraft, refresh]);

  const current = active ? observed ?? job : job;
  const status = current.upstreamStatus ?? current.status;
  return <div className="feature-form">
    <p role="status"><Status value={status} label={status === 'succeeded' ? t('Succeeded', 'نجح') : undefined} /> {pendingJob(current) && (status === 'queued'
      ? t('Waiting to generate questions.', 'في انتظار بدء توليد الأسئلة.')
      : t('Generating questions from the PDF…', 'جارٍ توليد الأسئلة من ملف PDF…'))}</p>
    {current.status === 'failed' && current.failure && <RagProblem error={current.failure} />}
    {error && active && <><RagProblem error={error} />
      <div><Button variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t('Check status again', 'إعادة التحقق من الحالة')}</Button></div>
    </>}
  </div>;
}

function RagStudio() {
  const { account, data, date, grade: formatGrade, pick, readOnly, refresh, t } = useWorkspace();
  const actorId = account.id;
  const { config, error: configError, retry: retryConfig } = useRagConfig(actorId, refresh);
  const sources = data.materials.filter(isStoredMaterial);
  const requested = new URLSearchParams(location.hash.split('?')[1]).get('materialId');
  const [materialId, setMaterialId] = useState(() => sources.find(m => m.id === requested)?.id ?? sources[0]?.id ?? '');
  const [difficulty, setDifficulty] = useState('mixed');
  const [questionTypes, setQuestionTypes] = useState(['mcq']);
  const [count, setCount] = useState(3);
  const [selected, setSelected] = useState(''), [tracked, setTracked] = useState(null);
  const [submitting, setSubmitting] = useState(false), [submitError, setSubmitError] = useState(null);
  const submission = useRef(null), attempt = useRef(null);
  useEffect(() => () => submission.current?.abort(), [actorId]);

  const jobs = data.jobs.filter(j => j.source === 'rag');
  const ownJobs = jobs.filter(j => j.createdBy === actorId);
  const waiting = ownJobs.find(pendingJob);
  const job = tracked ? jobs.find(j => j.id === tracked.id) ?? tracked : waiting ?? ownJobs[0];
  const drafts = data.drafts.filter(d => d.kind === 'exam');
  const draft = drafts.find(d => d.id === selected) ?? drafts[0];
  const [showGenerator, setShowGenerator] = useState(() => Boolean(requested) || !drafts.length || Boolean(pendingJob(job)));
  const sourceId = sources.find(m => m.id === materialId)?.id ?? '';
  const canGenerate = !readOnly && !submitting && !pendingJob(job) && config?.generation && sourceId
    && questionTypes.length > 0 && Number.isInteger(count) && count >= 1 && count <= RAG_MAX_PER_TYPE;

  async function start(event) {
    event.preventDefault();
    if (!canGenerate || submission.current) return;
    const controller = new AbortController();
    submission.current = controller;
    setSubmitting(true);
    setSubmitError(null);
    const input = { materialId: sourceId, difficulty, questionTypes, count };
    const fingerprint = JSON.stringify(input);
    const previous = ownJobs.find(j => j.requestKey === attempt.current?.key);
    if (attempt.current?.fingerprint !== fingerprint || (previous && !pendingJob(previous))) {
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    }

    try {
      const { job } = await ragApi.ragStartExam(input, { actorId, idempotencyKey: attempt.current.key, signal: controller.signal });
      if (controller.signal.aborted) return;
      setTracked(job);
      if (job.draftId) setSelected(job.draftId);
      attempt.current = null;
      await refresh();
    } catch (error) {
      if (controller.signal.aborted) return;
      setSubmitError(error);
      await refresh();
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return <>
    <Heading title={t('AI studio', 'استوديو الاختبارات')}
      description={t('Generate exam questions from a PDF, review them, and export ready papers.', 'ولّد أسئلة اختبار من ملف PDF وراجعها وصدّرها جاهزة للطباعة.')}>
      {drafts.length > 0 && (
        <Button variant={showGenerator ? 'secondary' : 'primary'} onClick={() => setShowGenerator(v => !v)}>
          {showGenerator ? <ChevronUp size={16} /> : <Plus size={16} />}
          {showGenerator ? t('Hide generator', 'إخفاء التوليد') : t('Generate new exam', 'توليد اختبار جديد')}
        </Button>
      )}
    </Heading>
    <PreparationSteps hasSources={Boolean(sourceId)} draft={showGenerator ? drafts.find(item => item.id === job?.draftId && job?.materialId === sourceId) : draft} />

    {showGenerator && (
      <section className="panel generator-panel studio-generator-compact">
        <h2>{t('Generate an exam draft', 'توليد مسودة اختبار')}</h2>
        <form className="feature-form" onSubmit={start}>
          <div className="studio-gen-row">
            <Field label={t('Source PDF', 'ملف PDF المصدر')}>
              <select value={sourceId} required disabled={!sources.length || submitting} onChange={event => setMaterialId(event.target.value)}>
                <option value="">{t('Select a PDF', 'اختيار ملف PDF')}</option>
                {sources.map(m => <option key={m.id} value={m.id}>{pick(m.title)} · {formatGrade(m.grade)}</option>)}
              </select>
            </Field>
            <Field label={t('Difficulty', 'المستوى')}>
              <select value={difficulty} disabled={submitting} onChange={event => setDifficulty(event.target.value)}>
                <option value="foundation">{t('Foundation', 'أساسي')}</option>
                <option value="mixed">{t('Mixed', 'متنوع')}</option>
                <option value="challenge">{t('Challenge', 'متقدم')}</option>
              </select>
            </Field>
            <Field label={t('Questions / type', 'عدد الأسئلة / نوع')}>
              <input type="number" dir="ltr" min={1} max={RAG_MAX_PER_TYPE} required value={count} disabled={submitting}
                onChange={event => setCount(event.target.value === '' ? '' : event.target.valueAsNumber)} />
            </Field>
          </div>
          {!sources.length && <div><a className="btn btn-secondary" href="#materials">{t('Upload a source PDF', 'رفع ملف PDF مصدر')}</a></div>}
          <fieldset className="source-picker" disabled={submitting}>
            <legend>{t('Question types', 'أنواع الأسئلة')}</legend>
            {QUESTION_TYPES.map(type => <label key={type}><input type="checkbox" checked={questionTypes.includes(type)}
              onChange={event => setQuestionTypes(event.target.checked ? [...questionTypes, type] : questionTypes.filter(value => value !== type))} />
              {pick(QUESTION_TYPE_LABELS[type])}</label>)}
          </fieldset>
          <p role="status">{t('Total questions', 'إجمالي الأسئلة')} · {questionTypes.length * (Number(count) || 0)}</p>
          {configError && <><RagProblem error={configError} /><div><Button variant="secondary" onClick={retryConfig}>{t('Retry connection', 'إعادة الاتصال')}</Button></div></>}
          {config?.generation === false && <RagProblem error="AI_NOT_CONFIGURED" />}
          {submitError && submitError.code !== job?.failure && <RagProblem error={submitError} />}
          <div className="row-actions"><Button type="submit" disabled={!canGenerate} aria-busy={submitting}><Sparkles size={16} />
            {submitting ? t('Submitting PDF…', 'جارٍ إرسال ملف PDF…') : t('Generate draft', 'توليد المسودة')}
          </Button></div>
          {job && <RagJobStatus key={job.id} job={job} onDraft={setSelected} />}
        </form>
      </section>
    )}

    {!!drafts.length && (
      <div className="studio-draft-switcher">
        <Field label={`${t('Saved exam drafts', 'مسودات الاختبارات المحفوظة')} (${drafts.length})`}>
          <select value={draft?.id ?? ''} onChange={event => setSelected(event.target.value)}>
            {drafts.map(d => <option key={d.id} value={d.id}>{pick(d.title)} · {date(d.createdAt, true)}</option>)}
          </select>
        </Field>
      </div>
    )}
    {draft && <ExamEditor key={draft.id} draft={draft} />}
    {!!jobs.length && <details className="panel feature-card">
      <summary>{t('Generation job history', 'سجل مهام التوليد')}</summary>
      {jobs.map(j => <div className="row-actions" key={j.id}>
        <Status value={j.status} label={j.status === 'succeeded' ? t('Succeeded', 'نجح') : undefined} /><span>{date(j.completedAt ?? j.createdAt, true)}</span>
        {j.failure && <RagProblem error={j.failure} />}
        {j.id !== job?.id && pendingJob(j) && <Button variant="secondary" onClick={() => setTracked(j)}>
          {t('Track this job', 'متابعة هذه المهمة')}
        </Button>}
        {j.draftId && <Button variant="secondary" onClick={() => setSelected(j.draftId)}>
          {t('Open draft', 'فتح المسودة')}
        </Button>}
      </div>)}
    </details>}
  </>;
}

export function Studio() {
  return useWorkspace().isDemo ? <DemoStudio /> : <RagStudio />;
}

function DemoStudio() {
  const { data, t, pick, errorText, date, grade: formatGrade } = useWorkspace(), action = useAction();
  const requested = new URLSearchParams(location.hash.split('?')[1]).get('materialId');
  const [config, setConfig] = useState({ materialIds: [requested || 'm1'], subject: 'physics', grade: data.materials.find(m => m.id === requested)?.grade || '12', topic: 'all', difficulty: 'mixed', questionType: 'mcq', count: 3 });
  const [selected, setSelected] = useState(''); const draft = data.drafts.find(d => d.id === selected && d.kind === 'exam') || data.drafts.find(d => d.kind === 'exam');
  const set = key => e => setConfig({ ...config, [key]: key === 'count' ? Number(e.target.value) : e.target.value });
  return <><Heading title={t('AI studio', 'استوديو الذكاء الاصطناعي')} description={t('Prepare, edit, review. Keep your judgment in the loop.', 'جهّز وعدّل وراجع. القرار للمعلم.')}><span className="record-status"><Sparkles size={14} />{t('Demo bank · no connected model', 'بنك تجريبي · لا يوجد موديل متصل')}</span></Heading><ContextBanner image="educator" title={t('Your next exam starts with a good source.', 'اختبارك الجاي يبدأ بمصدر كويس.')} description={t('Choose a source, build an exam draft, then review before exporting.', 'اختر مصدرك، جهّز مسودة اختبار، وراجعها قبل التصدير.')} /><PreparationSteps hasSources={config.materialIds.length > 0} draft={draft} />
      <section className="panel generator-panel"><h2>{t('Prepare an exam draft', 'جهّز مسودة اختبار')}</h2><form noValidate className="feature-form" onSubmit={e => { e.preventDefault(); action.run('content.generate', { ...config, purpose: 'exam' }, result => { const latest = result.data.drafts.find(d => d.kind === 'exam'); if (result.data.jobs[0]?.status === 'succeeded') setSelected(latest?.id || ''); }); }}>
        <fieldset className="source-picker"><legend>{t('Ready materials', 'المذكرات الجاهزة')}</legend>{data.materials.filter(m => m.status === 'ready').map(m => <label key={m.id}><input type="checkbox" checked={config.materialIds.includes(m.id)} onChange={e => setConfig({ ...config, materialIds: e.target.checked ? [...config.materialIds, m.id] : config.materialIds.filter(x => x !== m.id) })} />{pick(m.title)} · {formatGrade(m.grade)}</label>)}</fieldset><div className="choice-grid"><Field label={t('Subject', 'المادة')}><select value={config.subject} onChange={set('subject')}><option value="physics">{t('Physics', 'الفيزياء')}</option></select></Field><Field label={t('Grade', 'الصف')}><select value={config.grade} onChange={set('grade')}><option value="12">{formatGrade('12')}</option><option value="11">{formatGrade('11')}</option></select></Field><Field label={t('Topic', 'الموضوع')}><select value={config.topic} onChange={set('topic')}><option value="all">{t('All selected topics', 'كل الموضوعات المحددة')}</option>{data.materials.filter(m => config.materialIds.includes(m.id)).map(m => <option key={m.id} value={m.id}>{pick(m.title)}</option>)}</select></Field><Field label={t('Difficulty', 'المستوى')}><select value={config.difficulty} onChange={set('difficulty')}><option value="mixed">{t('Mixed', 'متنوع')}</option><option value="foundation">{t('Conceptual · demo rule', 'مفاهيمي · قاعدة ديمو')}</option><option value="challenge">{t('Numerical · demo rule', 'مسائل رقمية · قاعدة ديمو')}</option></select></Field><Field label={t('Question type', 'نوع الأسئلة')}><select value={config.questionType} onChange={set('questionType')}><option value="mcq">{t('Multiple choice', 'اختيار من متعدد')}</option></select></Field><Field label={t('Question count', 'عدد الأسئلة')}><input type="number" min={1} max={50} required value={config.count} onChange={set('count')} /></Field></div><p className="info-note">{t('The bank has 5 motion, 3 electricity and 1 waves question. Difficulty uses a numeric-text demo rule, not calibrated pedagogy. Unsupported requests fail explicitly.', 'البنك فيه 5 أسئلة حركة و3 كهربية وسؤال موجات. المستوى مبني على وجود أرقام كنموذج توضيحي وليس معايرة تربوية. الطلب غير المدعوم يظهر كفشل.')}</p><Feedback action={action} /><Submit action={action}>{t('Generate draft · demo', 'تجهيز مسودة · تجريبي')}</Submit>
        {data.jobs[0]?.status === 'failed' && <p className="form-error" role="alert">{errorText(data.jobs[0].failure)}</p>}
      </form></section>{data.drafts.some(d => d.kind === 'exam') && <div className="studio-draft-switcher"><Field label={t('Saved exam drafts', 'مسودات الاختبارات المحفوظة')}><select value={draft?.id || ''} onChange={e => setSelected(e.target.value)}>{data.drafts.filter(d => d.kind === 'exam').map(d => <option key={d.id} value={d.id}>{pick(d.title)} · {date(d.createdAt, true)}</option>)}</select></Field></div>}{draft ? <ExamEditor key={draft.id} draft={draft} /> : <NoRecords action={t('Choose ready materials', 'اختيار مذكرات جاهزة')} onAction={() => { location.hash = 'materials'; }} />}
      <details className="panel feature-card"><summary>{t('Generation job history', 'سجل مهام التوليد')}</summary>{data.jobs.map(job => <p key={job.id}><Status value={job.status} /> · {date(job.completedAt, true)} · {job.failure ? errorText(job.failure) : t('Demo bank draft created', 'تم إنشاء مسودة من البنك التجريبي')}</p>)}</details>
  </>;
}
