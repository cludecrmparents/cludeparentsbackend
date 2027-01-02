// ============================================================
// IMTIHON RO'YXATI: dublikatlarni yig'ish + imtihon nusxasi
// bo'lgan uy vazifasini yashirish (faqat ota-ona ro'yxatida;
// hech qanday yozuv o'chirilmaydi). Students backendidagi
// utils/exam-list.js bilan bir xil mantiq — o'zgartirsangiz
// ikkala panelda ham yangilang.
//
// 1) Bir xil id ikki marta uchrasa (yozuvlar birlashishida
//    nusxa qolgan bo'lsa) — bittasi qoladi (yangiroq updatedAt).
// 2) Turli id, lekin hamma ko'rinadigan maydoni va savollari
//    bir xil imtihonlar (ikki marta yaratilgan nusxa): faoliyati
//    (javob/topshiriq/baho/urinish) bor bittadan ko'p bo'lmasa
//    bittasi ko'rsatiladi — faoliyati bor nusxa afzal, bo'lmasa
//    eng eskisi. Ikki nusxada ham faoliyat bo'lsa ikkalasi ham
//    qoladi (haqiqiy alohida urinishlar yashirilmaydi).
// 3) Uy vazifasi imtihon nusxasi deb yashiriladi, agar:
//    - biror imtihonning convertedFromHomework maydoni shu
//      uy vazifasi id siga ishora qilsa (aniq bog'lanish), yoki
//    - xuddi shu guruh + xuddi shu sarlavha (normallashtirilgan)
//      + savol matnlari ketma-ketligi imtihon savollari bilan
//      aynan bir xil bo'lsa (bog'lanish yozilmagan eski nusxa).
//    Faqat sarlavha yoki faqat savollar mosligi yetarli emas —
//    tasodifiy o'xshash haqiqiy uy vazifasi yashirilmaydi.
// ============================================================

