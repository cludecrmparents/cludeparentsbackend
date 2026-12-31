// ============================================================
// OTA-ONA BILDIRISHNOMALARI — umumiy mantiq
// Hodisalar (davomat, to'lov, imtihon, uy vazifasi, jurnal
// bahosi; biriktirilgan o'qituvchi/xodimning davomati, maoshi
// va jadval o'zgarishi) `notifications` jadvaliga ota-ona
// nomiga yoziladi:
// recipientid=parentId, recipientrole='parent',
// type='parent_<kind>', sentby=studentId, sentbyrole='student',
// sentbyname=farzand ismi. Qator id si deterministik UUID
// (sha256 "parent-notif|<parentId>|<eventKey>") — bir hodisa
// ikki marta yozilmaydi, o'qilgan holati qayta yozishda
// yo'qolmaydi. Yozuvchilar ikkita: CRM backend FCM kuzatuvchisi
// (yangi hodisani ko'rishi bilan — ilova yopiqda ham push
// ketadi) va ota-ona backendi (panel ochilganda yetishmaganini
// to'ldiradi). Shuning uchun bu fayl ikki backendda bir xil
// nusxada turadi: CRM services/parentNotifications.js,
// ota-ona utils/parentNotifications.js.
// Chat bildirishnomasi bu yerga yozilmaydi: o'qilmagan chat
// xabarlari ro'yxatda jonli chiqadi, pushi chat kuzatuvchisidan
// ketadi (E2EE: matn umumiy "Yangi xabar").
// ============================================================
const crypto = require('crypto');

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
// settings JSON ning o'zi ham berilishi mumkin (CRM kuzatuvchisi
// markaz qatoridan settings ni ajratib oladi).
function asSettings(centerOrSettings) {
  const s = settingsOf(centerOrSettings);
  if (Object.keys(s).length) return s;
  const raw = centerOrSettings;
  return (raw && typeof raw === 'object' && !Array.isArray(raw) &&
    (raw.exams || raw.homework || raw.journal || raw.parents)) ? raw : s;
}

