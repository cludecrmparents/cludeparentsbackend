// ============================================================
// REYTING (guruh + markaz) — umumiy mantiq, barcha panellarda
// bir xil formula. Ball CHEKSIZ yig'iladi (yuqori chegara yo'q):
//   har bir baholangan imtihon foizi (0..100) qo'shiladi
// + har bir baholangan uy vazifasi foizi qo'shiladi
// + har bir jurnal bahosi x10
// + har bir keldi/kechikdi davomat 10 ball (sababli/kelmadi 0)
// + topilgan tangalar jami.
// Tanga: sarflangani emas, TOPILGANI hisoblanadi — Marketda
// sarflash reytingni pasaytirmaydi.
// Ma'lumot markaz qatoridagi telegramsettings JSON dan:
// exams, homework.submissions, journal, coinHistory.
// Faqat o'z markazi faol o'quvchilari; telefon/email/javoblar
// javobga umuman kirmaydi.
// ============================================================

const JOURNAL_POINT = 10; // jurnal bahosi shu songa ko'paytiriladi
const ATTENDANCE_POINT = 10; // har bir keldi/kechikdi uchun ball

function pick(obj, ...names) {
  if (!obj) return undefined;
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null) return obj[n];
  }
  return undefined;
}
const idOf = r => String(pick(r, 'id', '_id') || '');
const adminOf = r => pick(r, 'admincustomerid', 'adminCustomerId', 'admin_id', 'admincustomer_id');
const clamp100 = v => Math.min(100, Math.max(0, v));
const round1 = v => Math.round(v * 10) / 10;
const num = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function settingsOf(center) {
  let s = pick(center || {}, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
}

// Davomat holati (paneldagi mavjud yozuvlar): keldi/kechikdi —
// 10 ball, sababli/kelmadi — 0 ball.
function attStatusOf(row) {
  const s = String(pick(row, 'status', 'state', 'attendanceStatus') || '').trim().toLowerCase();
  if (['keldi', 'present', 'kechikdi', 'late'].includes(s)) return 'present';
  if (['sababli', 'excused', 'absent_reason', 'absent-reason'].includes(s)) return 'excused';
  if (['kelmadi', 'absent'].includes(s)) return 'absent';
  return null;
}

function isActiveStudent(s) {
  const st = String((s && s.status) || '').trim().toLowerCase();
  return st === '' || st === 'active';
}

function idList(v) {
  let list = v;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = list.split(','); }
  }
  return (Array.isArray(list) ? list : []).map(x => String(x && typeof x === 'object' ? idOf(x) : x)).filter(Boolean);
}

// Guruh a'zoligi: o'quvchining groupids i yoki guruhning
// students ro'yxati (mavjud inGroup naqshi).
function isGroupMember(student, group) {
  const sid = idOf(student), gid = idOf(group);
  if (!sid || !gid) return false;
  if (idList(pick(student, 'groupids', 'groupIds')).includes(gid)) return true;
  return idList(group.students).includes(sid);
}

function avg(list) {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}