function normName(v) {
  return String(v == null ? '' : v).replace(/[‘’`]/g, "'")
    .trim().replace(/\s+/g, ' ').toLowerCase();
}
function hasEntries(obj) {
  return !!(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length);
}
function questionSignature(questions) {
  return JSON.stringify((Array.isArray(questions) ? questions : []).map(q => {
    if (!q || typeof q !== 'object') return null;
    return {
      type: String(q.type || 'choice').toLowerCase(),
      text: normName(q.text || q.question),
      options: (Array.isArray(q.options) ? q.options : [])
        .map(o => normName((o && typeof o === 'object') ? o.text : o)),
      correctIndex: q.correctIndex == null ? null : Number(q.correctIndex),
      acceptedAnswers: (Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [])
        .map(normName).sort(),
      sampleAnswer: normName(q.sampleAnswer),
      points: Number(q.points) || 0
    };
  }));
}
function examSignature(exam) {
  return JSON.stringify({
    groupId: String(exam.groupId || ''),
    name: normName(exam.name),
    date: String(exam.date || '').slice(0, 10),
    deadline: String(exam.deadline || ''),
    durationMinutes: exam.durationMinutes == null ? null : Number(exam.durationMinutes),
    maxScore: Number(exam.maxScore) || 0,
    passScore: exam.passScore == null ? null : Number(exam.passScore),
    allowEdit: exam.allowEdit === true,
    questions: questionSignature(exam.questions)
  });
}
function examHasActivity(exam) {
  return hasEntries(exam.answers) || hasEntries(exam.submissions) ||
    hasEntries(exam.scores) || hasEntries(exam.attempts);
}

// Bir xil id li yozuvlardan bittasini qoldirish.
function dedupeExamsById(exams) {
  const byId = new Map();
  for (const exam of (Array.isArray(exams) ? exams : [])) {
    if (!exam || typeof exam !== 'object' || !exam.id) continue;
    const id = String(exam.id);
    const prev = byId.get(id);
    if (!prev ||
        String(exam.updatedAt || '') > String(prev.updatedAt || '')) {
      byId.set(id, exam);
    }
  }
  return [...byId.values()];
}

// Aynan bir xil nusxalarni bitta kartaga yig'ish (yuqoridagi
// 2-qoida). Tartib: birinchi uchragan nusxa o'rnida qoladi.
function collapseDuplicateExams(exams) {
  const list = dedupeExamsById(exams);
  const groups = new Map();
  for (const exam of list) {
    const sig = examSignature(exam);
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(exam);
  }
  const keep = new Set();
  for (const group of groups.values()) {
    if (group.length === 1) { keep.add(group[0]); continue; }
    const active = group.filter(examHasActivity);
    if (active.length > 1) {
      group.forEach(e => keep.add(e));
    } else if (active.length === 1) {
      keep.add(active[0]);
    } else {
      const oldest = group.slice().sort((a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0];
      keep.add(oldest);
    }
  }
  return list.filter(e => keep.has(e));
}

function questionTexts(questions) {
  return (Array.isArray(questions) ? questions : [])
    .map(q => normName(q && (q.text || q.question)));
}
// Kuchli normallashtirish: raqamlash ("1." / "1)"), tinish
// belgilari va apostrof variantlari farq qilmaydi — nusxa
// ko'chirishda savol matni shunday mayda farq bilan qolishi mumkin.
function normText(v) {
  return normName(v)
    .replace(/^\d+\s*[.)\-:]+\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().replace(/\s+/g, ' ');
}
function pointsSum(questions) {
  return Math.round((Array.isArray(questions) ? questions : [])
    .reduce((s, q) => s + (Number(q && q.points) || 0), 0) * 100) / 100;
}
function dayMs(v) {
  const m = String(v || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}

// Uy vazifasi imtihon nusxasimi (yuqoridagi 3-qoida).
function isExamCopyHomework(assignment, exams) {
  if (!assignment || !assignment.id) return false;
  const list = (Array.isArray(exams) ? exams : [])
    .filter(e => e && typeof e === 'object' && e.id);
  if (list.some(e => String(e.convertedFromHomework || '') ===
      String(assignment.id))) return true;
  const title = normName(assignment.title || assignment.name);
  const texts = questionTexts(assignment.questions);
  if (!title || !texts.length || texts.some(t => !t)) return false;
  return list.some(exam => {
    if (String(exam.groupId || '') !== String(assignment.groupId || '')) return false;
    if (normName(exam.name) !== title) return false;
    const examTexts = questionTexts(exam.questions);
    if (examTexts.length !== texts.length) return false;
    if (examTexts.every((t, i) => t === texts[i])) return true;
    // Kuchli normallashtirish bilan aynan moslik.
    const strongHw = texts.map(normText);
    const strongExam = examTexts.map(normText);
    if (strongHw.every((t, i) => t && t === strongExam[i])) return true;
    // Nusxa keyin tahrirlangan bo'lishi mumkin (bir-ikki savol
    // matni o'zgargan): savollar soni va maksimal ball bir xil
    // bo'lib, kamida yarmi mos kelsa — nusxa. Yoki son+ball bir
    // xil va muddatlar yaqin (<=3 kun) bo'lsa ham nusxa: bitta
    // guruhda xuddi shu nom, son va ball bilan alohida uy
    // vazifasi deyarli bo'lmaydi.
    const hwMax = pointsSum(assignment.questions);
    const examMax = Number(exam.maxScore) || pointsSum(exam.questions);
    if (!hwMax || hwMax !== examMax || texts.length < 2) return false;
    const matched = strongHw.filter((t, i) => t && t === strongExam[i]).length;
    if (matched >= Math.ceil(texts.length / 2)) return true;
    const hwDay = dayMs(assignment.deadline);
    const examDay = dayMs(exam.deadline || exam.date);
    return hwDay != null && examDay != null &&
      Math.abs(hwDay - examDay) <= 3 * 86400000;
  });
}

// Ro'yxatdan imtihon nusxasi uy vazifalarni chiqarib tashlash.
function filterExamCopyHomework(assignments, exams) {
  return (Array.isArray(assignments) ? assignments : [])
    .filter(a => !isExamCopyHomework(a, exams));
}

module.exports = {
  normName, questionSignature, examSignature, examHasActivity,
  dedupeExamsById, collapseDuplicateExams,
  isExamCopyHomework, filterExamCopyHomework
};