function parentNotifId(parentId, eventKey) {
  const hex = crypto.createHash('sha256')
    .update(`parent-notif|${parentId}|${eventKey}`).digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

const fmtMoney = n => Number(n || 0).toLocaleString('uz-UZ') + " so'm";
const dayOf = v => String(v || '').slice(0, 10);
function isoOf(v) {
  const t = Date.parse(v || '');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
// Sana (YYYY-MM-DD) dan vaqt: Toshkent kunining o'rtasi —
// ro'yxatda o'sha kunga tushadi, "kecha/bugun" adashmaydi.
function dayIso(day) {
  const d = dayOf(day);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d + 'T07:00:00.000Z' : null;
}

const ATT_STATUS = {
  keldi: 'present', present: 'present',
  kechikdi: 'late', late: 'late',
  kelmadi: 'absent', absent: 'absent',
  sababli: 'excused', excused: 'excused'
};
function attendanceEvent(row, studentName) {
  if (!row) return null;
  const studentId = String(pick(row, 'studentid', 'studentId') || '');
  const status = ATT_STATUS[String(pick(row, 'status', 'attendance') || '').toLowerCase()];
  if (!studentId || !status || !row.id) return null;
  const name = String(studentName || '').trim() || "O'quvchi";
  const day = dayOf(row.date);
  const lateTime = String(pick(row, 'latetime', 'lateTime') || '').trim();
  const reason = String(row.reason || '').trim();
  let severity = 'ok';
  let message;
  if (status === 'present') {
    message = `${name} ${day} kuni darsga keldi.`;
  } else if (status === 'late') {
    severity = 'warn';
    message = `${name} ${day} kuni darsga kechikib keldi` +
      (lateTime ? ` (${lateTime})` : '') + '.' +
      (reason ? ` Sabab: ${reason}` : '');
  } else if (status === 'absent') {
    severity = 'bad';
    message = `${name} ${day} kuni darsga kelmadi.` +
      (reason ? ` Sabab: ${reason}` : '');
  } else {
    severity = 'warn';
    message = `${name} ${day} kuni sababli kelmadi.` +
      (reason ? ` Sabab: ${reason}` : '');
  }
  return {
    // Holat kalitda: keldi -> kelmadi deb tuzatilsa yangi
    // bildirishnoma chiqadi, eskisi tarixda qoladi.
    key: `att|${row.id}|${status}`,
    kind: 'attendance', severity, title: 'Davomat', message,
    studentId, studentName: name,
    eventAt: isoOf(pick(row, 'updatedat', 'updatedAt', 'createdat', 'createdAt')) || dayIso(day)
  };
}

function paymentEvent(row, studentName) {
  if (!row) return null;
  const studentId = String(pick(row, 'studentid', 'studentId') || '');
  if (!studentId || !row.id) return null;
  if (String(row.status || 'paid').toLowerCase() !== 'paid') return null;
  const type = String(pick(row, 'paymenttype', 'paymentType') || '').toLowerCase();
  if (type === 'teacher_salary' || type === 'other_income') return null;
  const amount = Math.max(0, Math.round(Number(String(row.amount ?? 0).replace(/[^\d.-]/g, '')) || 0));
  if (!amount) return null;
  const name = String(studentName || '').trim() || "O'quvchi";
  const month = String(row.month || '').trim();
  return {
    key: `pay|${row.id}`,
    kind: 'payment', severity: 'ok', title: "To'lov qabul qilindi",
    message: `${name} uchun ${fmtMoney(amount)} to'lov qabul qilindi` +
      (month ? ` (${month})` : '') + '.',
    studentId, studentName: name,
    eventAt: isoOf(pick(row, 'paidat', 'paidAt', 'createdat', 'createdAt'))
  };
}


const ROLE_LABEL = { teacher: "O'qituvchi", staff: 'Xodim', student: "O'quvchi" };
// Biriktirilgan o'qituvchi/xodim davomati. O'qituvchi qatori:
// teacherid bor, studentid/staffid bo'sh (o'quvchi qatorida ham
// teacherid turadi — u bu yerga tushmaydi). Xodim: staffid bor.
function personAttendanceEvent(row, personName, role) {
  if (!row || (role !== 'teacher' && role !== 'staff')) return null;
  const studentId = String(pick(row, 'studentid', 'studentId') || '');
  const staffId = String(pick(row, 'staffid', 'staffId') || '');
  const teacherId = String(pick(row, 'teacherid', 'teacherId') || '');
  const personId = role === 'staff' ? staffId : teacherId;
  if (!personId || !row.id || studentId) return null;
  if (role === 'teacher' && staffId) return null;
  const status = ATT_STATUS[String(pick(row, 'status', 'attendance') || '').toLowerCase()];
  if (!status) return null;
  const name = String(personName || '').trim() || ROLE_LABEL[role];
  const day = dayOf(row.date);
  const lateTime = String(pick(row, 'latetime', 'lateTime') || '').trim();
  const reason = String(row.reason || '').trim();
  let severity = 'ok';
  let message;
  if (status === 'present') {
    message = `${name} (${ROLE_LABEL[role].toLowerCase()}) ${day} kuni ishga keldi.`;
  } else if (status === 'late') {
    severity = 'warn';
    message = `${name} (${ROLE_LABEL[role].toLowerCase()}) ${day} kuni ishga kechikib keldi` +
      (lateTime ? ` (${lateTime})` : '') + '.' +
      (reason ? ` Sabab: ${reason}` : '');
  } else if (status === 'absent') {
    severity = 'bad';
    message = `${name} (${ROLE_LABEL[role].toLowerCase()}) ${day} kuni ishga kelmadi.` +
      (reason ? ` Sabab: ${reason}` : '');
  } else {
    severity = 'warn';
    message = `${name} (${ROLE_LABEL[role].toLowerCase()}) ${day} kuni sababli kelmadi.` +
      (reason ? ` Sabab: ${reason}` : '');
  }
  return {
    key: `att-${role === 'teacher' ? 't' : 's'}|${row.id}|${status}`,
    kind: 'attendance', severity, title: 'Davomat', message,
    personId, personName: name, personRole: role,
    studentId: personId, studentName: name,
    eventAt: isoOf(pick(row, 'updatedat', 'updatedAt', 'createdat', 'createdAt')) || dayIso(day)
  };
}

// Maosh: o'qituvchi payments(teacher_salary), xodim
// staffpayments. Dashboardda maosh ko'rinadi, shuning uchun
// bildirishnoma ham ketadi. Faqat to'langanlar.
function salaryEvent(row, personName, role) {
  if (!row || !row.id || (role !== 'teacher' && role !== 'staff')) return null;
  const personId = String(role === 'teacher'
    ? pick(row, 'teacherid', 'teacherId') || ''
    : pick(row, 'staffid', 'staffId') || '');
  if (!personId) return null;
  if (role === 'teacher' &&
      String(pick(row, 'paymenttype', 'paymentType') || '').toLowerCase() !== 'teacher_salary') return null;
  if (String(row.status || 'paid').toLowerCase() !== 'paid') return null;
  const amount = Math.max(0, Math.round(Number(String(row.amount ?? 0).replace(/[^\d.-]/g, '')) || 0));
  if (!amount) return null;
  const name = String(personName || '').trim() || ROLE_LABEL[role];
  const month = String(row.month || '').trim();
  return {
    key: `salary-${role === 'teacher' ? 't' : 's'}|${row.id}`,
    kind: 'salary', severity: 'ok', title: "Maosh to'landi",
    message: `${name} (${ROLE_LABEL[role].toLowerCase()})ga ${fmtMoney(amount)} maosh to'landi` +
      (month ? ` (${month})` : '') + '.',
    personId, personName: name, personRole: role,
    studentId: personId, studentName: name,
    eventAt: isoOf(pick(row, 'paidat', 'paidAt', 'createdat', 'createdAt'))
  };
}

// Jadval imzosi: tartibga bog'liq bo'lmagan barqaror hash.
// CRM kuzatuvchisi oldingi imzo bilan solishtiradi — o'zgarsa
// "Jadval o'zgardi" bildirishnomasi chiqadi.
function stableStringify(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).sort().join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort()
      .map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}
function scheduleSignature(value) {
  return crypto.createHash('sha256').update(stableStringify(value ?? null))
    .digest('hex').slice(0, 16);
}
function scheduleEvent(personId, personName, role, signature) {
  const pid = String(personId || '');
  if (!pid || !signature || (role !== 'teacher' && role !== 'staff')) return null;
  const name = String(personName || '').trim() || ROLE_LABEL[role];
  return {
    key: `sched-${role === 'teacher' ? 't' : 's'}|${pid}|${signature}`,
    kind: 'schedule', severity: 'warn', title: "Jadval o'zgardi",
    message: `${name} (${ROLE_LABEL[role].toLowerCase()})ning ish jadvali o'zgardi.`,
    personId: pid, personName: name, personRole: role,
    studentId: pid, studentName: name,
    eventAt: new Date().toISOString()
  };
}

function gradeSeverity(grade, percent) {
  const g = Number(grade);
  if ([2, 3, 4, 5].includes(g)) return g >= 4 ? 'ok' : g === 3 ? 'warn' : 'bad';
  const p = Number(percent);
  if (Number.isFinite(p)) return p >= 60 ? 'ok' : 'warn';
  return 'ok';
}

function examEvents(centerOrSettings, studentId, studentName) {
  const sid = String(studentId || '');
  if (!sid) return [];
  const list = asSettings(centerOrSettings).exams;
  const name = String(studentName || '').trim() || "O'quvchi";
  return (Array.isArray(list) ? list : [])
    .filter(e => e && typeof e === 'object' && e.id && e.scores &&
      Object.prototype.hasOwnProperty.call(e.scores, sid))
    .map(e => {
      const score = Number(e.scores[sid]);
      if (!Number.isFinite(score)) return null;
      const maxScore = Number(e.maxScore) || 0;
      const percent = maxScore > 0 ? Math.round(score * 1000 / maxScore) / 10 : null;
      return {
        // Ball kalitda: ball tuzatilsa yangi bildirishnoma.
        key: `exam|${e.id}|${sid}|${score}`,
        kind: 'exam', severity: gradeSeverity(null, percent),
        title: 'Imtihon natijasi',
        message: `${name} — ${String(e.name || 'Imtihon')}: ${score}` +
          (maxScore ? `/${maxScore}` : '') + ' ball' +
          (percent !== null ? ` (${percent}%)` : '') + '.',
        studentId: sid, studentName: name,
        eventAt: dayIso(e.date)
      };
    })
    .filter(Boolean);
}

function homeworkEvents(centerOrSettings, studentId, studentName) {
  const sid = String(studentId || '');
  if (!sid) return [];
  const store = asSettings(centerOrSettings).homework;
  const assignments = (store && Array.isArray(store.assignments)) ? store.assignments : [];
  const submissions = (store && Array.isArray(store.submissions)) ? store.submissions : [];
  const byId = new Map(assignments.filter(a => a && a.id).map(a => [String(a.id), a]));
  const name = String(studentName || '').trim() || "O'quvchi";
  return submissions
    .filter(s => s && typeof s === 'object' && String(s.studentId || '') === sid &&
      s.status === 'checked')
    .map(s => {
      const a = byId.get(String(s.assignmentId || ''));
      const grade = [2, 3, 4, 5].includes(Number(s.grade)) ? Number(s.grade) : null;
      const percent = Number.isFinite(Number(s.percent)) && s.percent !== null
        ? Number(s.percent) : null;
      const scoreText = (s.totalScore !== null && s.totalScore !== undefined &&
        s.maxScore) ? ` (${s.totalScore}/${s.maxScore} ball)` : '';
      return {
        key: `hw|${s.assignmentId}|${sid}|${grade === null ? '' : grade}|${s.totalScore ?? ''}`,
        kind: 'homework', severity: gradeSeverity(grade, percent),
        title: 'Uy vazifasi baholandi',
        message: `${name} — ${String((a && a.title) || 'Uy vazifasi')}: ` +
          (grade !== null ? `baho ${grade}` : 'tekshirildi') + scoreText + '.',
        studentId: sid, studentName: name,
        eventAt: isoOf(s.checkedAt || s.submittedAt)
      };
    });
}

function journalEvents(centerOrSettings, studentId, studentName) {
  const sid = String(studentId || '');
  if (!sid) return [];
  const raw = asSettings(centerOrSettings).journal;
  const list = Array.isArray(raw) ? raw
    : (raw && typeof raw === 'object' && Array.isArray(raw.entries)) ? raw.entries : [];
  const name = String(studentName || '').trim() || "O'quvchi";
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || !e.id || !e.marks) continue;
    const mark = e.marks[sid];
    const grade = mark && [2, 3, 4, 5].includes(Number(mark.grade))
      ? Number(mark.grade) : null;
    if (grade === null) continue;
    const comment = String((mark && mark.comment) || '').trim();
    out.push({
      key: `journal|${e.id}|${sid}|${grade}`,
      kind: 'journal', severity: gradeSeverity(grade, null),
      title: 'Jurnal bahosi',
      message: `${name} ${dayOf(e.date)} kuni baho oldi: ${grade}.` +
        (comment ? ` Izoh: ${comment}` : ''),
      studentId: sid, studentName: name,
      eventAt: isoOf(e.updatedAt || e.createdAt) || dayIso(e.date)
    });
  }
  return out;
}