// Bitta o'quvchining tarkibiy qismlari: komponent ballari + ma'lumot foizlari.
function componentsOf(sid, student, settings, attRows) {
  // Imtihon: scores[sid] bor va maxScore>0 bo'lganlar foizi.
  const examPercents = [];
  for (const e of (Array.isArray(settings.exams) ? settings.exams : [])) {
    if (!e || typeof e !== 'object' || !e.scores || typeof e.scores !== 'object') continue;
    if (!Object.prototype.hasOwnProperty.call(e.scores, sid)) continue;
    const score = num(e.scores[sid]);
    const maxScore = num(e.maxScore);
    if (score === null || maxScore === null || maxScore <= 0) continue;
    examPercents.push(clamp100(score / maxScore * 100));
  }
  // Uy vazifasi: faqat tekshirilgan (percent bor) topshiriqlar.
  const hwStore = (settings.homework && typeof settings.homework === 'object') ? settings.homework : {};
  const hwPercents = [];
  for (const sub of (Array.isArray(hwStore.submissions) ? hwStore.submissions : [])) {
    if (!sub || typeof sub !== 'object' || String(sub.studentId || '') !== sid) continue;
    const p = num(sub.percent);
    if (p === null) continue;
    hwPercents.push(clamp100(p));
  }
  // Jurnal: marks[sid].grade (2..5) o'rtachasi.
  const journalRaw = settings.journal;
  const journalEntries = Array.isArray(journalRaw) ? journalRaw
    : (journalRaw && typeof journalRaw === 'object' && Array.isArray(journalRaw.entries))
      ? journalRaw.entries : [];
  const grades = [];
  for (const e of journalEntries) {
    if (!e || typeof e !== 'object' || !e.marks || typeof e.marks !== 'object') continue;
    const mark = e.marks[sid];
    const g = mark && typeof mark === 'object' ? num(mark.grade) : null;
    if (g === null || !Number.isInteger(g) || g < 2 || g > 5) continue;
    grades.push(g);
  }
  const journalAvgRaw = avg(grades);
  // Davomat: har bir keldi/kechikdi 10 ball; sababli/kelmadi 0.
  let present = 0, absent = 0, excused = 0;
  for (const row of attRows || []) {
    const st = attStatusOf(row);
    if (st === 'present') present += 1;
    else if (st === 'absent') absent += 1;
    else if (st === 'excused') excused += 1;
  }
  const attDenominator = present + absent;
  // Tanga: topilgani (musbat yozuvlar yig'indisi). Tarix umuman
  // bo'lmasa balansning o'zi olinadi.
  const coinHistory = (Array.isArray(settings.coinHistory) ? settings.coinHistory : [])
    .filter(h => h && typeof h === 'object' && String(h.studentId || '') === sid && num(h.amount) !== null);
  const coinBalance = Math.max(0, Math.round(num(pick(student, 'totalxp', 'totalXp')) || 0));
  const coinEarned = coinHistory.length
    ? Math.round(coinHistory.reduce((s, h) => s + Math.max(0, num(h.amount)), 0))
    : coinBalance;

  // Komponent ballari butun songa yaxlitlanadi; yakuniy ball
  // ularning yig'indisiga aniq teng (scoreOf).
  return {
    examPoints: Math.round(examPercents.reduce((a, b) => a + b, 0)),
    homeworkPoints: Math.round(hwPercents.reduce((a, b) => a + b, 0)),
    journalPoints: grades.reduce((a, b) => a + b, 0) * JOURNAL_POINT,
    attendancePoints: present * ATTENDANCE_POINT,
    coinPoints: Math.round(coinEarned),
    examPercent: avg(examPercents), examCount: examPercents.length,
    homeworkPercent: avg(hwPercents), homeworkCount: hwPercents.length,
    journalPercent: journalAvgRaw === null ? null : journalAvgRaw / 5 * 100,
    journalAvg: journalAvgRaw, journalCount: grades.length,
    attendancePercent: attDenominator ? present / attDenominator * 100 : null,
    attendanceCount: present + absent + excused,
    presentCount: present,
    coinEarned, coinBalance
  };
}

function scoreOf(c) {
  return c.examPoints + c.homeworkPoints + c.journalPoints +
    c.attendancePoints + c.coinPoints;
}

function sortRows(rows) {
  return rows.sort((a, b) =>
    b.score - a.score ||
    (b._exam ?? -1) - (a._exam ?? -1) ||
    (b._att ?? -1) - (a._att ?? -1) ||
    String(a.fullName).localeCompare(String(b.fullName), 'uz'));
}

function rankRows(rows) {
  return sortRows(rows).map((r, i) => {
    const { _exam, _att, ...row } = r;
    return { ...row, rank: i + 1 };
  });
}

