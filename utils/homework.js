// ============================================================
// UY VAZIFASI SAVOLLAR BILAN (imtihon emas — uy vazifasi)
// Saqlash: markaz qatoridagi telegramsettings.homework =
//   { assignments: [...], submissions: [...] }
// Assignment: {id, groupId, teacherId, title, description,
//   deadline (YYYY-MM-DD|null), allowEdit (bool),
//   questions: [{id, type:'test'|'short'|'written', text,
//     options:[..], correctIndex, correctText, points}],
//   createdAt, updatedAt}
// Submission: {id, assignmentId, studentId,
//   answers:{qid:{choice,text}}, status:'submitted'|'checked',
//   autoScore, maxScore, writtenGrades:{qid:{points,comment}},
//   totalScore (yozma tekshirilmaguncha null), percent,
//   grade (2..5), feedback, submittedAt, checkedAt, checkedBy}
// Avto-tekshirish serverda: test choice==correctIndex — to'liq
// ball; short muhim so'zlar borligiga qarab to'liq/qisman
// ball (tartib muhim emas), correctText bo'sh bo'lsa o'qituvchi tekshiradi
// (written kabi). To'g'ri javoblar o'quvchi/ota-ona brauzeriga
// HECH QACHON yuborilmaydi (faqat tekshirilganidan keyin
// ko'rsatilishi mumkin — sanitize shuni boshqaradi).
// Bu fayl to'rt backendda bir xil nusxada turishi kerak:
// CRM services/homework.js, qolganlarida utils/homework.js.
// ============================================================