// Imtihon + uy vazifasi + jurnal: settings JSON dan o'qiladi,
// shuning uchun CRM kuzatuvchisi ham, ota-ona backendi ham
// shu funksiyani ishlatadi (kalitlar bir xil chiqadi).
function settingsEvents(centerOrSettings, studentId, studentName) {
  return [
    ...examEvents(centerOrSettings, studentId, studentName),
    ...homeworkEvents(centerOrSettings, studentId, studentName),
    ...journalEvents(centerOrSettings, studentId, studentName)
  ];
}

// Shu odamga (student/teacher/staff) biriktirilgan ota-onalar.
function linkedParentIdsFor(centerOrSettings, type, personId) {
  const pid = String(personId || '');
  if (!pid || !['student', 'teacher', 'staff'].includes(type)) return [];
  const list = asSettings(centerOrSettings).parents;
  return (Array.isArray(list) ? list : [])
    .filter(p => p && typeof p === 'object' && p.id &&
      Array.isArray(p.links) &&
      p.links.some(l => l && l.type === type && String(l.id) === pid))
    .map(p => String(p.id));
}
function linkedParentIds(centerOrSettings, studentId) {
  return linkedParentIdsFor(centerOrSettings, 'student', studentId);
}

// Hodisadan notifications jadvali qatori. createdat = yozilgan
// vaqt (FCM kuzatuvchisi shu bo'yicha yangi qatorni ko'radi);
// hodisa vaqti ro'yxatda derived ma'lumotdan olinadi.
function notificationRow(parentId, event, opts) {
  const o = opts || {};
  const now = o.now ? new Date(o.now) : new Date();
  const iso = now.toISOString();
  return {
    id: parentNotifId(parentId, event.key),
    recipientid: String(parentId),
    recipientrole: 'parent',
    sentby: String(event.personId || event.studentId || ''),
    sentbyname: String(event.personName || event.studentName || '').slice(0, 200),
    sentbyrole: ['teacher', 'staff'].includes(event.personRole)
      ? event.personRole : 'student',
    title: String(event.title || 'Bildirishnoma').slice(0, 200),
    message: String(event.message || '').slice(0, 500),
    type: 'parent_' + event.kind,
    isread: o.isRead === true,
    isactive: true,
    createdat: iso,
    updatedat: iso,
    expiresat: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString()
  };
}