// Kirish: {center, centerId, students, groups, attendances}.
// Chiqish: {center:[rows], groups:[{id,name,rows}]} — faqat shu
// markaz faol o'quvchilari, guruh qatorlari ham shu tartibda.
function buildRanking(input) {
  const { center, centerId, students, groups, attendances } = input || {};
  const settings = settingsOf(center);
  const cid = centerId === null || centerId === undefined ? null : String(centerId);
  const ownGroups = (Array.isArray(groups) ? groups : [])
    .filter(g => g && idOf(g) && (cid === null || String(adminOf(g) || '') === cid));
  const seen = new Set();
  const ownStudents = (Array.isArray(students) ? students : []).filter(s => {
    if (!s || !idOf(s) || seen.has(idOf(s))) return false;
    if (cid !== null && String(adminOf(s) || '') !== cid) return false;
    if (!isActiveStudent(s)) return false;
    seen.add(idOf(s));
    return true;
  });
  const ownIds = new Set(ownStudents.map(idOf));
  // Davomat faqat o'z o'quvchilariniki; boshqa markaz yozuvi
  // (admini boshqacha) kirmaydi, admini yozilmagan yozuv
  // o'quvchi id si bo'yicha taniladi.
  const attByStudent = new Map();
  for (const row of (Array.isArray(attendances) ? attendances : [])) {
    if (!row || typeof row !== 'object') continue;
    const sid = String(pick(row, 'studentid', 'studentId') || '');
    if (!ownIds.has(sid)) continue;
    const rowAdmin = adminOf(row);
    if (cid !== null && rowAdmin !== undefined && rowAdmin !== null && String(rowAdmin) !== cid) continue;
    if (!attByStudent.has(sid)) attByStudent.set(sid, []);
    attByStudent.get(sid).push(row);
  }

  const rows = ownStudents.map(s => {
    const sid = idOf(s);
    const c = componentsOf(sid, s, settings, attByStudent.get(sid) || []);
    const groupNames = [];
    for (const g of ownGroups) {
      const name = String(g.name || '').trim();
      if (name && isGroupMember(s, g) && !groupNames.includes(name)) groupNames.push(name);
    }
    return {
      rank: 0,
      studentId: sid,
      fullName: String(pick(s, 'fullname', 'fullName', 'name') || ''),
      avatar: typeof s.avatar === 'string' && s.avatar ? s.avatar : null,
      groupNames,
      score: scoreOf(c),
      _exam: c.examPoints, _att: c.attendancePoints,
      breakdown: {
        examPoints: c.examPoints,
        homeworkPoints: c.homeworkPoints,
        journalPoints: c.journalPoints,
        attendancePoints: c.attendancePoints,
        coinPoints: c.coinPoints,
        examPercent: c.examPercent === null ? null : round1(c.examPercent),
        examCount: c.examCount,
        homeworkPercent: c.homeworkPercent === null ? null : round1(c.homeworkPercent),
        homeworkCount: c.homeworkCount,
        journalAvg: c.journalAvg === null ? null : round1(c.journalAvg),
        journalCount: c.journalCount,
        attendancePercent: c.attendancePercent === null ? null : round1(c.attendancePercent),
        attendanceCount: c.attendanceCount,
        presentCount: c.presentCount,
        coinEarned: c.coinEarned,
        coinBalance: c.coinBalance
      }
    };
  });

  const byId = new Map(rows.map(r => [r.studentId, r]));
  return {
    center: rankRows(rows.map(r => ({ ...r }))),
    groups: ownGroups.map(g => ({
      id: idOf(g),
      name: String(g.name || ''),
      rows: rankRows(ownStudents
        .filter(s => isGroupMember(s, g))
        .map(s => ({ ...byId.get(idOf(s)) })))
    }))
  };
}

module.exports = { buildRanking, attStatusOf, isActiveStudent, isGroupMember, JOURNAL_POINT, ATTENDANCE_POINT };