function pick(obj, ...names) {
  if (!obj) return undefined;
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null) return obj[n];
  }
  return undefined;
}
function settingsOf(center) {
  let s = pick(center || {}, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
}
// settings.homework ni xavfsiz o'qish: buzilgan shakl bo'sh do'kon.
function homeworkOf(center) {
  const raw = settingsOf(center).homework;
  const store = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const assignments = (Array.isArray(store.assignments) ? store.assignments : [])
    .filter(a => a && typeof a === 'object' && a.id);
  const submissions = (Array.isArray(store.submissions) ? store.submissions : [])
    .filter(s => s && typeof s === 'object' && s.id && s.assignmentId && s.studentId);
  return { assignments, submissions };
}
function validDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function deadlineOf(a) {
  const d = a && a.deadline ? String(a.deadline).slice(0, 10) : null;
  return d && validDateStr(d) ? d : null;
}
function questionType(q) {
  const t = String((q && q.type) || 'test').toLowerCase();
  if (t === 'short') return 'short';
  if (t === 'written' || t === 'essay') return 'written';
  return 'test'; // 'test' va eski 'choice'
}
function pointsOf(q) {
  const n = Number(q && q.points);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 1;
}
function optionsOf(q) {
  return (Array.isArray(q && q.options) ? q.options : [])
    .map(o => String((o && typeof o === 'object') ? (o.text || '') : (o == null ? '' : o)));
}
function questionsOf(a) {
  return (Array.isArray(a && a.questions) ? a.questions : [])
    .filter(q => q && typeof q === 'object' && q.id);
}
function maxScoreOf(a) {
  return Math.round(questionsOf(a).reduce((s, q) => s + pointsOf(q), 0) * 100) / 100;
}
// Qisqa javob solishtirish: trim + kichik harf + bo'shliqlarni
// bitta qilish + apostrof variantlarini birlashtirish.
function normalizeText(v) {
  return String(v == null ? '' : v).replace(/[‘’`´]/g, "'")
    .trim().replace(/\s+/g, ' ').toLowerCase();
}
// Qisqa javob baholash: muhim so'zlar borligiga qaraladi.
// Tartib muhim emas ("ai si" = "si ai"), katta-kichik harf,
// tinish belgilari va ortiqcha bo'shliq e'tiborsiz, apostrof
// variantlari (o'/o‘/g') bir xil. Barcha muhim so'zlar bo'lsa
// to'liq ball, bir qismi bo'lsa o'sha nisbatda qisman ball.
// Ortiqcha so'zlar ballni kamaytirmaydi. Uzun so'zda kichik
// xato (typo) kechiriladi: 4+ harfda 1, 8+ harfda 2 harf farqi;
// qisqa so'z va sonlar faqat aniq mos kelsa hisoblanadi.
function answerTokens(v) {
  return String(v == null ? '' : v)
    .replace(/[‘’`´ʻʼ]/g, "'")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
function tokenMatches(key, given) {
  if (key === given) return true;
  if (key.length < 4 || /^\d+$/.test(key) || /^\d+$/.test(given)) return false;
  return editDistance(key, given) <= (key.length >= 8 ? 2 : 1);
}
// To'g'ri javob variantlariga nisbatan eng yaxshi nisbat 0..1.
function shortAnswerRatio(accepted, answer) {
  const given = answerTokens(answer);
  if (!given.length) return 0;
  let best = 0;
  for (const acc of (Array.isArray(accepted) ? accepted : [accepted])) {
    const keys = answerTokens(acc);
    if (!keys.length) continue;
    const pool = given.slice();
    const done = new Set();
    let matched = 0;
    // Avval aniq moslar, keyin typo bilan — aniq so'z typo
    // hisobiga sarflanib ketmasligi uchun.
    for (const pass of [0, 1]) {
      keys.forEach((key, ki) => {
        if (done.has(ki)) return;
        const idx = pool.findIndex(g => pass === 0 ? g === key : tokenMatches(key, g));
        if (idx >= 0) { pool.splice(idx, 1); matched += 1; done.add(ki); }
      });
    }
    best = Math.max(best, matched / keys.length);
    if (best === 1) break;
  }
  return best;
}
// Qo'lda tekshiriladigan savol: yozma, yoki to'g'ri javobi
// yozilmagan qisqa savol.
function needsManual(q) {
  const type = questionType(q);
  if (type === 'written') return true;
  if (type === 'short') return !normalizeText(q.correctText);
  return false;
}
function percentOf(score, maxScore) {
  if (score === null || score === undefined || !maxScore || maxScore <= 0) return null;
  return Math.round(Number(score) * 1000 / maxScore) / 10;
}
// Baho: >=85% 5, >=70% 4, >=50% 3, aks holda 2.
function gradeFromPercent(percent) {
  if (percent === null || percent === undefined || !Number.isFinite(Number(percent))) return null;
  const p = Number(percent);
  return p >= 85 ? 5 : p >= 70 ? 4 : p >= 50 ? 3 : 2;
}
// Kirish javoblarini yagona shaklga keltirish:
// {qid:{choice,text}} yoki [{questionId, choice, text|answer}].
function answersMap(input) {
  const map = {};
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') continue;
      const qid = String(item.questionId || item.id || '');
      if (!qid) continue;
      map[qid] = {
        choice: item.choice !== undefined ? item.choice
          : (typeof item.answer === 'number' ? item.answer : null),
        text: item.text !== undefined ? item.text
          : (typeof item.answer === 'string' ? item.answer : '')
      };
    }
  } else if (input && typeof input === 'object') {
    for (const [qid, v] of Object.entries(input)) {
      if (v && typeof v === 'object') {
        map[String(qid)] = {
          choice: v.choice !== undefined ? v.choice
            : (typeof v.answer === 'number' ? v.answer : null),
          text: v.text !== undefined ? v.text
            : (typeof v.answer === 'string' ? v.answer : '')
        };
      } else if (typeof v === 'number') {
        map[String(qid)] = { choice: v, text: '' };
      } else if (typeof v === 'string') {
        map[String(qid)] = { choice: null, text: v };
      }
    }
  }
  return map;
}
// Avto-tekshirish. Qaytaradi {error} yoki
// {answers, autoScore, maxScore, pendingCount,
//  perQuestion:{qid:{manual, correct(bool|null), earned(number|null)}}}
// O'quvchi yuborgan ball/izoh e'tiborga olinmaydi.
function autoCheck(assignment, input) {
  const given = answersMap(input);
  const answers = {};
  const perQuestion = {};
  let autoScore = 0, pendingCount = 0;
  for (const q of questionsOf(assignment)) {
    const qid = String(q.id);
    const type = questionType(q);
    const points = pointsOf(q);
    const raw = given[qid] || {};
    if (type === 'test') {
      let choice = raw.choice;
      choice = (choice === null || choice === undefined || choice === '') ? null : Number(choice);
      if (choice !== null && (!Number.isInteger(choice) || choice < 0 || choice >= optionsOf(q).length)) {
        return { error: 'Variant noto‘g‘ri tanlangan!' };
      }
      const correct = choice !== null && choice === Number(q.correctIndex);
      const earned = correct ? points : 0;
      answers[qid] = { choice, text: '' };
      perQuestion[qid] = { manual: false, correct, earned };
      autoScore += earned;
    } else if (type === 'short' && normalizeText(q.correctText)) {
      const text = String(raw.text == null ? '' : raw.text).slice(0, 500);
      const ratio = shortAnswerRatio([q.correctText], text);
      const correct = ratio === 1;
      const earned = Math.round(points * ratio * 100) / 100;
      answers[qid] = { choice: null, text };
      perQuestion[qid] = { manual: false, correct, earned,
        partial: ratio > 0 && ratio < 1, ratio };
      autoScore += earned;
    } else {
      // written yoki correctText siz short — o'qituvchi tekshiradi.
      const text = String(raw.text == null ? '' : raw.text)
        .slice(0, type === 'written' ? 10000 : 500);
      answers[qid] = { choice: null, text };
      perQuestion[qid] = { manual: true, correct: null, earned: null };
      pendingCount += 1;
    }
  }
  return {
    answers,
    autoScore: Math.round(autoScore * 100) / 100,
    maxScore: maxScoreOf(assignment),
    pendingCount,
    perQuestion
  };
}
// Yuborish/tahrirlash mumkinmi: muddat kuni oxirigacha (Toshkent
// sanasi bilan solishtiriladi). allowEdit=false va allaqachon
// yuborilgan bo'lsa tahrir yo'q; muddatdan keyin birinchi
// yuborish ham yo'q.
function canSubmit(assignment, existing, todayStr) {
  // Tekshirilgan (checked) bo'lsa tahrir yopiladi — allowEdit
  // yoqilgan va muddat tugamagan bo'lsa ham.
  if (existing && existing.status === 'checked') {
    return { ok: false, status: 409, error: 'Uy vazifasi tekshirilgan, endi javoblarni tahrirlab bo‘lmaydi.' };
  }
  if (existing && !(assignment && assignment.allowEdit === true)) {
    return { ok: false, status: 409, error: 'Bu uy vazifasi allaqachon yuborilgan, uni tahrirlash mumkin emas.' };
  }
  const deadline = deadlineOf(assignment);
  if (deadline && todayStr && String(todayStr) > deadline) {
    return { ok: false, status: 403, error: 'Uy vazifasi muddati tugagan (' + deadline + '). Endi yuborib bo‘lmaydi.' };
  }
  return { ok: true };
}
// Yangi submission yozuvi. Tahrirda o'qituvchi baholari/izohi
// bekor bo'ladi (javoblar o'zgardi — qayta tekshiriladi).
function buildSubmission({ assignment, studentId, checked, existing, nowIso, id }) {
  const pending = checked.pendingCount > 0;
  const totalScore = pending ? null : checked.autoScore;
  const percent = percentOf(totalScore, checked.maxScore);
  return {
    id: existing && existing.id ? String(existing.id) : String(id),
    assignmentId: String(assignment.id),
    studentId: String(studentId),
    answers: checked.answers,
    status: pending ? 'submitted' : 'checked',
    autoScore: checked.autoScore,
    maxScore: checked.maxScore,
    writtenGrades: {},
    totalScore,
    percent,
    grade: gradeFromPercent(percent),
    feedback: '',
    submittedAt: nowIso,
    checkedAt: pending ? null : nowIso,
    checkedBy: pending ? null : 'auto'
  };
}
function submissionFor(store, assignmentId, studentId) {
  const list = (store && store.submissions || []).filter(s =>
    String(s.assignmentId) === String(assignmentId) &&
    String(s.studentId) === String(studentId));
  if (!list.length) return null;
  return list.sort((a, b) =>
    String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))[0];
}
// Savolning o'quvchi/ota-onaga chiqadigan shakli: to'g'ri javob
// maydonlari YO'Q. reveal=true faqat tekshirilganidan keyin
// (o'quvchi o'z natijasini ko'rganda) beriladi.
function sanitizeQuestion(q, reveal) {
  const type = questionType(q);
  const out = {
    id: String(q.id),
    type,
    text: String(q.text || q.question || ''),
    points: pointsOf(q)
  };
  if (type === 'test') out.options = optionsOf(q);
  if (reveal) {
    if (type === 'test') {
      const ci = Number(q.correctIndex);
      out.correctIndex = Number.isInteger(ci) ? ci : null;
    }
    if (type === 'short' && normalizeText(q.correctText)) {
      out.correctText = String(q.correctText);
    }
  }
  return out;
}
function sanitizeAssignment(a, reveal) {
  return {
    id: String(a.id),
    groupId: String(a.groupId || ''),
    teacherId: String(a.teacherId || ''),
    title: String(a.title || ''),
    description: String(a.description || ''),
    deadline: deadlineOf(a),
    allowEdit: a.allowEdit === true,
    questions: questionsOf(a).map(q => sanitizeQuestion(q, reveal)),
    createdAt: a.createdAt || null,
    updatedAt: a.updatedAt || null
  };
}
// Submissionning xavfsiz ko'rinishi (faqat o'z egasiga chiqadi).
function submissionOut(sub) {
  if (!sub) return null;
  const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)))
    ? null : Math.round(Number(v) * 100) / 100;
  return {
    id: String(sub.id),
    assignmentId: String(sub.assignmentId),
    studentId: String(sub.studentId),
    answers: (sub.answers && typeof sub.answers === 'object') ? sub.answers : {},
    status: sub.status === 'checked' ? 'checked' : 'submitted',
    autoScore: num(sub.autoScore),
    maxScore: num(sub.maxScore),
    writtenGrades: (sub.writtenGrades && typeof sub.writtenGrades === 'object')
      ? sub.writtenGrades : {},
    totalScore: num(sub.totalScore),
    percent: num(sub.percent),
    grade: [2, 3, 4, 5].includes(Number(sub.grade)) ? Number(sub.grade) : null,
    feedback: String(sub.feedback || ''),
    submittedAt: sub.submittedAt || null,
    checkedAt: sub.checkedAt || null
  };
}
// Ro'yxat qatori: vazifa + shu o'quvchining holati/natijasi.
// status: 'not_submitted' | 'submitted' (tekshirilmoqda) | 'checked'
function assignmentSummary(a, sub, group, todayStr) {
  const deadline = deadlineOf(a);
  const status = !sub ? 'not_submitted'
    : sub.status === 'checked' ? 'checked' : 'submitted';
  const gate = canSubmit(a, sub, todayStr);
  return {
    id: String(a.id),
    groupId: String(a.groupId || ''),
    groupName: group ? (group.name || '') : '',
    subject: group ? (group.subject || '') : '',
    teacherId: String(a.teacherId || ''),
    title: String(a.title || ''),
    description: String(a.description || ''),
    deadline,
    allowEdit: a.allowEdit === true,
    questionCount: questionsOf(a).length,
    maxScore: maxScoreOf(a),
    createdAt: a.createdAt || null,
    updatedAt: a.updatedAt || null,
    overdue: status === 'not_submitted' && !!deadline && !!todayStr && deadline < todayStr,
    dueToday: status === 'not_submitted' && !!deadline && deadline === todayStr,
    status,
    checked: status === 'checked',
    locked: status === 'checked',
    canSubmit: gate.ok,
    canEdit: !!sub && gate.ok,
    submission: submissionOut(sub)
  };
}
// Tafsilot: savollar (to'g'ri javobsiz; tekshirilgach ochiladi) +
// o'z javoblari va har savol natijasi.
function assignmentDetail(a, sub, group, todayStr) {
  const reveal = !!sub && sub.status === 'checked';
  const myAnswers = (sub && sub.answers && typeof sub.answers === 'object') ? sub.answers : {};
  const writtenGrades = (sub && sub.writtenGrades && typeof sub.writtenGrades === 'object')
    ? sub.writtenGrades : {};
  // Avto natija saqlangan javoblardan qayta hisoblanadi —
  // saqlangan ballga ishonilmaydi.
  const recheck = sub ? autoCheck(a, myAnswers) : null;
  const questions = questionsOf(a).map(q => {
    const qid = String(q.id);
    const mine = myAnswers[qid] || null;
    const wg = writtenGrades[qid] && typeof writtenGrades[qid] === 'object'
      ? writtenGrades[qid] : null;
    let result = null;
    if (sub) {
      const per = recheck && !recheck.error ? recheck.perQuestion[qid] : null;
      if (per && !per.manual) {
        result = { earned: per.earned, correct: per.correct, pending: false,
          partial: !!per.partial, ratio: per.ratio === undefined ? null : per.ratio,
          teacherPoints: null, teacherComment: '' };
      } else {
        const tp = wg && Number.isFinite(Number(wg.points))
          ? Math.round(Number(wg.points) * 100) / 100 : null;
        result = {
          earned: tp,
          correct: tp === null ? null : tp >= pointsOf(q),
          pending: sub.status !== 'checked',
          teacherPoints: tp,
          teacherComment: wg ? String(wg.comment || '') : ''
        };
      }
    }
    return {
      ...sanitizeQuestion(q, reveal),
      myAnswer: mine
        ? { choice: mine.choice === undefined ? null : mine.choice, text: String(mine.text || '') }
        : null,
      result
    };
  });
  return { ...assignmentSummary(a, sub, group, todayStr), questions };
}
// Bitta o'quvchining ro'yxati (o'quvchi paneli + ota-ona):
// faqat o'z guruhlari vazifalari, faqat o'z holati/natijasi.
function homeworkListView(center, studentId, groupIds, groupById, todayStr) {
  const store = homeworkOf(center);
  const sid = String(studentId);
  const assignments = store.assignments
    .filter(a => groupIds.has(String(a.groupId || '')))
    .map(a => assignmentSummary(
      a,
      submissionFor(store, a.id, sid),
      groupById && groupById.get ? groupById.get(String(a.groupId || '')) : null,
      todayStr));
  const rank = s => s === 'not_submitted' ? 0 : s === 'submitted' ? 1 : 2;
  assignments.sort((x, y) =>
    rank(x.status) - rank(y.status) ||
    String(x.deadline || '9999-12-31').localeCompare(String(y.deadline || '9999-12-31')) ||
    String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
  return {
    assignments: assignments.slice(0, 200),
    pendingCount: assignments.filter(x => x.status === 'not_submitted').length,
    overdueCount: assignments.filter(x => x.overdue).length,
    checkingCount: assignments.filter(x => x.status === 'submitted').length
  };
}
// Jurnal bog'lanishi: homeworkAssignmentId == assignment.id
// yozuvini topish/yaratish va shu o'quvchi mark ini yangilash.
// Boshqa o'quvchilar mark lari tegilmaydi. Sof funksiya —
// yangi entries ro'yxatini qaytaradi.
function applyToJournal(entries, assignment, submission, todayStr, nowIso, newEntryId) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter(e => e && typeof e === 'object' && e.id);
  const title = String(assignment.title || 'Uy vazifasi');
  const deadline = deadlineOf(assignment);
  const sid = String(submission.studentId);
  const idx = list.findIndex(e => String(e.homeworkAssignmentId || '') === String(assignment.id));
  const prev = idx >= 0 ? list[idx] : null;
  const marks = { ...((prev && prev.marks) || {}) };
  const oldMark = (marks[sid] && typeof marks[sid] === 'object') ? marks[sid] : {};
  const checked = submission.status === 'checked';
  marks[sid] = {
    grade: checked
      ? ([2, 3, 4, 5].includes(Number(submission.grade)) ? Number(submission.grade) : null)
      : ([2, 3, 4, 5].includes(Number(oldMark.grade)) ? Number(oldMark.grade) : null),
    comment: checked
      ? 'Uy vazifasi: ' + title +
        (submission.percent === null || submission.percent === undefined
          ? '' : ' (' + submission.percent + '%)')
      : String(oldMark.comment || ''),
    hwDone: true,
    submitNote: String(oldMark.submitNote || ''),
    submittedAt: submission.submittedAt || nowIso
  };
  const entry = {
    ...(prev || {}),
    id: prev ? String(prev.id) : String(newEntryId),
    teacherId: String(assignment.teacherId || (prev && prev.teacherId) || ''),
    groupId: String(assignment.groupId || ''),
    date: prev && prev.date ? String(prev.date).slice(0, 10) : (deadline || todayStr),
    homework: { text: title, link: '', deadline },
    homeworkAssignmentId: String(assignment.id),
    marks,
    createdAt: (prev && prev.createdAt) || nowIso,
    updatedAt: nowIso
  };
  if (idx >= 0) return list.map((e, i) => i === idx ? entry : e);
  return [...list, entry];
}

module.exports = {
  settingsOf, homeworkOf, validDateStr, deadlineOf, questionType,
  pointsOf, optionsOf, questionsOf, maxScoreOf, normalizeText,
  needsManual, percentOf, gradeFromPercent, answersMap, autoCheck,
  answerTokens, shortAnswerRatio,
  canSubmit, buildSubmission, submissionFor, sanitizeQuestion,
  sanitizeAssignment, submissionOut, assignmentSummary,
  assignmentDetail, homeworkListView, applyToJournal
};