// Orqa fonda to'ldirilayotgan eski hodisa o'qilgan bo'lib
// yoziladi: birinchi ochilishda tarix push bo'lib yog'maydi,
// kuzatuvchi ishlamay qolgan paytdagi eski hodisa ham kech
// push bo'lmaydi. Yaqin hodisa (2 kun ichi) o'qilmagan —
// push ketadi.
const BACKLOG_READ_MS = 2 * 24 * 60 * 60 * 1000;
function backlogIsRead(eventAt, hasBaseline, nowMs) {
  if (!hasBaseline) return true;
  const t = Date.parse(eventAt || '');
  if (!Number.isFinite(t)) return false;
  return (nowMs || Date.now()) - t > BACKLOG_READ_MS;
}

// Saqlangan qatordan severity: jadvalda alohida ustun yo'q,
// matn/kind dan aniqlanadi (yozuvchi ham shu matnni yozadi).
function severityFromText(kind, message) {
  const m = String(message || '').toLowerCase();
  if (kind === 'attendance') {
    if (m.includes('kelmadi') && !m.includes('sababli')) return 'bad';
    if (m.includes('kechikib') || m.includes('sababli')) return 'warn';
    return 'ok';
  }
  const grade = m.match(/baho[: ]\s*([2-5])/) || m.match(/baho oldi:\s*([2-5])/);
  if (grade) return gradeSeverity(Number(grade[1]), null);
  const percent = m.match(/\((\d+(?:\.\d+)?)%\)/);
  if (percent) return gradeSeverity(null, Number(percent[1]));
  return 'ok';
}

module.exports = {
  parentNotifId, attendanceEvent, paymentEvent,
  personAttendanceEvent, salaryEvent, scheduleEvent, scheduleSignature,
  examEvents, homeworkEvents, journalEvents, settingsEvents,
  linkedParentIds, linkedParentIdsFor, notificationRow, backlogIsRead,
  severityFromText, gradeSeverity, BACKLOG_READ_MS
};
