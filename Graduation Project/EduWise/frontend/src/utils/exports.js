import { QUESTION_TYPE_LABELS, examVariant } from '../domain/content.js';
import { outstanding, questionType, requireRule } from '../domain/workspace.js';

export const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function saveFile(blob, filename) { const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
export const csvCell = value => `"${(/^[\s]*[=+\-@]/u.test(String(value)) ? "'" : '') + String(value).replaceAll('"', '""')}"`;
export function exportStudentCsv(students, state, { pick, money, t }) {
  const rows = [[t('Code', 'الكود'), t('English name', 'الاسم بالإنجليزية'), t('Arabic name', 'الاسم بالعربية'), t('Phone', 'التليفون'), t('Status', 'الحالة'), t('Groups', 'المجموعات')], ...students.map(s => [s.code, s.name[0], s.name[1], s.phone, s.status === 'active' ? t('Active', 'نشط') : t('Archived', 'مؤرشف'), state.enrollments.filter(e => e.studentId === s.id).map(e => pick(state.groups.find(g => g.id === e.groupId)?.name)).join(' / ')])];
  saveFile(new Blob(['\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'EduFlow-students.csv');
}
export function examExportModel(draft, { lang = 'en', variant = 'A', audience = 'student' } = {}) {
  requireRule(draft?.kind === 'exam' && draft.status === 'reviewed', 'REVIEW_REQUIRED');
  requireRule(['student', 'key'].includes(audience));
  const ar = lang === 'ar', pick = pair => pair[ar ? 1 : 0];
  const questions = examVariant(draft.questions, variant);
  const subtitle = ar ? `نموذج ${variant} · ${audience === 'student' ? 'نسخة الطالب' : 'نموذج الإجابة · نسخة المدرّس'}` : `Variant ${variant} · ${audience === 'student' ? 'Student copy' : 'Answer key · teacher copy'}`;
  const letter = (q, id) => String.fromCharCode(65 + q.choices.findIndex(c => c.id === id));
  // Student projection deliberately contains no answer IDs, explanations, or key metadata.
  if (!draft.questions.some(q => q.type !== undefined)) return {
    lang, variant, audience, title: pick(draft.title), subtitle,
    note: ar ? 'محتوى بنك تجريبي تمت مراجعته من المدرّس · ليست أسئلة جديدة لكل نموذج' : 'Teacher-reviewed demo bank · variants shuffle existing questions and choices',
    items: questions.map((q, i) => audience === 'student' ? { number: i + 1, text: pick(q.text), choices: q.choices.map((c, j) => `${String.fromCharCode(65 + j)}) ${pick(c.label)}`) } : { number: i + 1, text: pick(q.text), answer: letter(q, q.correctChoiceId), explanation: pick(q.explanation) }),
  };
  // Typed questions (AI drafts): sections by type, marks, and a model answer where there are no options.
  const marks = q => q.marks === undefined ? '' : ar ? ` (الدرجة: ${q.marks})` : ` (${q.marks} ${q.marks === 1 ? 'mark' : 'marks'})`;
  return {
    lang, variant, audience, title: pick(draft.title), subtitle, creator: 'EduFlow AI',
    note: ar ? 'مسودة ذكاء اصطناعي من ملف PDF مرفوع، راجعها المدرّس · النماذج تعيد ترتيب نفس الأسئلة' : 'Teacher-reviewed AI draft from an uploaded PDF · variants reorder the same questions',
    items: questions.map((q, i) => {
      const type = questionType(q);
      const item = { number: i + 1, type, typeLabel: pick(QUESTION_TYPE_LABELS[type]), section: i === 0 || questionType(questions[i - 1]) !== type, text: pick(q.text) + marks(q) };
      if (audience === 'student') {
        if (type === 'mcq') return { ...item, choices: q.choices.map((c, j) => `${String.fromCharCode(65 + j)}) ${pick(c.label)}`) };
        if (type === 'true_false') return { ...item, choices: [ar ? 'صح / خطأ' : 'True / False'] };
        return { ...item, lines: { short_answer: 2, fill_blank: 1, descriptive: 5 }[type] };
      }
      if (type === 'mcq') return { ...item, answer: `${letter(q, q.correctChoiceId)}) ${pick(q.choices.find(c => c.id === q.correctChoiceId).label)}`, explanation: q.explanation ? pick(q.explanation) : '' };
      if (type === 'true_false') return { ...item, answer: q.correct ? (ar ? 'صح' : 'True') : (ar ? 'خطأ' : 'False'), explanation: q.answer ? pick(q.answer) : '' };
      return { ...item, answer: pick(q.answer), modelAnswer: true };
    }),
  };
}
const WRITING_LINE = '________________________________________';
function itemLines(item, audience, ar) {
  if (!item.type) return audience === 'student' ? [item.text, ...item.choices] : [item.text, `${ar ? 'الإجابة' : 'Answer'}: ${item.answer}`, item.explanation];
  if (audience === 'student') return [item.text, ...(item.choices ?? Array(item.lines).fill(WRITING_LINE))];
  const label = item.modelAnswer ? (ar ? 'الإجابة النموذجية' : 'Model answer') : (ar ? 'الإجابة' : 'Answer');
  return [item.text, `${label}: ${item.answer}`, ...(item.explanation ? [item.explanation] : [])];
}

const EDUFLOW_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="7 13 79 70" width="38" height="34" aria-hidden="true"><path d="m13 19 31 29-31 29V59l12-11-12-11V19Z" fill="#315DA8"/><path d="m37 19 31 29-31 29V59l12-11-12-11V19Z" fill="#315DA8"/><path d="m62 31 18 17-18 17V31Z" fill="#F2B880"/></svg>`;

function splitStemAndMarks(rawText) {
  const match = String(rawText || '').match(/^(.*?)\s*\((?:(\d+(?:\.\d+)?)\s*marks?|الدرجة:\s*(\d+(?:\.\d+)?))\)\s*$/u);
  if (!match) return { stem: String(rawText || ''), markValue: null, markText: '' };
  const val = Number(match[2] ?? match[3]);
  const fullParen = rawText.slice(match[1].length).trim().replace(/^\(|\)$/g, '');
  return { stem: match[1].trim(), markValue: Number.isFinite(val) ? val : null, markText: fullParen };
}

function renderStudentChoices(choices, ar) {
  if (!choices?.length) return '';
  if (choices.length === 1 && /^(True \/ False|صح \/ خطأ)$/u.test(choices[0])) {
    const tf = ar ? [['صح', 'أ'], ['خطأ', 'ب']] : [['True', 'T'], ['False', 'F']];
    return `<div class="choices-grid two-col">${tf.map(([label, badge]) => `<div class="choice-pill"><span class="choice-letter">${badge}</span><span class="choice-body" dir="auto">${escapeHtml(label)}</span></div>`).join('')}</div>`;
  }
  const longOption = choices.some(c => String(c).length > 44);
  const gridClass = !longOption && choices.length >= 2 && choices.length <= 4 ? 'choices-grid two-col' : 'choices-grid single-col';
  return `<div class="${gridClass}">${choices.map((c, idx) => {
    const m = String(c).match(/^([A-Z])\)\s*(.*)$/u);
    const letter = m ? m[1] : String.fromCharCode(65 + idx);
    const body = m ? m[2] : String(c);
    return `<div class="choice-pill"><span class="choice-letter" dir="ltr">${escapeHtml(letter)}</span><span class="choice-body" dir="auto">${escapeHtml(body)}</span></div>`;
  }).join('')}</div>`;
}

export function buildExamPrintHtml(model, { centerName } = {}) {
  const ar = model.lang === 'ar';
  const isKey = model.audience === 'key';
  const workspaceTitle = centerName || (ar ? 'منصة EduFlow AI التعليمية' : 'EduFlow AI Learning Center');
  const parsedItems = model.items.map(item => ({ item, ...splitStemAndMarks(item.text) }));
  const totalMarks = parsedItems.reduce((sum, entry) => sum + (entry.markValue ?? 0), 0);
  const marksLabel = totalMarks > 0
    ? (ar ? `${totalMarks} درجة` : `${totalMarks} ${totalMarks === 1 ? 'mark' : 'marks'}`)
    : '';
  const questionCountLabel = ar ? `${model.items.length} سؤال` : `${model.items.length} ${model.items.length === 1 ? 'question' : 'questions'}`;
  const variantLabel = ar ? `نموذج ${escapeHtml(model.variant)}` : `Variant ${escapeHtml(model.variant)}`;
  const audienceLabel = isKey
    ? (ar ? 'نموذج الإجابة · للمدرّس' : 'Teacher Answer Key')
    : (ar ? 'نسخة الطالب' : 'Student Copy');

  const bodyItems = parsedItems.map(({ item, stem, markText }) => {
    const sectionBanner = item.section
      ? `<div class="section-divider"><span>${escapeHtml(item.typeLabel)}</span></div>`
      : '';

    let answerArea = '';
    if (isKey) {
      const answerPrefix = item.modelAnswer
        ? (ar ? 'الإجابة النموذجية' : 'Model answer')
        : (ar ? 'الإجابة الصحيحة' : 'Correct answer');
      answerArea = `
        <div class="key-box">
          <div class="key-answer"><strong>${escapeHtml(answerPrefix)}:</strong> <span dir="auto">${escapeHtml(item.answer)}</span></div>
          ${item.explanation ? `<div class="key-explanation" dir="auto">${escapeHtml(item.explanation)}</div>` : ''}
        </div>`;
    } else if (item.choices?.length) {
      answerArea = renderStudentChoices(item.choices, ar);
    } else if (item.lines) {
      answerArea = `<div class="writing-area" aria-label="${ar ? 'مساحة الإجابة' : 'Answer space'}">${Array.from({ length: item.lines }).map(() => '<div class="writing-line"></div>').join('')}</div>`;
    }

    return `${sectionBanner}
      <article class="question-card">
        <div class="question-top">
          <span class="q-badge" dir="ltr">${item.number}</span>
          <p class="q-stem" dir="auto">${escapeHtml(stem)}</p>
          ${markText ? `<span class="q-marks">${escapeHtml(markText)}</span>` : ''}
        </div>
        ${answerArea}
      </article>`;
  }).join('');

  return `<!doctype html>
<html lang="${escapeHtml(model.lang)}" dir="${ar ? 'rtl' : 'ltr'}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(model.title)} · ${escapeHtml(model.subtitle)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" rel="stylesheet" />
  <style>
    :root {
      --ef-primary: #315DA8;
      --ef-navy: #14243B;
      --ef-primary-soft: #D8E2FF;
      --ef-on-primary-soft: #001A41;
      --ef-accent: #F2B880;
      --ef-accent-ink: #301400;
      --ef-success: #276443;
      --ef-success-soft: #D5EDDD;
      --ef-success-ink: #123723;
      --ef-surface: #FFFFFF;
      --ef-surface-low: #F4F6FC;
      --ef-bg: #EEF2FA;
      --ef-border: #D2DAE8;
      --ef-muted: #515B6D;
    }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body {
      margin: 0;
      padding: 0 16px 40px;
      background: var(--ef-bg);
      color: var(--ef-navy);
      font-family: ${ar ? "'IBM Plex Sans Arabic', 'DM Sans', 'Segoe UI', Tahoma, sans-serif" : "'DM Sans', 'IBM Plex Sans Arabic', 'Segoe UI', Arial, sans-serif"};
      line-height: 1.7;
    }
    .toolbar {
      position: sticky;
      top: 12px;
      z-index: 30;
      max-width: 210mm;
      margin: 14px auto 18px;
      padding: 12px 18px;
      background: var(--ef-navy);
      color: #FFFFFF;
      border-radius: 14px;
      box-shadow: 0 8px 24px rgba(20, 36, 59, 0.22);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
    }
    .toolbar-meta { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
    .toolbar-meta strong { font-size: 13px; font-weight: 700; }
    .toolbar-meta span { color: #C6D3EB; font-size: 11px; }
    .toolbar-btn {
      appearance: none;
      border: 0;
      border-radius: 999px;
      padding: 10px 20px;
      background: var(--ef-primary);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      box-shadow: 0 2px 8px rgba(49, 93, 168, 0.35);
    }
    .toolbar-btn:hover { background: #3D6DC0; }
    .sheet {
      max-width: 210mm;
      margin: 0 auto;
      background: var(--ef-surface);
      border: 1px solid var(--ef-border);
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 6px 28px rgba(20, 36, 59, 0.08);
    }
    .accent-bar {
      height: 7px;
      background: linear-gradient(90deg, var(--ef-primary) 0%, var(--ef-primary) 72%, var(--ef-accent) 72%, var(--ef-accent) 100%);
    }
    .sheet-inner { padding: 24px 28px 28px; }
    .exam-header {
      border: 1px solid var(--ef-border);
      border-radius: 14px;
      background: linear-gradient(180deg, #F8FAFF 0%, #FFFFFF 100%);
      padding: 18px 20px;
      margin-bottom: 18px;
    }
    .brand-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--ef-border);
    }
    .brand-lockup { display: flex; align-items: center; gap: 11px; }
    .brand-text { display: flex; flex-direction: column; gap: 1px; }
    .brand-wordmark {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-family: 'Plus Jakarta Sans', 'IBM Plex Sans Arabic', sans-serif;
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.6px;
      color: var(--ef-navy);
      line-height: 1.1;
    }
    .brand-wordmark .flow { color: var(--ef-primary); }
    .brand-wordmark sup {
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.04em;
      background: var(--ef-accent);
      color: var(--ef-accent-ink);
      padding: 2px 6px;
      border-radius: 999px;
      vertical-align: top;
    }
    .center-name { font-size: 12px; font-weight: 600; color: var(--ef-muted); }
    .badge-cluster { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 4px 11px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid transparent;
    }
    .pill-variant { background: var(--ef-primary-soft); color: var(--ef-on-primary-soft); }
    .pill-student { background: #EEF2FA; color: var(--ef-navy); border-color: var(--ef-border); }
    .pill-key { background: var(--ef-success-soft); color: var(--ef-success-ink); border-color: #B4DCC1; }
    .pill-meta { background: #FFF7EC; color: #7C4414; border-color: #F2D2A9; }
    .title-block { padding-top: 14px; }
    .title-block h1 {
      margin: 0;
      font-family: ${ar ? "'IBM Plex Sans Arabic', 'Plus Jakarta Sans', sans-serif" : "'Plus Jakarta Sans', 'IBM Plex Sans Arabic', sans-serif"};
      font-size: 22px;
      font-weight: 800;
      color: var(--ef-navy);
      line-height: 1.35;
    }
    .title-block .subtitle { margin: 4px 0 0; font-size: 13px; font-weight: 600; color: var(--ef-primary); }
    .title-block .note { margin: 6px 0 0; font-size: 11px; color: var(--ef-muted); }
    .student-box {
      display: grid;
      grid-template-columns: 1.8fr 1fr 1fr 1fr;
      gap: 10px;
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px dashed var(--ef-border);
    }
    .student-field {
      border: 1px solid var(--ef-border);
      background: #FFFFFF;
      border-radius: 9px;
      padding: 7px 10px;
      min-height: 46px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .student-field span { font-size: 10px; font-weight: 700; color: var(--ef-muted); }
    .student-field .blank-line { border-bottom: 1px dotted #94A3B8; height: 15px; }
    .student-field.score-box { background: #F8FAFF; border-color: #B7C7E4; text-align: center; }
    .student-field.score-box strong { font-size: 13px; color: var(--ef-primary); }
    .key-banner {
      margin-top: 12px;
      padding: 9px 13px;
      border-radius: 10px;
      background: var(--ef-success-soft);
      color: var(--ef-success-ink);
      font-size: 12px;
      font-weight: 600;
      border-inline-start: 4px solid var(--ef-success);
    }
    .section-divider {
      margin: 20px 0 12px;
      padding: 7px 14px;
      border-radius: 9px;
      background: var(--ef-surface-low);
      border-inline-start: 4px solid var(--ef-primary);
      font-size: 13px;
      font-weight: 700;
      color: var(--ef-navy);
      break-after: avoid;
    }
    .question-card {
      border: 1px solid var(--ef-border);
      border-radius: 12px;
      background: #FFFFFF;
      padding: 14px 16px;
      margin-bottom: 12px;
      break-inside: avoid;
    }
    .question-top {
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    .q-badge {
      display: inline-grid;
      place-items: center;
      min-width: 26px;
      height: 26px;
      padding: 0 7px;
      border-radius: 8px;
      background: var(--ef-primary);
      color: #FFFFFF;
      font-family: 'Plus Jakarta Sans', sans-serif;
      font-size: 12px;
      font-weight: 700;
      flex-shrink: 0;
      margin-top: 2px;
    }
    .q-stem {
      margin: 0;
      flex: 1;
      font-size: 14px;
      font-weight: 600;
      color: var(--ef-navy);
      white-space: pre-wrap;
      unicode-bidi: plaintext;
    }
    .q-marks {
      flex-shrink: 0;
      font-size: 11px;
      font-weight: 700;
      color: var(--ef-primary);
      background: #EEF3FC;
      border: 1px solid #C9D8F5;
      padding: 3px 9px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .choices-grid {
      display: grid;
      gap: 8px;
      margin-top: 11px;
      padding-inline-start: 36px;
    }
    .choices-grid.two-col { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .choices-grid.single-col { grid-template-columns: 1fr; }
    .choice-pill {
      display: flex;
      align-items: flex-start;
      gap: 9px;
      padding: 8px 11px;
      border: 1px solid var(--ef-border);
      border-radius: 9px;
      background: #FAFCFF;
      font-size: 13px;
    }
    .choice-letter {
      display: inline-grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      border: 1.5px solid var(--ef-primary);
      color: var(--ef-primary);
      font-size: 11px;
      font-weight: 800;
      flex-shrink: 0;
      margin-top: 1px;
    }
    .choice-body { flex: 1; color: var(--ef-navy); unicode-bidi: plaintext; }
    .writing-area { margin-top: 10px; padding-inline-start: 36px; display: flex; flex-direction: column; gap: 4px; }
    .writing-line { height: 24px; border-bottom: 1.5px dashed #B5C1D6; }
    .key-box {
      margin-top: 11px;
      margin-inline-start: 36px;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid #B6DFC3;
    }
    .key-answer {
      background: var(--ef-success-soft);
      color: var(--ef-success-ink);
      padding: 8px 12px;
      font-size: 13px;
    }
    .key-explanation {
      background: var(--ef-surface-low);
      color: var(--ef-muted);
      padding: 8px 12px;
      font-size: 12px;
      border-top: 1px solid #DCE5DF;
    }
    .exam-footer {
      margin-top: 22px;
      padding-top: 14px;
      border-top: 1px solid var(--ef-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--ef-muted);
    }
    .footer-brand { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; color: var(--ef-navy); }
    .footer-brand svg { width: 18px; height: 16px; }
    @media (max-width: 640px) {
      .sheet-inner { padding: 16px; }
      .student-box, .choices-grid.two-col { grid-template-columns: 1fr; }
      .choices-grid, .writing-area, .key-box { padding-inline-start: 0; margin-inline-start: 0; }
    }
    @media print {
      @page { size: A4; margin: 11mm 12mm; }
      body { background: #FFFFFF; padding: 0; }
      .no-print { display: none !important; }
      .sheet { box-shadow: none; border: 0; border-radius: 0; max-width: none; }
      .sheet-inner { padding: 12px 4px 8px; }
      .question-card { box-shadow: none; border-color: #CBD5E1; }
    }
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <div class="toolbar-meta">
      <strong>${escapeHtml(workspaceTitle)} · ${escapeHtml(model.subtitle)}</strong>
      <span>${ar ? 'تلميح: فعّل خيار "رسومات الخلفية / Background graphics" عند الحفظ كـ PDF' : 'Tip: keep "Background graphics" checked in the print dialog to preserve colors'}</span>
    </div>
    <button id="print" class="toolbar-btn" type="button">
      ${ar ? 'طباعة / حفظ كملف PDF' : 'Print / Save as PDF'}
    </button>
  </div>

  <main class="sheet">
    <div class="accent-bar"></div>
    <div class="sheet-inner">
      <header class="exam-header">
        <div class="brand-row">
          <div class="brand-lockup">
            ${EDUFLOW_MARK_SVG}
            <div class="brand-text">
              <span class="brand-wordmark" dir="ltr">Edu<span class="flow">Flow</span><sup>AI</sup></span>
              <span class="center-name">${escapeHtml(workspaceTitle)}</span>
            </div>
          </div>
          <div class="badge-cluster">
            <span class="pill pill-variant">${variantLabel}</span>
            <span class="pill ${isKey ? 'pill-key' : 'pill-student'}">${escapeHtml(audienceLabel)}</span>
            <span class="pill pill-meta">${escapeHtml(questionCountLabel)}${marksLabel ? ` · ${escapeHtml(marksLabel)}` : ''}</span>
          </div>
        </div>

        <div class="title-block">
          <h1 dir="auto">${escapeHtml(model.title)}</h1>
          <p class="subtitle">${escapeHtml(model.subtitle)}</p>
          <p class="note">${escapeHtml(model.note)}</p>
        </div>

        ${isKey ? `
          <div class="key-banner">
            ${ar ? 'نسخة نموذج الإجابة والشرح للمدرّس · معتمدة بعد المراجعة' : 'Teacher-reviewed answer key with explanations · Do not distribute with student papers'}
          </div>
        ` : `
          <div class="student-box">
            <div class="student-field"><span>${ar ? 'اسم الطالب' : 'Student Name'}</span><div class="blank-line"></div></div>
            <div class="student-field"><span>${ar ? 'كود الطالب' : 'Student Code'}</span><div class="blank-line"></div></div>
            <div class="student-field"><span>${ar ? 'المجموعة / التاريخ' : 'Group / Date'}</span><div class="blank-line"></div></div>
            <div class="student-field score-box"><span>${ar ? 'الدرجة' : 'Score'}</span><strong>${totalMarks > 0 ? `/ ${totalMarks}` : '____'}</strong></div>
          </div>
        `}
      </header>

      <section aria-label="${ar ? 'الأسئلة' : 'Questions'}">
        ${bodyItems}
      </section>

      <footer class="exam-footer">
        <span class="footer-brand">${EDUFLOW_MARK_SVG}<span>EduFlow AI · ${escapeHtml(workspaceTitle)}</span></span>
        <span>${variantLabel} · ${escapeHtml(audienceLabel)}</span>
      </footer>
    </div>
  </main>
</body>
</html>`;
}

export function printExam(draft, options = {}) {
  const model = examExportModel(draft, options);
  const popup = window.open('', '_blank'); if (!popup) throw new Error('EXPORT');
  popup.document.write(buildExamPrintHtml(model, { centerName: options.centerName }));
  popup.document.close();
  const printBtn = popup.document.getElementById('print');
  if (printBtn) printBtn.onclick = () => popup.print();
  return popup;
}
export async function exportExamWord(draft, options) {
  const model = examExportModel(draft, options), ar = model.lang === 'ar';
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import('docx');
  const paragraph = (text, heading) => new Paragraph({ bidirectional: ar, heading, spacing: { after: 150 }, children: text.split(/([A-Za-z0-9][A-Za-z0-9\s=×÷+²Ω/λ.()-]*)/g).filter(Boolean).map(part => new TextRun({ text: part, font: 'Arial', size: 24, rightToLeft: ar && /[\u0600-\u06ff]/.test(part) })) });
  const children = [paragraph(model.title, HeadingLevel.TITLE), paragraph(model.subtitle, HeadingLevel.HEADING_1), paragraph(model.note)];
  model.items.forEach(item => { if (item.section) children.push(paragraph(item.typeLabel, HeadingLevel.HEADING_1)); children.push(paragraph(`${item.number}. ${item.text}`, HeadingLevel.HEADING_2)); itemLines(item, model.audience, ar).slice(1).forEach(line => children.push(paragraph(line))); });
  const blob = await Packer.toBlob(new Document({ creator: model.creator ?? 'EduFlow AI · demo', sections: [{ properties: {}, children }] }));
  saveFile(blob, `EduFlow-${model.audience}-${model.variant}-${model.lang}.docx`);
}
export async function exportExamSlides(draft, options) {
  const model = examExportModel(draft, options), ar = model.lang === 'ar';
  const { default: PptxGenJS } = await import('pptxgenjs'); const ppt = new PptxGenJS(); ppt.layout = 'LAYOUT_WIDE'; ppt.author = model.creator ?? 'EduFlow AI · demo'; ppt.subject = model.subtitle; ppt.lang = ar ? 'ar-EG' : 'en-GB';
  const content = [{ title: model.title, body: `${model.subtitle}\n${model.note}` }, ...model.items.map(i => ({ title: i.typeLabel ? `${i.number}. ${i.typeLabel}` : `${i.number}.`, body: itemLines(i, model.audience, ar).join('\n') }))];
  content.forEach((item, i) => {
    const chunks = item.body.match(/[\s\S]{1,650}/g) || [''];
    chunks.forEach((body, part) => { const slide = ppt.addSlide(); slide.background = { color: i === 0 ? '14243B' : 'F8F9FF' }; const color = i === 0 ? 'FFFFFF' : '14243B'; slide.addText(`${item.title}${part ? ` (${part + 1})` : ''}`, { x: .6, y: .5, w: 12, h: .8, fontFace: 'Arial', fontSize: 25, color, rtlMode: ar, align: ar ? 'right' : 'left', fit: 'shrink' }); slide.addText(body, { x: .6, y: 1.6, w: 12, h: 4.7, fontFace: 'Arial', fontSize: 25, color, rtlMode: ar, align: ar ? 'right' : 'left', breakLine: false, fit: 'shrink' }); slide.addText(model.subtitle, { x: .6, y: 6.7, w: 12, h: .3, fontSize: 11, color, rtlMode: ar }); });
  });
  await ppt.writeFile({ fileName: `EduFlow-${model.audience}-${model.variant}-${model.lang}.pptx` });
}
