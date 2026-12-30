// ============================================================
// JURNAL (Uy vazifasi va baholar) — umumiy mantiq
// Yozuvlar markaz qatoridagi telegramsettings.journal JSON
// ro'yxatida saqlanadi (imtihonlar bilan bir xil naqsh; CRM,
// o'qituvchi, o'quvchi va ota-ona panellari bitta joyni o'qiydi).
// Har yozuv: {id, teacherId, groupId, date (dars sanasi),
//   homework: {text, link, deadline} | null,
//   marks: {studentId: {grade (2..5|null), comment,
//     hwDone (true|false|null), submitNote, submittedAt}},
//   createdAt, updatedAt}
// Bu fayl to'rt backendda bir xil nusxada turadi:
// CRM services/journal.js, qolganlarida utils/journal.js.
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
function journalOf(center) {
  const raw = settingsOf(center).journal;
  const list = Array.isArray(raw) ? raw
    : (raw && typeof raw === 'object' && Array.isArray(raw.entries)) ? raw.entries : [];
  return list.filter(e => e && typeof e === 'object' && e.id);
}
function validDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
// Baho: 5 balli tizim, faqat 2,3,4,5. Bo'sh/null — baho yo'q.
function gradeNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 2 && n <= 5 ? n : undefined; // undefined = noto'g'ri
}
function cleanLink(v) {
  let s = String(v || '').trim().slice(0, 1000);
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().slice(0, 1000);
  } catch { return null; }
}
// Kirish: {date, homework:{text,link,deadline}} yoki tekis
// {date, homeworkText, homeworkLink, deadline}. Qaytaradi
// {error} yoki {date, homework|null}.
function validateJournalInput(body) {
  const b = body || {};
  const date = String(b.date || '').slice(0, 10);
  if (!validDateStr(date) || date < '1950-01-01' || date > '2100-12-31') {
    return { error: 'Dars sanasi noto‘g‘ri!' };
  }
  const hw = (b.homework && typeof b.homework === 'object') ? b.homework : {};
  const text = String(hw.text ?? b.homeworkText ?? '').trim().slice(0, 2000);
  const linkRaw = hw.link ?? b.homeworkLink ?? '';
  const link = cleanLink(linkRaw);
  if (link === null) return { error: 'Uy vazifasi havolasi noto‘g‘ri!' };
  const deadlineRaw = String(hw.deadline ?? b.deadline ?? '').slice(0, 10);
  let deadline = null;
  if (deadlineRaw) {
    if (!validDateStr(deadlineRaw)) return { error: 'Uy vazifasi muddati noto‘g‘ri!' };
    deadline = deadlineRaw;
  }
  const homework = (text || link) ? { text, link, deadline } : null;
  return { date, homework };
}
function cleanMark(m) {
  if (!m || typeof m !== 'object') return null;
  const grade = gradeNum(m.grade);
  const comment = String(m.comment || '').trim().slice(0, 500);
  const hwDone = m.hwDone === true ? true : m.hwDone === false ? false : null;
  const submitNote = String(m.submitNote || '').trim().slice(0, 500);
  const submittedAt = m.submittedAt ? String(m.submittedAt).slice(0, 40) : null;
  if ((grade === null || grade === undefined) && !comment && hwDone === null && !submitNote) return null;
  return { grade: grade === undefined ? null : grade, comment, hwDone, submitNote, submittedAt };
}
// Baholar ro'yxati: faqat guruh a'zolari; berilmagan maydon eski
// qiymatda qoladi; bo'sh baho/izoh va belgilanmagan vazifa — yozuv
// o'chadi. O'quvchining submitNote/submittedAt si saqlanadi.
function normalizeMarks(list, memberIds, prev) {
  const marks = {};
  for (const [sid, m] of Object.entries(prev || {})) {
    if (!memberIds.has(sid)) continue;
    const c = cleanMark(m);
    if (c) marks[sid] = c;
  }
  const errors = [];
  for (const item of (Array.isArray(list) ? list : [])) {
    if (!item) continue;
    const sid = String(item.studentId || item.studentid || '');
    if (!sid || !memberIds.has(sid)) continue;
    const old = marks[sid] || { grade: null, comment: '', hwDone: null, submitNote: '', submittedAt: null };
    const next = { ...old };
    if (item.grade !== undefined) {
      const g = gradeNum(item.grade);
      if (g === undefined) {
        errors.push({ studentId: sid, error: 'Baho 2 dan 5 gacha bo‘lishi kerak!' });
        continue;
      }
      next.grade = g;
    }
    if (item.comment !== undefined) next.comment = String(item.comment || '').trim().slice(0, 500);
    if (item.hwDone !== undefined) {
      next.hwDone = item.hwDone === true || item.hwDone === 'done' ? true
        : item.hwDone === false || item.hwDone === 'not' ? false : null;
    }
    const c = cleanMark(next);
    if (c) marks[sid] = c; else delete marks[sid];
  }
  return { marks, errors };
}
function entryStats(entry, memberCount) {
  const marks = Object.values(entry.marks || {}).map(cleanMark).filter(Boolean);
  const grades = marks.map(m => m.grade).filter(g => g !== null);
  const sum = grades.reduce((s, v) => s + v, 0);
  const hasHomework = !!(entry.homework && (entry.homework.text || entry.homework.link));
  const hwDone = marks.filter(m => m.hwDone === true).length;
  const hwTotal = hasHomework ? (memberCount != null ? memberCount : marks.length) : 0;
  return {
    graded: grades.length,
    total: memberCount != null ? memberCount : grades.length,
    average: grades.length ? Math.round(sum * 100 / grades.length) / 100 : null,
    hwDone,
    hwTotal,
    hwPercent: hwTotal > 0 ? Math.round(hwDone * 1000 / hwTotal) / 10 : null
  };
}
function entryOut(entry, group, members, teacherName) {
  const hw = entry.homework && typeof entry.homework === 'object' ? entry.homework : null;
  return {
    id: String(entry.id),
    groupId: String(entry.groupId || ''),
    groupName: group ? (group.name || '') : '',
    subject: group ? (group.subject || '') : '',
    teacherId: String(entry.teacherId || ''),
    teacherName: teacherName || '',
    date: String(entry.date || '').slice(0, 10),
    homework: hw && (hw.text || hw.link)
      ? { text: String(hw.text || ''), link: cleanLink(hw.link) || '', deadline: hw.deadline ? String(hw.deadline).slice(0, 10) : null }
      : null,
    // Savolli uy vazifasi bog'lanishi (telegramsettings.homework).
    homeworkAssignmentId: entry.homeworkAssignmentId ? String(entry.homeworkAssignmentId) : null,
    stats: entryStats(entry, members ? members.length : null),
    createdAt: entry.createdAt || null,
    updatedAt: entry.updatedAt || null
  };
}
function sortEntries(list) {
  return [...list].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || '')) ||
    String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}
// O'qituvchi doirasi: yozuv faqat o'z guruhida bo'lsa tegishli.
function entryInGroups(entry, groupIds) {
  return !!entry && groupIds.has(String(entry.groupId || ''));
}
// O'quvchi o'z uy vazifasini belgilaydi: faqat o'z mark i o'zgaradi,
// baho/izoh (o'qituvchiniki) tegilmaydi.
function applyStudentDone(entry, studentId, done, note, nowIso) {
  const sid = String(studentId);
  const marks = { ...(entry.marks || {}) };
  const old = cleanMark(marks[sid]) || { grade: null, comment: '', hwDone: null, submitNote: '', submittedAt: null };
  const next = {
    ...old,
    hwDone: done ? true : null,
    submitNote: note !== undefined ? String(note || '').trim().slice(0, 500) : old.submitNote,
    submittedAt: done ? (nowIso || new Date().toISOString()) : old.submittedAt
  };
  const c = cleanMark(next);
  if (c) marks[sid] = c; else delete marks[sid];
  return { ...entry, marks, updatedAt: nowIso || new Date().toISOString() };
}
// Bitta o'quvchining ko'rinishi (o'quvchi paneli + ota-ona):
// faqat o'z guruhlari yozuvlari, faqat o'z bahosi/holati chiqadi.
function studentJournalView(entries, studentId, groupIds, groupById, today) {
  const sid = String(studentId);
  const todayStr = today || new Date().toISOString().slice(0, 10);
  const mine = (entries || []).filter(e => entryInGroups(e, groupIds));
  const homework = [];
  const grades = [];
  for (const e of mine) {
    const g = groupById && groupById.get ? groupById.get(String(e.groupId || '')) : null;
    const mark = cleanMark((e.marks || {})[sid]);
    const hw = e.homework && typeof e.homework === 'object' ? e.homework : null;
    if (hw && (hw.text || hw.link)) {
      const deadline = hw.deadline ? String(hw.deadline).slice(0, 10) : null;
      const done = !!(mark && mark.hwDone === true);
      homework.push({
        id: String(e.id),
        groupId: String(e.groupId || ''),
        groupName: g ? (g.name || '') : '',
        subject: g ? (g.subject || '') : '',
        date: String(e.date || '').slice(0, 10),
        text: String(hw.text || ''),
        link: cleanLink(hw.link) || '',
        deadline,
        done,
        notDone: !!(mark && mark.hwDone === false),
        overdue: !done && !!deadline && deadline < todayStr,
        dueToday: !done && deadline === todayStr,
        submitNote: mark ? mark.submitNote : '',
        submittedAt: mark ? mark.submittedAt : null,
        grade: mark ? mark.grade : null,
        comment: mark ? mark.comment : '',
        homeworkAssignmentId: e.homeworkAssignmentId ? String(e.homeworkAssignmentId) : null
      });
    }
    if (mark && mark.grade !== null) {
      grades.push({
        id: String(e.id),
        groupId: String(e.groupId || ''),
        groupName: g ? (g.name || '') : '',
        subject: g ? (g.subject || '') : '',
        date: String(e.date || '').slice(0, 10),
        grade: mark.grade,
        comment: mark.comment,
        hwDone: mark.hwDone
      });
    }
  }
  homework.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.done) {
      const da = a.deadline || '9999-12-31', db = b.deadline || '9999-12-31';
      return da.localeCompare(db) || String(b.date).localeCompare(String(a.date));
    }
    return String(b.date).localeCompare(String(a.date));
  });
  grades.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const avg = grades.length
    ? Math.round(grades.reduce((s, x) => s + x.grade, 0) * 100 / grades.length) / 100
    : null;
  return {
    homework: homework.slice(0, 200),
    grades: grades.slice(0, 200),
    average: avg,
    pendingCount: homework.filter(h => !h.done).length,
    overdueCount: homework.filter(h => h.overdue).length
  };
}
// Umumiy statistika (CRM sarlavha kartalari + Luna).
// memberCountByGroup: Map groupId -> a'zolar soni (bo'lmasa null).
function journalSummary(entries, memberCountByGroup) {
  const list = entries || [];
  let gradeSum = 0, gradeCount = 0, hwDone = 0, hwTotal = 0, homeworkCount = 0;
  for (const e of list) {
    const mc = memberCountByGroup && memberCountByGroup.get
      ? memberCountByGroup.get(String(e.groupId || '')) : null;
    const st = entryStats(e, mc != null ? mc : null);
    if (st.average !== null) { gradeSum += st.average * st.graded; gradeCount += st.graded; }
    if (e.homework && (e.homework.text || e.homework.link)) {
      homeworkCount += 1;
      hwDone += st.hwDone;
      hwTotal += st.hwTotal;
    }
  }
  return {
    totalEntries: list.length,
    homeworkCount,
    gradedCount: gradeCount,
    averageGrade: gradeCount ? Math.round(gradeSum * 100 / gradeCount) / 100 : null,
    hwDone,
    hwTotal,
    hwPercent: hwTotal > 0 ? Math.round(hwDone * 1000 / hwTotal) / 10 : null
  };
}

module.exports = {
  settingsOf, journalOf, validDateStr, gradeNum, cleanLink,
  validateJournalInput, cleanMark, normalizeMarks, entryStats,
  entryOut, sortEntries, entryInGroups, applyStudentDone,
  studentJournalView, journalSummary
};
