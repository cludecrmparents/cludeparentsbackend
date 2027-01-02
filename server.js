require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const compression = require('compression');
const { makeCachedFetch, getCacheStats } = require('./utils/supabaseCache');
const { getBuildInfo } = require('./utils/buildInfo');
const journalSvc = require('./utils/journal');
const homeworkSvc = require('./utils/homework');
const examListSvc = require('./utils/exam-list');
const parentNotif = require('./utils/parentNotifications');
const rankingSvc = require('./utils/ranking');

const app = express();
const PORT = process.env.PORT || 5002;
const JWT_SECRET = process.env.JWT_SECRET;
const supabase = (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY)
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false }, global: { fetch: makeCachedFetch() } })
  : null;

app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(compression());
const ALLOWED_ORIGIN = 'https://cludecrmparents.pages.dev';
// /health CORS cheklovidan oldin: Admin Main diagnostikasi boshqa
// domendan o'qiydi. Maxfiy narsa yo'q — faqat holat/versiya/vaqt.
app.get('/health', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-store');
  const build = getBuildInfo();
  res.json({ success: true, status: 'ok', version: build.version, startedAt: build.startedAt, uptime: process.uptime(), configured: configured(), supabaseCache: getCacheStats(), r2: r2Configured(), time: new Date().toISOString() });
});
app.use(cors({
  origin(origin, cb) {
    if (!origin || origin === ALLOWED_ORIGIN) return cb(null, true);
    return cb(null, false); // begona origin: 500 HTML emas, shunchaki CORS yo'q
  }
}));
// 1mb: uzun chat xabari (20 ming belgi) E2EE base64 da ~110kb
// bo'ladi — eski 100kb limit uni 413 bilan rad etardi.
app.use(express.json({ limit: '1mb' }));

const pick = (o, ...n) => { for (const k of n) if (o && o[k] !== undefined && o[k] !== null) return o[k]; };
const idOf = r => String(pick(r, 'id', '_id') || '');
const adminOf = r => pick(r, 'admincustomerid', 'adminCustomerId', 'admin_id', 'admincustomer_id');
const money = v => Math.max(0, Math.round(Number(String(v ?? 0).replace(/[^\d.-]/g, '')) || 0));
const configured = () => Boolean(supabase && JWT_SECRET);
// Telefonni solishtirish uchun normallashtirish: faqat raqamlar, oxirgi 9 tasi
// (+998 90 123 45 67, 998901234567 va 901234567 bir xil hisoblanadi).
const normalizePhone = v => String(v || '').replace(/\D/g, '').slice(-9);
// "Bugun" Toshkent vaqti bilan hisoblanadi: server UTC da ishlaydi, shuning
// uchun UTC sanasi bilan hisoblasak, Toshkentda 00:00–05:00 oralig'ida
// to'lov eslatmasi bir kunga xato chiqadi ("bugun" o'rniga "1 kundan keyin").
// Noto'g'ri sana (bo'sh/buzilgan) uchun null qaytadi — chaqiruvchi tekshirishi shart,
// aks holda NaN JSON da null bo'lib, frontendda "null kundan keyin" chiqadi.
const tashkentDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
function dayString(d) {
  const s = String(d || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(s + 'T00:00:00Z');
    return (!isNaN(t) && new Date(t).toISOString().slice(0, 10) === s) ? s : null;
  }
  const x = new Date(s);
  return isNaN(x) ? null : tashkentDay(x);
}
function daysUntil(d, now) {
  const s = dayString(d);
  if (!s) return null;
  return Math.round((Date.parse(s + 'T00:00:00Z') - Date.parse(tashkentDay(now || new Date()) + 'T00:00:00Z')) / 86400000);
}
// Oxirgi n kun ichidagi (kelajakdagi emas) sana uchun true.
const withinDays = (d, n) => { const x = daysUntil(d); return x !== null && x >= -n && x <= 0; };

function requireConfig(req, res, next) {
  if (!configured()) return res.status(503).json({ success: false, message: 'Server sozlanmagan: SUPABASE_URL, SUPABASE_SECRET_KEY va JWT_SECRET kerak.' });
  next();
}
async function rows(table, build) {
  let q = supabase.from(table).select('*');
  if (build) q = build(q);
  const { data, error } = await q.limit(1000);
  if (error) throw error;
  return data || [];
}
// Filtrsiz o'qishda 1000 qator chegarasi qolib ketmasin: sahifalab hammasini olamiz.
// (Aks holda jami 1000 dan ko'p o'quvchi bo'lsa, keyingilari panelga kira olmaydi.)
async function rowsAll(table) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select('*').range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}
// Bitta markaz qatorlari sahifalab (1000 chegarasisiz): reyting
// uchun davomat/o'quvchilar to'liq kerak. Egress keshi GET larni
// ushlab turadi; ustun bo'lmasa butun jadvaldan filtrlanadi.
async function rowsAllByAdmin(table, adminId) {
  try {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table).select('*')
        .eq('admincustomerid', String(adminId)).range(from, from + 999);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < 1000) return out;
    }
  } catch {
    return (await rowsAll(table)).filter(r => String(adminOf(r) || '') === String(adminId));
  }
}
async function one(table, id) {
  if (!id) return null;
  const { data, error } = await supabase.from(table).select('*').eq('id', String(id)).maybeSingle();
  if (error) throw error;
  return data;
}
function auth(req, res, next) {
  const token = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ success: false, message: 'Token topilmadi.' });
  try {
    const d = jwt.verify(token, JWT_SECRET);
    const studentIds = Array.isArray(d.studentIds) ? d.studentIds : [];
    const teacherIds = Array.isArray(d.teacherIds) ? d.teacherIds : [];
    const staffIds = Array.isArray(d.staffIds) ? d.staffIds : [];
    // Faqat CRM Ota-ona panelida yaratilgan ota-ona sessiyasi qabul qilinadi.
    if (d.role !== 'parent_panel' || !d.parentId) throw new Error('role');
    req.parent = { ...d, studentIds, teacherIds, staffIds }; next();
  } catch { return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' }); }
}
// Jadval kuni turli yozuvda kelishi mumkin (Dushanba / Monday / SHAN /
// Shanba kuni / Понедельник / 1) — hammasini o'zbekcha nomga keltiramiz.
// Markaz (CludeCRM akkaunti) obunasi tugagan bo'lsa panel yopiladi:
// login ham, eski sessiya ham kirmaydi. Ma'lumotlar O'CHIRILMAYDI —
// obuna yangilangach hammasi joyida davom etadi. Faqat CludeCRM
// akkauntining o'zi o'chirilsa ma'lumotlar ham o'chadi (Admin Main).
function subscriptionBlock(center, now) {
  if (!center) return { code: 'account_deleted', message: "Markaz akkaunti o'chirilgan. Panelga kirib bo'lmaydi." };
  if (center.role === 'admin_main') return null;
  let sub = center.subscription || {};
  if (typeof sub === 'string') { try { sub = JSON.parse(sub) || {}; } catch { sub = {}; } }
  const endRaw = sub.endDate || sub.enddate || null;
  const end = endRaw ? new Date(endRaw) : null;
  const expired = !!(end && !isNaN(end) && end < (now || new Date()));
  // Bloklangan markaz (Admin Main ban: status='blocked', obuna
  // status='inactive', endDate kelajakda) ham kirmaydi — faqat
  // muddatga qaralsa ban chetlab o'tilardi.
  const banned = center.status === 'blocked';
  const noSub = !sub.type || sub.type === 'none' || sub.status !== 'active';
  if (!expired && !noSub && !banned) return null;
  return {
    code: expired ? 'subscription_expired' : 'no_subscription',
    endDate: expired ? endRaw : null,
    message: (expired
        ? "Obuna muddati tugagan. Yangilash uchun administrator bilan bog'laning. "
        : "Obuna ulanmagan. Yangilash uchun administrator bilan bog'laning. ") +
      "Ma'lumotlaringiz o'chmagan — obuna yangilangach qayta kira olasiz. " +
      "📞 +998 90 106 29 11 · Telegram: @clude_crm"
  };
}
async function subscriptionGuardFor(adminId, res, req) {
  const center = await one('admincustomers', adminId);
  // Shu so'rov ichida markaz qatori qayta-qayta o'qilmasin: chat
  // poll (1s) har safar guard + parent + contacts deb 3 marta katta
  // telegramsettings JSON ini Supabase dan tortardi (egress + kechikish).
  // Keyingi handlerlar shu nusxani ishlatadi; yozuvlar baribir
  // saveChatMessages ichida yangi o'qiydi.
  if (req && center) req._guardCenter = center;
  const block = subscriptionBlock(center);
  if (!block) return true;
  res.status(403).json({ success: false, action: 'logout', ...block });
  return false;
}
async function subscriptionGuard(req, res, next) {
  try {
    if (await subscriptionGuardFor(req.parent.parentAdminId, res, req)) next();
  } catch (e) { console.error('Obuna tekshiruvi:', e.message); res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' }); }
}

const DAY_NAMES = ['Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
function normalizeDay(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/\.$/, '').replace(/\s+kuni$/, '');
  const map = {
    dushanba: 0, monday: 0, mon: 0, 'понедельник': 0, 'пн': 0, du: 0, 1: 0,
    seshanba: 1, tuesday: 1, tue: 1, 'вторник': 1, 'вт': 1, se: 1, 2: 1,
    chorshanba: 2, wednesday: 2, wed: 2, 'среда': 2, 'ср': 2, ch: 2, 3: 2,
    payshanba: 3, thursday: 3, thu: 3, 'четверг': 3, 'чт': 3, pa: 3, 4: 3,
    juma: 4, friday: 4, fri: 4, 'пятница': 4, 'пт': 4, ju: 4, 5: 4,
    shanba: 5, saturday: 5, sat: 5, shan: 5, 'суббота': 5, 'сб': 5, sh: 5, 6: 5,
    yakshanba: 6, sunday: 6, sun: 6, 'воскресенье': 6, 'вс': 6, ya: 6, 0: 6, 7: 6
  };
  return s in map ? DAY_NAMES[map[s]] : (String(v || '').trim() || '');
}
function normSchedule(list) {
  return (Array.isArray(list) ? list : []).filter(s => s && typeof s === 'object').map(s => ({
    day: normalizeDay(s.day || s.weekday),
    startTime: String(s.startTime || s.starttime || s.start || s.from || ''),
    endTime: String(s.endTime || s.endtime || s.end || s.to || ''),
    subject: String(s.subject || s.subjectName || ''),
    group: String(s.group || s.groupName || ''),
    room: String(s.room || '')
  })).filter(s => s.day || s.startTime);
}

// Bir dars o'qituvchi jadvalida ham, guruh jadvalida ham bo'lsa ikki marta chiqmasin.
function dedupeLessons(list) {
  const seen = new Set();
  return (list || []).filter(l => {
    const k = [l.day, l.startTime, l.endTime, l.group || l.subject || ''].join('|');
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

// Imtihonlar markaz qatoridagi telegramsettings.exams JSON ro'yxatida
// saqlanadi (o'qituvchi paneli yozadi). Ota-onaga faqat o'z farzandining
// bahosi chiqadi — boshqa o'quvchilar bahosi javobga umuman kirmaydi.
function studentExams(center, studentId, groups) {
  let s = pick(center, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  const list = (s && typeof s === 'object' && Array.isArray(s.exams)) ? s.exams : [];
  const sid = String(studentId);
  return list
    .filter(e => e && typeof e === 'object' && e.id && e.scores &&
      Object.prototype.hasOwnProperty.call(e.scores, sid))
    .map(e => {
      const score = Number(e.scores[sid]);
      const maxScore = Number(e.maxScore) || 0;
      const g = (groups || []).find(x => idOf(x) === String(e.groupId || ''));
      return {
        id: String(e.id), name: e.name || '', date: String(e.date || '').slice(0, 10),
        // Topshirish muddati (o'qituvchi qo'ygan bo'lsa) — ota-ona ko'radi.
        deadline: e.deadline && !isNaN(Date.parse(e.deadline))
          ? new Date(e.deadline).toISOString() : null,
        groupId: String(e.groupId || ''), groupName: g ? (g.name || '') : '',
        subject: g ? (g.subject || '') : '',
        score: Number.isFinite(score) ? score : null, maxScore,
        percent: Number.isFinite(score) && maxScore > 0 ? Math.round(score * 1000 / maxScore) / 10 : null
      };
    })
    .filter(e => e.score !== null)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// Market xaridlari va Tanga tarixi ham markaz qatoridagi
// telegramsettings JSON da (marketPurchases / coinHistory, CRM yozadi).
// Ota-onaga faqat o'z farzandiniki chiqadi — boshqa o'quvchi yozuvlari
// javobga umuman kirmaydi. settingsOf pastda e'lon qilingan, lekin
// function declaration hoisting bilan bu yerda ham ishlaydi va u
// sof parse (hech narsani o'zgartirmaydi).
const coinNum = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; };
const coinDate = v => { const t = Date.parse(v || ''); return Number.isNaN(t) ? 0 : t; };
function studentMarketPurchases(center, studentId) {
  const list = settingsOf(center).marketPurchases;
  const sid = String(studentId);
  return (Array.isArray(list) ? list : [])
    .filter(p => p && typeof p === 'object' && String(p.studentId || '') === sid)
    .map(p => {
      const price = money(p.price);
      const quantity = Math.max(1, coinNum(p.quantity) || 1);
      const total = coinNum(p.total);
      const image = typeof p.image === 'string' && /^(https?:\/\/|data:(image|video)\/)/i.test(p.image.trim())
        ? p.image.trim() : null;
      return {
        id: String(p.id || ''), productName: String(p.productName || ''), image,
        price, quantity, total: total !== null && total >= 0 ? total : price * quantity,
        balanceAfter: coinNum(p.balanceAfter) !== null ? Math.max(0, coinNum(p.balanceAfter)) : null,
        createdAt: p.createdAt ? String(p.createdAt) : null
      };
    })
    .sort((a, b) => coinDate(b.createdAt) - coinDate(a.createdAt))
    .slice(0, 200);
}
function studentCoinHistory(center, studentId) {
  const list = settingsOf(center).coinHistory;
  const sid = String(studentId);
  return (Array.isArray(list) ? list : [])
    .filter(h => h && typeof h === 'object' && String(h.studentId || '') === sid && coinNum(h.amount) !== null)
    .map(h => ({
      id: String(h.id || ''), amount: coinNum(h.amount),
      balance: coinNum(h.balance) !== null ? Math.max(0, coinNum(h.balance)) : null,
      reason: String(h.reason || ''), teacherName: String(h.teacherName || ''),
      source: String(h.source || (h.purchaseId ? 'market' : '')),
      createdAt: h.createdAt ? String(h.createdAt) : null
    }))
    .sort((a, b) => coinDate(b.createdAt) - coinDate(a.createdAt))
    .slice(0, 200);
}


// Jurnal (uy vazifasi + baholar): faqat shu farzandniki chiqadi —
// uy vazifasi o'z guruhlaridan, baholar o'ziga qo'yilganidan.
// Boshqa o'quvchilar bahosi javobga umuman kirmaydi.
function studentJournal(center, studentId, childGroups, allGroups) {
  const sid = String(studentId);
  const entries = journalSvc.journalOf(center);
  const groupIds = new Set((childGroups || []).map(idOf));
  for (const e of entries) {
    const m = journalSvc.cleanMark((e.marks || {})[sid]);
    if (m && m.grade !== null) groupIds.add(String(e.groupId || ''));
  }
  const groupById = new Map((allGroups || []).map(g => [idOf(g), g]));
  const view = journalSvc.studentJournalView(entries, sid, groupIds, groupById, tashkentDay(new Date()));
  // Uy vazifasi faqat hozirgi guruhlardan (eski guruh vazifasi chiqmaydi).
  const childGroupIds = new Set((childGroups || []).map(idOf));
  view.homework = view.homework.filter(h => childGroupIds.has(h.groupId));
  view.pendingCount = view.homework.filter(h => !h.done).length;
  view.overdueCount = view.homework.filter(h => h.overdue).length;
  return view;
}

// Savolli uy vazifasi (imtihon emas): faqat shu farzand guruhlari
// vazifalari va o'z holati/natijasi. To'g'ri javoblar chiqmaydi —
// ro'yxatda savollar umuman yo'q (utils/homework summary).
function childHomework(center, studentId, childGroups, allGroups) {
  const groupIds = new Set((childGroups || []).map(idOf));
  const groupById = new Map((allGroups || []).map(g => [idOf(g), g]));
  const view = homeworkSvc.homeworkListView(
    center, studentId, groupIds, groupById, tashkentDay(new Date()));
  // Imtihon nusxasi sifatida saqlangan uy vazifasi ota-ona
  // ro'yxatida chiqmaydi (savollari imtihonda bor; yozuv
  // o'chirilmaydi). Students paneli bilan bir xil aniqlash:
  // convertedFromHomework bog'lanishi yoki guruh+sarlavha+
  // savol matnlari mosligi (utils/exam-list).
  const examsRaw = settingsOf(center).exams;
  const keptHomeworkIds = new Set(examListSvc.filterExamCopyHomework(
    homeworkSvc.homeworkOf(center).assignments,
    Array.isArray(examsRaw) ? examsRaw : [])
    .map(a => String(a.id)));
  const assignments = view.assignments
    .filter(a => keptHomeworkIds.has(String(a.id)));
  return { ...view,
    pendingCount: assignments.filter(x => x.status === 'not_submitted').length,
    overdueCount: assignments.filter(x => x.overdue).length,
    checkingCount: assignments.filter(x => x.status === 'submitted').length,
    assignments };
}

async function childDashboard(student) {
  const sid = idOf(student), adminId = adminOf(student);
  const [teacher, center, allGroups, payments, attendances, debts] = await Promise.all([
    one('teachers', pick(student, 'teacherid', 'teacherId')),
    one('admincustomers', adminId),
    rowsAll('groups'),
    rows('payments', q => q.eq('studentid', sid)),
    rows('attendances', q => q.eq('studentid', sid)),
    rows('debts', q => q.eq('entityid', sid)).catch(() => [])
  ]);
  const groupIds = (pick(student, 'groupids', 'groupIds') || []).map(String);
  const groups = allGroups.filter(g => String(adminOf(g)) === String(adminId) &&
    (groupIds.includes(idOf(g)) || (Array.isArray(g.students) && g.students.map(String).includes(sid))));
  const teacherOk = teacher && String(adminOf(teacher)) === String(adminId) ? teacher : null;
  const myPayments = payments.filter(p => String(adminOf(p) || adminId) === String(adminId))
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  const myDebts = debts.filter(d => String(pick(d, 'entityid', 'entityId') || '') === sid &&
    ['unpaid', 'partial'].includes(String(d.status || '').toLowerCase()) &&
    String(adminOf(d) || adminId) === String(adminId));
  const debtAmount = myDebts.reduce((s, d) => s + Math.max(0, money(d.amount) - money(pick(d, 'paidamount', 'paidAmount'))), 0);
  const att = attendances.filter(a => String(adminOf(a) || adminId) === String(adminId))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  const attExcused = att.filter(a => ['sababli', 'excused', 'absent_reason'].includes(String(a.status || '').toLowerCase())).length;
  // Bildirishnomalar: `notifications` jadvali markaz admini uchun (undagi
  // xabarlarni ota-onaga ko'rsatish mumkin emas), shuning uchun ota-onaga
  // tegishli xabarlar shu farzandning o'z ma'lumotidan yasaladi.
  const fmtMoney = n => Number(n || 0).toLocaleString('uz-UZ') + " so'm";
  const parentNotifs = [];
  if (debtAmount > 0) parentNotifs.push({ id: 'debt', type: 'debt', severity: 'bad', title: 'Qarz', message: fmtMoney(debtAmount) + ' qarz bor.', date: null, isRead: false });
  const nextPay = pick(student, 'nextpaymentdate', 'nextPaymentDate');
  let paymentReminder = null;
  const nextPayDays = nextPay ? daysUntil(nextPay) : null;
  if (nextPayDays !== null) {
    const days = nextPayDays;
    const monthly = money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment'));
    paymentReminder = { date: dayString(nextPay), daysLeft: days, amount: monthly,
      state: days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'soon' : 'upcoming' };
    if (days <= 7) parentNotifs.push({ id: 'next-payment', type: 'payment', severity: days < 0 ? 'bad' : 'warn',
      title: "Keyingi to'lov eslatmasi",
      message: (days < 0 ? "To'lov sanasi " + Math.abs(days) + " kun oldin o'tib ketgan." : days === 0 ? "To'lov bugun." : days + " kundan keyin to'lov.") +
        (monthly ? ' Summa: ' + fmtMoney(monthly) + '.' : ''),
      date: nextPay, isRead: false });
  }
  const lastPaid = myPayments.find(p => String(p.status || 'paid').toLowerCase() === 'paid');
  if (lastPaid) {
    const paidDate = pick(lastPaid, 'paidat', 'paidAt', 'createdat', 'createdAt');
    if (paidDate && withinDays(paidDate, 30)) parentNotifs.push({ id: 'paid-' + idOf(lastPaid), type: 'payment', severity: 'ok',
      title: "To'lov qabul qilindi", message: fmtMoney(lastPaid.amount) + " to'lov qabul qilindi.", date: paidDate, isRead: false });
  }
  // Kelmaslik ham faqat yaqin 30 kun ichida ko'rsatiladi (kechikish 14, to'lov 30 kun kabi):
  // aks holda yillar oldingi bitta kelmaslik qizil bildirishnoma bo'lib abadiy turadi.
  const lastAbsent = att.find(a => ['kelmadi', 'absent'].includes(String(a.status || '').toLowerCase()) && withinDays(a.date, 30));
  if (lastAbsent) parentNotifs.push({ id: 'absent-' + idOf(lastAbsent), type: 'attendance', severity: 'bad', title: 'Davomat', message: String(lastAbsent.date || '').slice(0, 10) + ' kuni darsga kelmadi.' + (lastAbsent.reason ? ' Sabab: ' + lastAbsent.reason : ''), date: lastAbsent.date || null, isRead: false });
  const lastLate = att.find(a => ['kechikdi', 'late'].includes(String(a.status || '').toLowerCase()) && withinDays(a.date, 14));
  if (lastLate) parentNotifs.push({ id: 'late-' + idOf(lastLate), type: 'attendance', severity: 'warn', title: 'Davomat', message: String(lastLate.date || '').slice(0, 10) + ' kuni darsga kechikib keldi.', date: lastLate.date || null, isRead: false });
  const exams = studentExams(center, sid, allGroups);
  const lastExam = exams.find(e => withinDays(e.date, 30));
  if (lastExam) parentNotifs.push({ id: 'exam-' + lastExam.id, type: 'exam',
    severity: lastExam.percent !== null && lastExam.percent >= 60 ? 'ok' : 'warn', title: 'Imtihon natijasi',
    message: (lastExam.name || 'Imtihon') + ': ' + lastExam.score + '/' + lastExam.maxScore + ' ball' +
      (lastExam.percent !== null ? ' (' + lastExam.percent + '%)' : '') + '.',
    date: lastExam.date || null, isRead: false });
  return {
    student: {
      id: sid, fullName: pick(student, 'fullname', 'fullName') || '', email: student.email || '',
      phone: student.phone || '', avatar: student.avatar || null, status: student.status || 'active',
      group: student.group || '', birthDate: pick(student, 'birthdate', 'birthDate') || null,
      monthlyPayment: money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment')),
      nextPaymentDate: pick(student, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    teacher: teacherOk ? { id: idOf(teacherOk), fullName: pick(teacherOk, 'fullname', 'fullName') || '', subject: teacherOk.subject || '', phone: teacherOk.phone || '', avatar: teacherOk.avatar || null } : null,
    groups: groups.map(g => ({ id: idOf(g), name: g.name || '', subject: g.subject || '', avatar: g.avatar || null, schedule: normSchedule(g.schedule).sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) || String(a.startTime).localeCompare(String(b.startTime))), status: g.status || 'active' })),
    attendance: {
      total: att.length, present, percent: (att.length - attExcused) > 0 ? Math.round(present * 100 / (att.length - attExcused)) : 0,
      records: att.slice(0, 366).map(a => {
        const g = allGroups.find(x => idOf(x) === String(pick(a, 'groupid', 'groupId') || '') && String(adminOf(x)) === String(adminId));
        return { id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '', reason: a.reason || '', group: g ? (g.name || '') : '' };
      })
    },
    payments: {
      debtAmount, debtCount: myDebts.length,
      totalPaid: myPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: myPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '', type: pick(p, 'paymenttype', 'paymentType') || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null, note: p.note || ''
      }))
    },
    exams,
    journal: studentJournal(center, sid, groups, allGroups),
    // Savolli uy vazifasi kartasi (faqat o'qish).
    homeworkAssignments: childHomework(center, sid, groups, allGroups),
    // Tanga balansi students.totalxp da; xarid/tarix faqat shu farzandniki.
    coinBalance: money(pick(student, 'totalxp', 'totalXp', 'coin', 'tanga')),
    marketPurchases: studentMarketPurchases(center, sid),
    coinHistory: studentCoinHistory(center, sid),
    paymentReminder,
    notifications: parentNotifs
  };
}

// O'qituvchi ham xuddi o'quvchidek telefon + parol bilan kiradi va
// o'z guruhlari, o'quvchilari, dars jadvali va davomatini ko'radi.
async function teacherDashboard(teacher) {
  const tid = idOf(teacher), adminId = adminOf(teacher);
  const [center, allGroups, allStudents, attendances, payments] = await Promise.all([
    one('admincustomers', adminId),
    rowsAll('groups'),
    rowsAll('students'),
    rows('attendances', q => q.eq('teacherid', tid)),
    rows('payments', q => q.eq('teacherid', tid)).catch(() => [])
  ]);
  const sameAdmin = r => String(adminOf(r) || adminId) === String(adminId);
  const groups = allGroups.filter(g => String(pick(g, 'teacherid', 'teacherId') || '') === tid && sameAdmin(g));
  const groupIds = groups.map(idOf);
  const groupName = id => { const g = groups.find(x => idOf(x) === String(id)); return g ? (g.name || '') : ''; };
  // O'quvchilar: guruh ro'yxatidan ham, o'quvchining teacherid sidan ham.
  const myStudents = allStudents.filter(s => sameAdmin(s) &&
    (String(pick(s, 'teacherid', 'teacherId') || '') === tid ||
     groups.some(g => Array.isArray(g.students) && g.students.map(String).includes(idOf(s)))));
  const studentGroups = s => groups
    .filter(g => (Array.isArray(g.students) && g.students.map(String).includes(idOf(s))) ||
      (pick(s, 'groupids', 'groupIds') || []).map(String).includes(idOf(g)))
    .map(g => g.name || '').filter(Boolean);
  const todayStr = tashkentDay(new Date());
  const todayDay = DAY_NAMES[(new Date(todayStr + 'T00:00:00Z').getUTCDay() + 6) % 7];
  // O'qituvchining o'z davomati: studentid/staffid bo'sh yozuvlar.
  // (O'quvchi davomatida ham teacherid turadi — ularni aralashtirmaymiz.)
  const att = attendances.filter(a => sameAdmin(a) && !pick(a, 'studentid', 'studentId') && !pick(a, 'staffid', 'staffId'))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  const attExcused = att.filter(a => ['sababli', 'excused', 'absent_reason'].includes(String(a.status || '').toLowerCase())).length;
  // Bugungi o'quvchi davomati guruhlar bo'yicha (guruh kartasida ko'rsatish uchun).
  const todayStudentAtt = attendances.filter(a => sameAdmin(a) && pick(a, 'studentid', 'studentId') &&
    String(a.date || '').slice(0, 10) === todayStr && groupIds.includes(String(pick(a, 'groupid', 'groupId') || '')));
  const salaryPayments = payments.filter(p => sameAdmin(p) &&
    pick(p, 'paymenttype', 'paymentType') === 'teacher_salary')
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  const lessons = normSchedule(teacher.lessons);
  const todayLessons = dedupeLessons([
    ...lessons.filter(l => l.day === todayDay).map(l => ({ ...l, source: 'lesson' })),
    ...groups.flatMap(g => normSchedule(g.schedule).filter(s => s.day === todayDay)
      .map(s => ({ ...s, group: s.group || g.name || '', subject: s.subject || g.subject || '', source: 'group' })))
  ]).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
  return {
    teacher: {
      id: tid, fullName: pick(teacher, 'fullname', 'fullName') || '', email: teacher.email || '',
      phone: teacher.phone || '', avatar: teacher.avatar || null, status: teacher.status || 'active',
      subject: teacher.subject || '',
      salary: money(pick(teacher, 'paymentamount', 'paymentAmount') ?? teacher.salary),
      nextPaymentDate: pick(teacher, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    groups: groups.map(g => {
      const gAtt = todayStudentAtt.filter(a => String(pick(a, 'groupid', 'groupId') || '') === idOf(g));
      const count = st => gAtt.filter(a => st.includes(String(a.status || '').toLowerCase())).length;
      return {
        id: idOf(g), name: g.name || '', subject: g.subject || '', avatar: g.avatar || null, status: g.status || 'active',
        schedule: normSchedule(g.schedule),
        studentCount: myStudents.filter(s =>
          (Array.isArray(g.students) && g.students.map(String).includes(idOf(s))) ||
          (pick(s, 'groupids', 'groupIds') || []).map(String).includes(idOf(g))).length,
        todayAttendance: gAtt.length ? {
          present: count(['keldi', 'present']), late: count(['kechikdi', 'late']),
          absent: count(['kelmadi', 'absent']), excused: count(['sababli', 'excused']), total: gAtt.length
        } : null
      };
    }),
    students: myStudents
      .sort((a, b) => String(pick(a, 'fullname', 'fullName') || '').localeCompare(String(pick(b, 'fullname', 'fullName') || '')))
      .map(s => ({
        id: idOf(s), fullName: pick(s, 'fullname', 'fullName') || '', phone: s.phone || '',
        avatar: s.avatar || null, status: s.status || 'active', groups: studentGroups(s)
      })),
    lessons,
    today: { date: todayStr, day: todayDay, lessons: todayLessons },
    attendance: {
      total: att.length, present, percent: (att.length - attExcused) > 0 ? Math.round(present * 100 / (att.length - attExcused)) : 0,
      records: att.slice(0, 366).map(a => ({
        id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '',
        reason: a.reason || '', group: groupName(pick(a, 'groupid', 'groupId'))
      }))
    },
    salaryPayments: {
      totalPaid: salaryPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: salaryPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null, note: p.note || ''
      }))
    }
  };
}

// Xodim ham xuddi o'qituvchidek telefon + parol bilan kiradi va
// ish jadvali, davomati va maosh to'lovlarini ko'radi.
// Parol CRM'da xodim qo'shish/tahrirlashda qo'yiladi (bcrypt hash
// `password` ustunida yoki telegram JSON ichidagi panelPasswordHash da).
async function staffDashboard(staff) {
  const sid = idOf(staff), adminId = adminOf(staff);
  const [center, attendances, salaryRows] = await Promise.all([
    one('admincustomers', adminId),
    rows('attendances', q => q.eq('staffid', sid)),
    rows('staffpayments', q => q.eq('staffid', sid)).catch(() => [])
  ]);
  const sameAdmin = r => String(adminOf(r) || adminId) === String(adminId);
  const todayStr = tashkentDay(new Date());
  const todayDay = DAY_NAMES[(new Date(todayStr + 'T00:00:00Z').getUTCDay() + 6) % 7];
  const att = attendances.filter(sameAdmin)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const present = att.filter(a => ['keldi', 'present', 'kechikdi', 'late'].includes(String(a.status || '').toLowerCase())).length;
  const attExcused = att.filter(a => ['sababli', 'excused', 'absent_reason'].includes(String(a.status || '').toLowerCase())).length;
  const schedule = normSchedule(pick(staff, 'workdays', 'workDays'))
    .sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) ||
      String(a.startTime).localeCompare(String(b.startTime)));
  const salaryPayments = salaryRows.filter(sameAdmin)
    .sort((a, b) => new Date(pick(b, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0) - new Date(pick(a, 'paidat', 'paidAt', 'createdat', 'createdAt') || 0));
  return {
    staff: {
      id: sid, fullName: pick(staff, 'fullname', 'fullName') || '', email: staff.email || '',
      phone: staff.phone || '', avatar: staff.avatar || null, status: staff.status || 'active',
      position: staff.position || '',
      salary: money(pick(staff, 'paymentamount', 'paymentAmount') ?? staff.salary),
      nextPaymentDate: pick(staff, 'nextpaymentdate', 'nextPaymentDate') || null
    },
    center: center ? { name: pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || 'CludeCRM', logo: pick(center, 'logo', 'avatar') || null } : null,
    schedule,
    today: { date: todayStr, day: todayDay, work: schedule.filter(s => s.day === todayDay) },
    attendance: {
      total: att.length, present, percent: (att.length - attExcused) > 0 ? Math.round(present * 100 / (att.length - attExcused)) : 0,
      records: att.slice(0, 366).map(a => ({
        id: idOf(a), date: String(a.date || '').slice(0, 10), status: a.status || '',
        reason: a.reason || '', group: ''
      }))
    },
    salaryPayments: {
      totalPaid: salaryPayments.filter(p => String(p.status || 'paid').toLowerCase() === 'paid').reduce((s, p) => s + money(p.amount), 0),
      records: salaryPayments.slice(0, 500).map(p => ({
        id: idOf(p), amount: money(p.amount), status: p.status || 'paid',
        method: pick(p, 'paymentmethod', 'paymentMethod') || '', month: p.month || '',
        date: pick(p, 'paidat', 'paidAt', 'createdat', 'createdAt') || null,
        note: String(p.note || '').replace(/\s*\[__SCHEDULED__:[^\]]+\]\s*/g, ' ').trim()
      }))
    }
  };
}

app.get('/', (req, res) => res.json({ success: true, service: 'CludeParentsBackend', configured: configured() }));
// (eski /health yuqorida, CORS dan oldin)

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  message: { success: false, message: 'Juda ko‘p urinish. 15 daqiqadan keyin qayta urining.' } });

// CRM "Ota-ona" panelida yaratilgan ota-onalar markazning
// admincustomers.telegramsettings JSONidagi `parents` ro'yxatida turadi.
// Ota-ona o'z telefon + paroli bilan kirib, biriktirilgan
// student/teacher/staff dashboardlarini ko'radi.
function parentsOfCenter(center) {
  let s = pick(center, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [];
  return (Array.isArray(s.parents) ? s.parents : [])
    .filter(p => p && typeof p === 'object' && p.id)
    .map(p => ({ ...p, _adminId: idOf(center) }));
}
async function allParents() {
  const centers = await rowsAll('admincustomers');
  return centers.flatMap(parentsOfCenter);
}
async function findParentLogin(phone, password) {
  const candidates = (await allParents()).filter(p => normalizePhone(p.phone) === phone && p.passwordHash);
  for (const p of candidates) {
    let ok = false;
    try { ok = await bcrypt.compare(password, String(p.passwordHash)); } catch { ok = false; }
    if (ok) return p;
  }
  return null;
}
async function findParentById(parentId, adminId) {
  if (!parentId) return null;
  const centers = adminId ? [await one('admincustomers', adminId)].filter(Boolean) : await rowsAll('admincustomers');
  for (const c of centers) {
    const found = parentsOfCenter(c).find(p => String(p.id) === String(parentId));
    if (found) return found;
  }
  return null;
}
// Biriktirilgan insonlar faqat ota-ona markazidan olinadi.
async function linkedPeople(parent) {
  const links = Array.isArray(parent.links) ? parent.links : [];
  const ids = type => [...new Set(links.filter(l => l && l.type === type && l.id).map(l => String(l.id)))];
  const load = async (table, list) => {
    const found = await Promise.all(list.map(id => one(table, id)));
    return found.filter(r => r && String(adminOf(r)) === String(parent._adminId));
  };
  const [students, teachers, staff] = await Promise.all([
    load('students', ids('student')),
    load('teachers', ids('teacher')),
    load('staff', ids('staff'))
  ]);
  return { students, teachers, staff };
}
async function dashboardsFor(students, teachers, staffRows) {
  const [children, teacherDash, staffDash] = await Promise.all([
    Promise.all(students.map(childDashboard)),
    Promise.all(teachers.map(teacherDashboard)),
    Promise.all(staffRows.map(staffDashboard))
  ]);
  return { children, teachers: teacherDash, staff: staffDash };
}

app.post('/api/parent/login', requireConfig, loginLimiter, async (req, res) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || '');
    if (phone.length < 9) return res.status(400).json({ success: false, message: 'Telefon raqam to‘liq kiritilmagan.' });
    if (!password) return res.status(400).json({ success: false, message: 'Parol majburiy.' });
    // Uzun parol bcrypt solishtirishni sekinlashtirib DoS qilmasin.
    if (password.length > 128) return res.status(401).json({ success: false, message: 'Telefon raqam yoki parol noto‘g‘ri.' });
    // CRM "Ota-ona" panelida yaratilgan ota-ona: telefon + parol,
    // biriktirilgan insonlarning dashboardlari qaytadi.
    const parent = await findParentLogin(phone, password);
    if (parent) {
      if (!(await subscriptionGuardFor(parent._adminId, res))) return;
      const linked = await linkedPeople(parent);
      const token = jwt.sign({
        role: 'parent_panel',
        parentId: String(parent.id),
        parentAdminId: String(parent._adminId),
        parentName: parent.fullName || '',
        studentIds: linked.students.map(idOf),
        teacherIds: linked.teachers.map(idOf),
        staffIds: linked.staff.map(idOf),
        phone,
        pv: Number(parent.tokenVersion || 0)
      }, JWT_SECRET); // muddatsiz: ota-ona har kirishda taniladi
      const dash = await dashboardsFor(linked.students, linked.teachers, linked.staff);
      return res.json({
        success: true, message: 'Muvaffaqiyatli kirdingiz.', token,
        parent: { id: String(parent.id), fullName: parent.fullName || '', phone: parent.phone || '', photo: parent.photo || null },
        ...dash
      });
    }
    // O'quvchi/o'qituvchi/xodim o'z telefoni bilan kira olmaydi:
    // faqat CRM Ota-ona panelida yaratilgan ota-ona kiradi.
    return res.status(401).json({ success: false, message: 'Telefon raqam yoki parol noto‘g‘ri.' });
  } catch (e) {
    console.error('Parent login:', e.message);
    res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' });
  }
});

app.get('/api/parent/dashboard', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    // Ota-ona tokeni bo'lsa biriktirishlar har safar yangidan o'qiladi:
    // CRMda biriktirish o'zgarsa/o'chirilsa, panelda ham darhol bilinadi.
    {
      const parent = await findParentById(req.parent.parentId, req.parent.parentAdminId);
      if (!parent) return res.status(401).json({ success: false, message: 'Foydalanuvchi topilmadi.' });
      // Telefon/parol CRMda yangilangan bo'lsa eski sessiya bekor.
      if (Number(req.parent.pv || 0) !== Number(parent.tokenVersion || 0)) {
        return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' });
      }
      const linked = await linkedPeople(parent);
      const dash = await dashboardsFor(linked.students, linked.teachers, linked.staff);
      return res.json({
        success: true,
        parent: { id: String(parent.id), fullName: parent.fullName || '', phone: parent.phone || '', photo: parent.photo || null },
        ...dash
      });
    }
  } catch (e) {
    console.error('Parent dashboard:', e.message);
    res.status(500).json({ success: false, message: 'Ma’lumot yuklanmadi.' });
  }
});

// Savolli uy vazifasi: faqat biriktirilgan farzandniki. Biriktirilmagan
// farzand so'ralsa 404 — boshqa bolaning vazifasi/natijasi chiqmaydi.
app.get('/api/parent/homework/:studentId', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    const parent = await findParentById(req.parent.parentId, req.parent.parentAdminId);
    if (!parent) return res.status(401).json({ success: false, message: 'Foydalanuvchi topilmadi.' });
    if (Number(req.parent.pv || 0) !== Number(parent.tokenVersion || 0)) {
      return res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' });
    }
    const linked = await linkedPeople(parent);
    const student = linked.students.find(s => idOf(s) === String(req.params.studentId));
    if (!student) return res.status(404).json({ success: false, message: 'Farzand topilmadi.' });
    const sid = idOf(student), adminId = adminOf(student);
    const [center, allGroups] = await Promise.all([
      one('admincustomers', adminId),
      rowsAll('groups')
    ]);
    const groupIds = (pick(student, 'groupids', 'groupIds') || []).map(String);
    const groups = allGroups.filter(g => String(adminOf(g)) === String(adminId) &&
      (groupIds.includes(idOf(g)) || (Array.isArray(g.students) && g.students.map(String).includes(sid))));
    return res.json({
      success: true,
      studentId: sid,
      ...childHomework(center, sid, groups, allGroups)
    });
  } catch (e) {
    console.error('Parent homework:', e.message);
    res.status(500).json({ success: false, message: 'Ma’lumot yuklanmadi.' });
  }
});

// Reyting: faqat biriktirilgan farzand uchun, uning markazi va
// guruhlari bo'yicha. Biriktirilmagan childId rad etiladi (404) —
// boshqa bolaning o'rni ham, markazi ham chiqmaydi. Qatorlarda
// faqat ism/rasm/guruh/ball bor: telefon, javoblar yo'q.
const rankingLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });
app.get(['/api/parent/ranking', '/api/parents/ranking'], requireConfig, auth, subscriptionGuard, rankingLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const linked = await linkedPeople(parent);
    const wanted = String(req.query.childId || '');
    const child = wanted
      ? linked.students.find(s => idOf(s) === wanted)
      : linked.students[0];
    if (wanted && !child) {
      return res.status(404).json({ success: false, message: 'Farzand topilmadi.' });
    }
    if (!child) {
      return res.json({ success: true, child: null, center: [], groups: [] });
    }
    const adminId = String(parent._adminId);
    const [center, students, groups, attendances] = await Promise.all([
      one('admincustomers', adminId),
      rowsAllByAdmin('students', adminId),
      rowsAllByAdmin('groups', adminId),
      rowsAllByAdmin('attendances', adminId)
    ]);
    const ranking = rankingSvc.buildRanking({
      center, centerId: adminId, students, groups, attendances
    });
    const childGroupIds = new Set(groups
      .filter(g => rankingSvc.isGroupMember(child, g)).map(idOf));
    return res.json({
      success: true,
      child: {
        studentId: idOf(child),
        fullName: pick(child, 'fullname', 'fullName') || ''
      },
      center: ranking.center,
      groups: ranking.groups.filter(g => childGroupIds.has(g.id))
    });
  } catch (e) {
    console.error('Parent ranking:', e.message);
    res.status(500).json({ success: false, message: 'Ma’lumot yuklanmadi.' });
  }
});

// ===== Chat (CRM admin / o'qituvchi / o'quvchi / ota-ona umumiy) =====
// Saqlash: markaz qatoridagi telegramsettings.chat.messages JSON
// ro'yxati (CRM/teacher/student panellari ham shu joyni o'qiydi),
// so'nggi 1000 xabar. Xabar: {id, centerId, from:{role,id,name},
// to:{role,id,name}, text, file:{url,name,type,size}|null, createdAt,
// albumId:string|null, albumIndex:0-based, albumCount, asDocument:bool
// (Telegram albomi: har element alohida xabar, caption birinchisida;
// asDocument=true — rasm/video ham hujjat kartasi bo'lib chiqadi),
// readBy:['role:id','id'], readAt:ISO|null (qabul qiluvchi birinchi
// o'qigan vaqt; faqat mark-read yozadi), deletedFor:['role:id']}
// (faqat o'zi uchun
// o'chirilganlar — shu kalit egasiga xabar ko'rinmaydi). Ota-ona
// role='parent', id = parents JSON
// ichidagi id. Kontaktlar: admin, o'qituvchilar, o'quvchilar va boshqa
// ota-onalar — faqat o'z markazi.
const CHAT_ROLES = ['admin', 'teacher', 'student', 'parent', 'staff'];
const chatKey = (role, id) => role + ':' + String(id);
function settingsOf(center) {
  let s = pick(center || {}, 'telegramsettings', 'telegramSettings') || {};
  if (typeof s === 'string') { try { s = JSON.parse(s) || {}; } catch { s = {}; } }
  return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
}
// Albom maydonlari (umumiy protokol, hamma panel bir xil):
// albumId string|null, albumIndex 0-based, albumCount, asDocument bool.
// Buzilgan qiymat albomni bekor qiladi (null/0/1), asDocument faqat
// aniq true bo'lsa true. Albom bo'lmasa ham 4 maydon doim qaytadi.
function chatAlbumMeta(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const rawId = typeof s.albumId === 'string' ? s.albumId.trim() : '';
  const count = Number(s.albumCount);
  const index = Number(s.albumIndex);
  const valid = /^[A-Za-z0-9._:-]{1,80}$/.test(rawId) &&
    Number.isInteger(count) && count >= 2 && count <= 10 &&
    Number.isInteger(index) && index >= 0 && index < count;
  return {
    albumId: valid ? rawId : null,
    albumIndex: valid ? index : 0,
    albumCount: valid ? count : 1,
    asDocument: s.asDocument === true
  };
}
function chatNormalizeAlbum(m) {
  if (m && typeof m === 'object') Object.assign(m, chatAlbumMeta(m));
  return m;
}
// Ovozli xabar (Telegramdek): file audio + voice {duration (soniya,
// 0.2..300), peaks (40..60 ta 0..100 balandlik)}. Eski saqlangan
// transcript maydoni o'qishda ham tashlab yuboriladi (2026-12-30:
// matnga aylantirish olib tashlandi).
const CHAT_VOICE_MAX_DURATION = 300;
function chatVoiceDurationLabel(sec) {
  const t = Math.max(0, Math.round(Number(sec) || 0));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}
function chatVoiceMeta(src, file) {
  const v = (src && typeof src === 'object') ? src : null;
  if (!v) return null;
  const type = String((file && file.type) || '').toLowerCase();
  if (!file || !type.startsWith('audio/')) return null;
  const duration = Number(v.duration);
  if (!Number.isFinite(duration) || duration < 0.2 || duration > CHAT_VOICE_MAX_DURATION) return null;
  if (!Array.isArray(v.peaks) || v.peaks.length < 10 || v.peaks.length > 80) return null;
  // Peaks ikki shkala bilan kelishi mumkin: ota-ona paneli 0..100,
  // CRM eski yozuvi file.voice da 0..1. Kanonik shakl 0..100 —
  // hammasi <=1 bo'lsa 100 ga ko'paytiriladi.
  const rawPeaks = v.peaks.map(x => Number(x));
  if (rawPeaks.some(n => !Number.isFinite(n))) return null;
  const scale = rawPeaks.every(n => n <= 1) ? 100 : 1;
  const peaks = rawPeaks.map(n => Math.min(100, Math.max(0, Math.round(n * scale))));
  return { duration: Math.round(duration * 10) / 10, peaks };
}
// Kanonik ovoz (umumiy protokol): message.voice={duration,peaks}
// VA message.file.voice — ikkalasi bir xil nusxa.
// Eski yozuvlar faqat bittasida bo'lishi mumkin (CRM eski:
// file.voice; ota-ona eski: message.voice) — o'qishda qaysi biri
// bor bo'lsa o'sha olinadi va ikkala joyga ham yoziladi.
function chatVoiceOf(m) {
  if (!m || typeof m !== 'object') return null;
  return chatVoiceMeta(m.voice || (m.file && m.file.voice), m.file);
}
function chatNormalizeVoice(m) {
  if (m && typeof m === 'object') {
    const voice = chatVoiceOf(m);
    if (voice) {
      m.voice = voice;
      if (m.file && typeof m.file === 'object') m.file = { ...m.file, voice };
    } else {
      delete m.voice;
      if (m.file && typeof m.file === 'object' && m.file.voice) {
        m.file = { ...m.file };
        delete m.file.voice;
      }
    }
  }
  return m;
}
function chatVoicePreview(msg) {
  const voice = chatVoiceOf(msg);
  return voice ? '🎤 Ovozli xabar (' + chatVoiceDurationLabel(voice.duration) + ')' : null;
}
// Dumaloq video xabar (Telegramdek, umumiy protokol):
// message.videoNote={duration,shape} VA file.videoNote — ikkalasi
// bir xil nusxa. duration 0..31 ga clamp (yozuv maks 30s),
// shape whitelist: circle|square|rect|heart|hexagon (noma'lum -> circle).
// Fayl video/* bo'lishi shart; meta ochiq (E2EE da ham ko'rinadi,
// shifr fayl MIME si video/* saqlanadi), mazmun shifrlangan.
const CHAT_VIDEO_NOTE_SHAPES = ['circle', 'square', 'rect', 'heart', 'hexagon'];
const CHAT_VIDEO_NOTE_MAX_DURATION = 31;
function chatVideoNoteMeta(src, file) {
  const v = (src && typeof src === 'object' && !Array.isArray(src)) ? src : null;
  if (!v) return null;
  const type = String((file && file.type) || '').toLowerCase();
  if (!file || !type.startsWith('video/')) return null;
  const raw = Number(v.duration);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const duration = Math.round(
    Math.min(CHAT_VIDEO_NOTE_MAX_DURATION, Math.max(0, raw)) * 10) / 10;
  if (!(duration > 0)) return null;
  const shape = CHAT_VIDEO_NOTE_SHAPES.includes(String(v.shape || ''))
    ? String(v.shape) : 'circle';
  return { duration, shape };
}
function chatVideoNoteOf(m) {
  if (!m || typeof m !== 'object') return null;
  return chatVideoNoteMeta(m.videoNote || (m.file && m.file.videoNote), m.file);
}
function chatNormalizeVideoNote(m) {
  if (m && typeof m === 'object') {
    // Birinchi kadr posteri faqat E2EE payload ichida bo'ladi;
    // plaintext poster serverda saqlanmaydi/qaytmaydi.
    delete m.poster;
    if (m.file && typeof m.file === 'object' && m.file.poster) {
      m.file = { ...m.file };
      delete m.file.poster;
    }
    const videoNote = chatVideoNoteOf(m);
    if (videoNote) {
      m.videoNote = videoNote;
      if (m.file && typeof m.file === 'object') {
        m.file = { ...m.file, videoNote };
      }
    } else {
      delete m.videoNote;
      if (m.file && typeof m.file === 'object' && m.file.videoNote) {
        m.file = { ...m.file };
        delete m.file.videoNote;
      }
    }
  }
  return m;
}
// Preview (kontakt/Bildirishnomalar/FCM): aynan 'Video xabar'.
function chatVideoNotePreview(msg) {
  return chatVideoNoteOf(msg) ? 'Video xabar' : null;
}
// Joylashuv (Telegramdek): message.location = {lat, lng, label?}.
// Koordinata aniq son bo'lishi shart (lat -90..90, lng -180..180),
// label ixtiyoriy qisqa matn. Buzilgan qiymat null — xabar
// joylashuvsiz chiqadi, preview ham buzilmaydi.
function chatLocationMeta(src) {
  const v = (src && typeof src === 'object' && !Array.isArray(src)) ? src : null;
  if (!v) return null;
  const lat = Number(v.lat);
  const lng = Number(v.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const out = { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 };
  const label = String(v.label || '').trim().slice(0, 200);
  if (label) out.label = label;
  return out;
}
function chatNewLocationRejected(body) {
  return !!(body && typeof body === 'object' && body.location != null);
}
function chatLocationOf(m) {
  return (m && typeof m === 'object') ? chatLocationMeta(m.location) : null;
}
function chatLocationPreview(msg) {
  return chatLocationOf(msg) ? '📍 Joylashuv' : null;
}
function chatNormalizeLocation(m) {
  if (m && typeof m === 'object') {
    const loc = chatLocationOf(m);
    if (loc) m.location = loc;
    else delete m.location;
  }
  return m;
}
// Forward qilingan xabar (Telegramdek): message.forwardedFrom =
// {role, id, name} — asl yuboruvchi. Qayta forward qilinsa ham asl
// yuboruvchi saqlanadi. Buzilgan qiymat tashlab yuboriladi.
function chatForwardedFromMeta(src) {
  const v = (src && typeof src === 'object' && !Array.isArray(src)) ? src : null;
  if (!v || !CHAT_ROLES.includes(String(v.role || '')) || !String(v.id || '').trim()) return null;
  return {
    role: String(v.role),
    id: String(v.id).slice(0, 100),
    name: String(v.name || '').trim().slice(0, 200) || 'Foydalanuvchi'
  };
}
function chatNormalizeForwarded(m) {
  if (m && typeof m === 'object') {
    const fwd = chatForwardedFromMeta(m.forwardedFrom);
    if (fwd) m.forwardedFrom = fwd;
    else delete m.forwardedFrom;
  }
  return m;
}
// ===== E2EE (umumiy protokol) =====
// Ochiq kalitlar: telegramsettings.chat.keys =
// { 'role:id': { devices: { deviceId: {publicKey, updatedAt} } } }.
// Maxfiy kalit qurilmadan chiqmaydi; server faqat shifrmatn
// (message.enc) ko'radi — enc xabarda text doim '', fayl nomi
// umumiy 'e2ee.bin', forwardedFrom serverda saqlanmaydi.
const CHAT_E2EE_PREVIEW = '🔒 Shifrlangan xabar';
const CHAT_E2EE_MAX_DEVICES = 10;
// Uzun matn: 20 ming belgi (kirill 40kb, emoji 80kb UTF-8) E2EE
// payload base64 da ~107 ming belgi bo'ladi. Eski 40000 limit
// ~15 ming kirill belgidan uzun xabarni rad etardi (soat osilib
// qolardi). 160000 ~120kb plaintextga yetadi, DB JSON ham sig'adi.
const CHAT_ENC_CT_MAX = 160000;
const CHAT_TEXT_MAX = 20000;
const CHAT_TOO_LONG = 'Xabar juda uzun. Qisqartirib qayta yuboring.';
function chatEncTooLong(raw) {
  return !!(raw && typeof raw === 'object' && typeof raw.ct === 'string' &&
    raw.ct.length > CHAT_ENC_CT_MAX);
}
function chatDeviceIdMeta(v) {
  const id = typeof v === 'string' ? v.trim() : '';
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}
function chatPublicKeyMeta(src) {
  const v = (src && typeof src === 'object' && !Array.isArray(src)) ? src : null;
  if (!v || v.kty !== 'EC' || v.crv !== 'P-256') return null;
  const x = String(v.x || ''), y = String(v.y || '');
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(x) || !/^[A-Za-z0-9_-]{40,60}$/.test(y)) return null;
  return { kty: 'EC', crv: 'P-256', x, y };
}
function chatB64Meta(v, maxLen) {
  const str = typeof v === 'string' ? v : '';
  return (str.length >= 1 && str.length <= maxLen &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(str)) ? str : null;
}
// enc.pendingFor: qabul qiluvchida hali kalit yo'q — xabar faqat
// yuboruvchi qurilmalariga o'ralgan, 'role:id' shu yerda turadi.
// Qabul qiluvchi kaliti paydo bo'lgach yuboruvchi rewrap qiladi.
function chatSanitizePendingFor(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'string') return undefined;
  const i = raw.indexOf(':');
  if (i <= 0) return undefined;
  const role = raw.slice(0, i), id = raw.slice(i + 1);
  if (!CHAT_ROLES.includes(role) || !id || id.length > 100 ||
      /[\s\u0000-\u001f]/.test(id)) return undefined;
  return role + ':' + id;
}
// wrap sanitize: {deviceId:{iv,ct,via?}} — via rewrap da
// yuboruvchi identity ochiq kaliti. Yaroqsiz bo'lsa null.
function chatSanitizeWrap(raw) {
  const rawWrap = (raw && typeof raw === 'object' && !Array.isArray(raw))
    ? raw : null;
  if (!rawWrap) return null;
  const entries = Object.entries(rawWrap);
  if (entries.length < 1 || entries.length > 30) return null;
  const wrap = {};
  for (const [deviceId, w] of entries) {
    if (!chatDeviceIdMeta(deviceId) || !w || typeof w !== 'object') return null;
    const wIv = chatB64Meta(w.iv, 32);
    const wCt = chatB64Meta(w.ct, 200);
    if (!wIv || !wCt) return null;
    const entry = { iv: wIv, ct: wCt };
    if (w.via != null) {
      const via = chatPublicKeyMeta(w.via);
      if (!via) return null;
      entry.via = via;
    }
    wrap[deviceId] = entry;
  }
  return wrap;
}
// enc {v:1, alg, eph, iv, ct, wrap:{deviceId:{iv,ct,via?}},
// senderDevice, pendingFor?} Noto'g'ri shakl null (400).
function chatSanitizeEnc(src) {
  const v = (src && typeof src === 'object' && !Array.isArray(src)) ? src : null;
  if (!v || v.v !== 1) return null;
  const eph = chatPublicKeyMeta(v.eph);
  const iv = chatB64Meta(v.iv, 32);
  const ct = chatB64Meta(v.ct, CHAT_ENC_CT_MAX);
  if (!eph || !iv || !ct) return null;
  const wrap = chatSanitizeWrap(v.wrap);
  if (!wrap) return null;
  const pendingFor = chatSanitizePendingFor(v.pendingFor);
  if (pendingFor === undefined) return null;
  const senderDevice = v.senderDevice == null ? null
    : chatDeviceIdMeta(v.senderDevice);
  if (v.senderDevice != null && !senderDevice) return null;
  return {
    v: 1,
    alg: String(v.alg || 'ECDH-P256+HKDF-SHA256+AES-GCM-256').slice(0, 100),
    eph, iv, ct, wrap, senderDevice,
    ...(pendingFor ? { pendingFor } : {})
  };
}
// Ko'p qurilma (umumiy protokol): xabar yuborilgandan keyin
// ro'yxatdan o'tgan qurilmada wrap yo'q — "Bu qurilmada o'qib
// bo'lmaydi". Yechim: ikkala tomonning (yuboruvchi + qabul
// qiluvchi) ro'yxatdagi qurilmalaridan wrapi yo'qlari "missing"
// hisoblanadi; suhbat ishtirokchisining istalgan o'qiy oladigan
// qurilmasi content kalitni shu qurilmalarga qayta o'raydi
// (rewrap). Server baribir faqat shifrmatn ko'radi.
const CHAT_PENDING_MAX = 50;
function chatMissingWrapDevices(m, keysMap) {
  const wrap = (m && m.enc && m.enc.wrap && typeof m.enc.wrap === 'object' &&
    !Array.isArray(m.enc.wrap)) ? m.enc.wrap : {};
  const parties = [...new Set([
    chatKey(m.from.role, m.from.id), chatKey(m.to.role, m.to.id)
  ])];
  const missing = [];
  for (const party of parties) {
    const devices = (keysMap[party] && keysMap[party].devices) || {};
    for (const [deviceId, d] of Object.entries(devices)) {
      if (!wrap[deviceId]) {
        missing.push({ deviceId, publicKey: d.publicKey, owner: party });
      }
    }
  }
  return missing;
}
// Qabul qiluvchi "o'ralgan": ro'yxatda qurilmasi bor va
// hammasida wrap bor (pendingFor tozalash sharti).
function chatRecipientWrapped(m, keysMap) {
  const wrap = (m.enc && m.enc.wrap) || {};
  const devices = (keysMap[chatKey(m.to.role, m.to.id)] &&
    keysMap[chatKey(m.to.role, m.to.id)].devices) || {};
  const ids = Object.keys(devices);
  return ids.length > 0 && ids.every(id => !!wrap[id]);
}
// Rewrap ishlari: men ishtirokchi (yuboruvchi yoki qabul
// qiluvchi) bo'lgan enc xabarlardan ikkala tomonning biror
// ro'yxatdagi qurilmasida wrap yo'qlari. Job: {messageId, enc,
// keys/devices: missing qurilmalar, pendingFor}. Cap 50.
// recipientKeys — eski mijozlar uchun missing nusxasi.
function chatPendingJobs(messages, keys, meKey, deviceId) {
  const map = chatKeysMap({ keys });
  const myDevices = new Set(Object.keys(
    (map[meKey] && map[meKey].devices) || {}));
  const onlyDevice = chatDeviceIdMeta(deviceId);
  const actionable = [], waiting = [];
  for (const m of (messages || [])) {
    if (!m || !m.from || !m.to || !chatIsEnc(m)) continue;
    const fromKey = chatKey(m.from.role, m.from.id);
    const toKey = chatKey(m.to.role, m.to.id);
    if (meKey !== fromKey && meKey !== toKey) continue;
    const missing = chatMissingWrapDevices(m, map);
    if (!missing.length) continue;
    const wrap = (m.enc.wrap && typeof m.enc.wrap === 'object')
      ? m.enc.wrap : {};
    // Qurilma o'zini aytsa faqat shu qurilma ocha oladigan
    // joblar: ocholmaydigan eski joblar cap ni to'sib, yangi
    // o'z xabarini qulflangan qoldirmaydi.
    if (onlyDevice && !wrap[onlyDevice]) continue;
    const pendingFor = chatSanitizePendingFor(m.enc.pendingFor) || null;
    const job = {
      messageId: String(m.id), enc: m.enc,
      keys: missing, devices: missing, recipientKeys: missing,
      pendingFor,
      recipient: { role: m.to.role, id: String(m.to.id) }
    };
    if (Object.keys(wrap).some(d => myDevices.has(d))) actionable.push(job);
    else waiting.push(job);
  }
  // Eng yangi avval: ko'rinib turgan suhbat birinchi ochiladi,
  // qolganlari keyingi tekshiruvda keladi.
  return actionable.reverse().concat(waiting.reverse())
    .slice(0, CHAT_PENDING_MAX);
}
const chatPendingForSender = chatPendingJobs;
// Rewrap qo'llash (sof mantiq): faqat suhbat ishtirokchisi
// (yuboruvchi yoki qabul qiluvchi); wrap faqat ikkala tomonning
// ro'yxatda bor, wrapi yo'q qurilmalariga qo'shiladi — mavjud
// wrap ustidan yozilmaydi, begona qurilmaga o'ralmaydi.
// Har wrapda via (o'rovchi ochiq kaliti) shart. Qabul qiluvchi
// to'liq o'ralgach pendingFor tozalanadi. Hech narsa yetishmasa
// already:true.
function chatApplyRewrap(messages, messageId, meKey, rawWrap, keys) {
  const m = (messages || []).find(x => x && String(x.id) === String(messageId));
  if (!m) return { error: 'not_found' };
  if (!m.from || !m.to) return { error: 'not_own' };
  const fromKey = chatKey(m.from.role, m.from.id);
  const toKey = chatKey(m.to.role, m.to.id);
  if (meKey !== fromKey && meKey !== toKey) return { error: 'not_own' };
  if (!chatIsEnc(m)) return { message: m, already: true };
  const map = chatKeysMap({ keys });
  const missing = chatMissingWrapDevices(m, map);
  if (!missing.length) {
    // Yetishmayotgan qurilma yo'q; pendingFor qolgan bo'lsa va
    // qabul qiluvchi o'ralgan bo'lsa tozalab saqlaymiz.
    if (m.enc.pendingFor && chatRecipientWrapped(m, map)) {
      m.enc = { ...m.enc };
      delete m.enc.pendingFor;
      return { message: m, changed: true };
    }
    return { message: m, already: true };
  }
  const wrap = chatSanitizeWrap(rawWrap);
  if (!wrap || Object.values(wrap).some(w => !w.via)) return { error: 'bad_wrap' };
  const missingIds = new Set(missing.map(d => d.deviceId));
  if (Object.keys(wrap).some(id => !missingIds.has(id))) {
    return { error: 'bad_wrap' };
  }
  const merged = { ...(m.enc.wrap || {}), ...wrap };
  if (Object.keys(merged).length > 30) return { error: 'bad_wrap' };
  m.enc = { ...m.enc, wrap: merged };
  if (m.enc.pendingFor && chatRecipientWrapped(m, map)) {
    delete m.enc.pendingFor;
  }
  return { message: m, changed: true };
}
function chatIsEnc(m) {
  return !!(m && m.enc && typeof m.enc === 'object' && m.enc.v === 1);
}
// O'qishda enc normallashtiriladi: buzilgan enc tashlanadi,
// to'g'ri enc da plaintext sizib chiqmasligi uchun text '',
// forwardedFrom yo'q, fayl nomi/turi umumiy (ovozda audio/*
// qoladi — UI kerak, baytlar baribir shifrlangan).
function chatNormalizeEnc(m) {
  if (m && typeof m === 'object' && m.enc != null) {
    const enc = chatSanitizeEnc(m.enc);
    if (!enc) delete m.enc;
    else {
      m.enc = enc;
      m.text = '';
      delete m.forwardedFrom;
      delete m.poster;
      if (m.file && typeof m.file === 'object') {
        const type = String(m.file.type || '').toLowerCase();
        m.file = { ...m.file, name: 'e2ee.bin',
          type: (type.startsWith('audio/') || type.startsWith('video/'))
            ? type : 'application/octet-stream' };
        delete m.file.poster;
      }
    }
  }
  return m;
}
// Saqlangan kalitlar xaritasi (buzilgan yozuvlar tashlanadi).
function chatKeysMap(chat) {
  const raw = chat && typeof chat === 'object' ? chat.keys : null;
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, entry] of Object.entries(raw)) {
      const m = String(key).match(/^(admin|teacher|student|parent|staff):(.+)$/);
      if (!m || !entry || typeof entry !== 'object') continue;
      const devices = {};
      const rawDevices = (entry.devices && typeof entry.devices === 'object' &&
        !Array.isArray(entry.devices)) ? entry.devices : {};
      for (const [deviceId, d] of Object.entries(rawDevices)) {
        if (!chatDeviceIdMeta(deviceId) || !d || typeof d !== 'object') continue;
        const publicKey = chatPublicKeyMeta(d.publicKey);
        if (!publicKey) continue;
        devices[deviceId] = {
          publicKey,
          updatedAt: String(d.updatedAt || '') || new Date(0).toISOString()
        };
      }
      if (Object.keys(devices).length) out[key] = { devices };
    }
  }
  return out;
}
// Kalitni o'z role:id ostiga yozadi; qurilmalar cap 10 —
// eng eskisi (updatedAt bo'yicha) chiqadi. keys xaritasi qaytadi.
function chatRegisterKey(keys, role, id, deviceId, publicKey, nowIso) {
  const out = chatKeysMap({ keys });
  const key = chatKey(role, id);
  const devices = (out[key] && out[key].devices) || {};
  devices[deviceId] = { publicKey, updatedAt: nowIso || new Date().toISOString() };
  const sorted = Object.entries(devices)
    .sort((a, b) => String(a[1].updatedAt).localeCompare(String(b[1].updatedAt)));
  while (sorted.length > CHAT_E2EE_MAX_DEVICES) sorted.shift();
  out[key] = { devices: Object.fromEntries(sorted) };
  return out;
}
// Faqat ruxsat etilgan (o'z markazi kontaktlari + o'zi) targetlar
// kaliti qaytadi; begona target bo'sh ro'yxat oladi.
function chatKeysForTargets(keys, targets, allowedKeys) {
  const map = chatKeysMap({ keys });
  const allowed = allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys || []);
  const out = {};
  for (const t of (targets || []).slice(0, 50)) {
    if (!t || !CHAT_ROLES.includes(String(t.role || '')) || !String(t.id || '')) continue;
    const key = chatKey(t.role, t.id);
    if (!allowed.has(key) || !map[key]) { out[key] = []; continue; }
    out[key] = Object.entries(map[key].devices)
      .map(([deviceId, d]) => ({ deviceId, publicKey: d.publicKey }));
  }
  return out;
}
// Push/preview matni: enc xabarda hech qachon plaintext/fayl nomi.
function chatNotifyBody(message) {
  if (chatIsEnc(message)) {
    if (chatVideoNoteOf(message)) return 'Video xabar';
    return chatVoiceOf(message) ? '🎤 Ovozli xabar' : 'Yangi xabar';
  }
  return null;
}
// Yo'qoladigan xabarlar (umumiy protokol): taymer markaz
// telegramsettings.chat.disappearing = {convKey: seconds},
// convKey = [chatKey(from), chatKey(to)].sort().join('|')
// (role:id; admin id = markaz id si, CRM bilan bir xil).
// Ruxsat etilgan qiymatlar: 0 (o'chirilgan), 3600, 86400, 604800.
const CHAT_DISAPPEARING_VALUES = [0, 3600, 86400, 604800];
function chatConvKey(aRole, aId, bRole, bId) {
  return [chatKey(aRole, aId), chatKey(bRole, bId)].sort().join('|');
}
function chatDisappearingSeconds(v) {
  const n = Number(v);
  return CHAT_DISAPPEARING_VALUES.includes(n) ? n : null;
}
function chatDisappearingMap(chat) {
  const raw = chat && typeof chat === 'object' ? chat.disappearing : null;
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const sec = chatDisappearingSeconds(v);
      if (sec && typeof k === 'string' && k.includes('|')) out[k] = sec;
    }
  }
  return out;
}
function chatIsSystem(m) {
  return !!(m && m.type === 'system' && m.system && typeof m.system === 'object');
}
function chatSystemText(m) {
  const sec = m && m.system ? chatDisappearingSeconds(m.system.seconds) : null;
  if (!m || !m.system || m.system.kind !== 'disappearing' || sec === null) return '';
  if (!sec) return 'Yo‘qoladigan xabarlar o‘chirildi';
  const label = sec === 3600 ? '1 soat' : sec === 86400 ? '1 kun' : '1 hafta';
  return 'Yo‘qoladigan xabarlar yoqildi: ' + label;
}
function chatIsExpired(m, nowMs) {
  const t = m && m.expiresAt ? Date.parse(m.expiresAt) : NaN;
  return Number.isFinite(t) && t <= (nowMs || Date.now());
}
// Muddati o'tgan xabarlarni ro'yxatdan olib tashlaydi (joyida).
// Qaytaradi: olib tashlanganlar soni.
function chatPurgeExpired(list, nowMs) {
  let removed = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (chatIsExpired(list[i], nowMs)) { list.splice(i, 1); removed++; }
  }
  return removed;
}
// Ikkala tomon uchun o'chirilgan xabarlar tombstone lari (umumiy
// protokol): telegramsettings.chat.deleted = {messageId: ts(ms)},
// cap 500 (eng yangilari qoladi) — CRM/teacher/student shu shaklni
// yozadi. Eski/o'zga shakl [messageId, ...] (parents/staff eski
// yozuvi) ham o'qishda qabul qilinadi va keyingi saqlashda map ga
// aylanadi (ts siz id larga saqlash vaqti qo'yiladi, bo'lmasa
// teacher/student cap i ts=0 ni tashlab yuborardi). Boshqa panel
// eski snapshotni butun chat bilan qayta yozib yuborsa ham
// (unconditional whole-chat save race) o'chirilgan xabar qaytib
// chiqmaydi: har o'qish (GET) va har saqlash shu tombstone bilan
// filtrlaydi, tombstone ning o'zi har saqlashda saqlanib qoladi.
// Ilgari parents faqat array ni tushunardi: CRM map yozsa parents
// uni ko'rmasdi va keyingi saqlashda butunlay o'chirib yuborardi —
// tirilgan xabar parents da qayta chiqardi (delete realtime buzilishi).
const CHAT_DELETED_CAP = 500;
// Har qanday shakldan [[id, ts, seq], ...] (ts noma'lum bo'lsa 0).
function chatDeletedEntries(raw) {
  const out = [];
  const seen = new Set();
  const push = (id, ts) => {
    const key = String(id == null ? '' : id).trim();
    if (!key || key.length > 200) return;
    let t = Number(ts);
    if (!Number.isFinite(t) || t <= 0) t = Date.parse(String(ts || ''));
    if (!Number.isFinite(t) || t <= 0) t = 0;
    if (seen.has(key)) {
      const prev = out.find(e => e[0] === key);
      if (prev && t > prev[1]) prev[1] = Math.round(t);
      return;
    }
    seen.add(key);
    out.push([key, Math.round(t), out.length]);
  };
  if (Array.isArray(raw)) {
    for (const v of raw) push(v && typeof v === 'object' ? v.id : v, 0);
  } else if (raw && typeof raw === 'object') {
    for (const [id, ts] of Object.entries(raw)) push(id, ts);
  }
  return out;
}
// Kanonik map: eng yangi 500 tasi. nowMs berilsa ts siz (eski
// array dan kelgan) id larga shu vaqt yoziladi.
function chatDeletedMap(raw, nowMs) {
  const entries = chatDeletedEntries(raw)
    .sort((a, b) => (a[1] - b[1]) || (a[2] - b[2]))
    .slice(-CHAT_DELETED_CAP);
  const out = {};
  for (const [id, ts] of entries) {
    out[id] = ts > 0 ? ts : (Number(nowMs) > 0 ? Math.round(nowMs) : 0);
  }
  return out;
}
function chatDeletedMapOf(chat, nowMs) {
  return chatDeletedMap(chat && typeof chat === 'object' ? chat.deleted : null, nowMs);
}
// Id lar ro'yxati (ikkala shakldan ham, eng eskidan yangiga).
function chatDeletedIdsOf(chat) {
  return Object.keys(chatDeletedMapOf(chat));
}
function chatMergeDeleted(prev, added, nowMs) {
  const merged = {};
  for (const raw of [prev, added]) {
    for (const [id, ts] of chatDeletedEntries(raw)) {
      if (!(id in merged) || ts > merged[id]) merged[id] = ts;
    }
  }
  return chatDeletedMap(merged, nowMs);
}
function chatMergeDeletedIds(prev, added) {
  return Object.keys(chatMergeDeleted(prev, added));
}
function chatFilterTombstoned(list, deleted) {
  const gone = new Set(chatDeletedEntries(deleted).map(e => e[0]));
  if (!gone.size) return list || [];
  return (list || []).filter(m => !(m && gone.has(String(m.id))));
}
// Saqlangan JSON ichida tombstone xabar hali yotibdimi (boshqa
// panel eski snapshot yozgan) — bo'lsa keyingi saqlash tozalaydi.
function chatHasTombstoned(center) {
  const chat = settingsOf(center).chat;
  if (!chat || !Array.isArray(chat.messages)) return false;
  const gone = new Set(chatDeletedIdsOf(chat));
  return gone.size > 0 &&
    chat.messages.some(m => m && gone.has(String(m.id)));
}
// readAt: faqat yaroqli ISO sana qoladi (buzilgan qiymat tashlanadi,
// o'qilganlik readBy dan ham bilinadi). Boshqa panel yozgani ham
// aynan shu shaklda qaytadi — frontend popup/double-check shu yerdan.
function chatNormalizeReadAt(m) {
  if (m && typeof m === 'object' && m.readAt != null) {
    const t = typeof m.readAt === 'string' &&
      /^\d{4}-\d{2}-\d{2}T/.test(m.readAt) ? Date.parse(m.readAt) : NaN;
    if (Number.isFinite(t)) m.readAt = new Date(t).toISOString();
    else delete m.readAt;
  }
  return m;
}
function chatRawMessagesOf(center) {
  const chat = settingsOf(center).chat;
  const list = chat && Array.isArray(chat.messages) ? chat.messages : [];
  const deleted = new Set(chatDeletedIdsOf(chat));
  return list.filter(m => m && typeof m === 'object' && m.id && m.from && m.to &&
      !deleted.has(String(m.id)))
    .slice(-1000).map(m => chatNormalizeReadAt(chatNormalizeForwarded(
      chatNormalizeLocation(chatNormalizeVideoNote(chatNormalizeVoice(
        chatNormalizeAlbum(chatNormalizeEnc(m))))))));
}
// O'qishda muddati o'tganlar ko'rinmaydi; yozuv yo'lida
// (saveChatMessages) ular JSON dan ham butunlay tozalanadi.
function chatMessagesOf(center, nowMs) {
  return chatRawMessagesOf(center).filter(m => !chatIsExpired(m, nowMs));
}
function chatIsReadBy(msg, role, id) {
  const rb = Array.isArray(msg.readBy) ? msg.readBy.map(String) : [];
  return rb.includes(chatKey(role, id)) || rb.includes(String(id));
}
// Qabul qiluvchi o'qidi: readBy ga ikkala shakl ('role:id' va 'id',
// eski panellar bilan moslik) va birinchi o'qishda readAt (ISO).
// Allaqachon o'qilgan bo'lsa (bir shakli bo'lsa ham) readAt qayta
// yozilmaydi — birinchi vaqt qoladi; readAt bor bo'lsa ham tegilmaydi.
function chatMarkRead(msg, role, id, nowIso) {
  if (!Array.isArray(msg.readBy)) msg.readBy = [];
  const before = msg.readBy.map(String);
  const firstRead = !before.includes(chatKey(role, id)) &&
    !before.includes(String(id));
  let changed = false;
  for (const key of [chatKey(role, id), String(id)]) {
    if (!msg.readBy.map(String).includes(key)) { msg.readBy.push(key); changed = true; }
  }
  if (firstRead && chatNormalizeReadAt(msg).readAt == null) {
    msg.readAt = nowIso || new Date().toISOString();
    changed = true;
  }
  return changed;
}
// Ochilgan suhbatda o'qilgan deb belgilash kerakmi: faqat
// suhbatdoshdan kelgan, hali to'liq readBy bo'lmagan xabar bo'lsa.
// Kerak bo'lmasa GET poll write-navbatga kirmaydi va yuborishni
// orqada qoldirmaydi.
function chatThreadNeedsReadMark(list, me, other) {
  const myKey = chatKey(me.role, me.id);
  const otherKey = chatKey(other.role, other.id);
  return (list || []).some(m => {
    if (!m || chatIsSystem(m) || chatDeletedFor(m, me.role, me.id)) return false;
    if (!m.from || !m.to) return false;
    if (chatKey(m.to.role, m.to.id) !== myKey) return false;
    if (chatKey(m.from.role, m.from.id) !== otherKey) return false;
    const rb = Array.isArray(m.readBy) ? m.readBy.map(String) : [];
    return !(rb.includes(myKey) && rb.includes(String(me.id)));
  });
}
// Faqat o'zi uchun o'chirish: deletedFor ichida 'role:id' kaliti
// bo'lsa, xabar shu ishtirokchiga ko'rinmaydi (ro'yxat, unread,
// oxirgi xabar preview — hammasi filtrlaydi), suhbatdoshda qoladi.
function chatDeletedFor(msg, role, id) {
  const df = Array.isArray(msg && msg.deletedFor) ? msg.deletedFor.map(String) : [];
  return df.includes(chatKey(role, id));
}
function chatMarkDeletedFor(msg, role, id) {
  if (!Array.isArray(msg.deletedFor)) msg.deletedFor = [];
  const key = chatKey(role, id);
  if (msg.deletedFor.map(String).includes(key)) return false;
  msg.deletedFor.push(key);
  return true;
}
// Yozuvlar shu jarayon ichida navbat bilan + har safar yangi o'qib
// merge: parallel yozilgan boshqa kalitlar (imtihon, ota-onalar...)
// va xabarlar bir-birini o'chirib yubormaydi.
const chatWriteQueues = new Map();
function chatWrite(centerId, fn) {
  const prev = chatWriteQueues.get(centerId) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  chatWriteQueues.set(centerId, run.catch(() => {}));
  return run;
}
// Markaz qatorini conditional update bilan yozadi: o'qilgan
// updatedat o'zgarmagan bo'lsagina PATCH o'tadi. Parallel yozuv
// (boshqa panel/backend) updatedat ni o'zgartirib ulgursa PATCH
// 0 qator qaytaradi — yangi holat qayta o'qilib, build qayta
// ishlaydi (mutate lar idempotent yozilgan), jami 3 urinish.
// build(fresh) -> {settings, result} yoki {result} (yozuvsiz).
const CHAT_SAVE_MAX_ATTEMPTS = 3;
function chatNextUpdatedAt(prev) {
  const now = Date.now();
  const prevMs = Date.parse(prev || '');
  return new Date(Number.isFinite(prevMs) && prevMs >= now
    ? prevMs + 1 : now).toISOString();
}
async function updateCenterSettings(centerId, build) {
  for (let attempt = 1; attempt <= CHAT_SAVE_MAX_ATTEMPTS; attempt++) {
    const fresh = await one('admincustomers', centerId);
    if (!fresh) throw new Error('Markaz topilmadi.');
    const built = build(fresh);
    if (!built || !built.settings) return built ? built.result : undefined;
    let q = supabase.from('admincustomers')
      .update({ telegramsettings: built.settings,
        updatedat: chatNextUpdatedAt(fresh.updatedat) })
      .eq('id', String(centerId));
    q = fresh.updatedat
      ? q.eq('updatedat', fresh.updatedat)
      : q.is('updatedat', null);
    const { data, error } = await q.select('id');
    if (error) throw new Error(error.message);
    if (data && data.length) return built.result;
    // 0 qator: parallel yozuv oldin ulgurdi — qayta o'qib urinamiz.
  }
  throw new Error('Chat saqlanmadi (parallel yozuv). Qayta urining.');
}
async function saveChatMessages(centerId, mutate) {
  return chatWrite(String(centerId), () =>
    updateCenterSettings(centerId, (fresh) => {
      const settings = settingsOf(fresh);
      const oldChat = (settings.chat && typeof settings.chat === 'object' && !Array.isArray(settings.chat))
        ? settings.chat : {};
      const oldDeleted = chatDeletedMapOf(oldChat);
      const storedTombstoned = chatHasTombstoned(fresh);
      const messages = chatRawMessagesOf(fresh);
      // O'qish/yozish har safar muddati o'tganlarni tozalaydi.
      const purged = chatPurgeExpired(messages);
      // state.deleted — mutate qo'shadigan yangi tombstone id lari;
      // state.tombstonedIds — allaqachon o'chirilganlar (delete route
      // takror o'chirishni ham muvaffaqiyat deb hisoblashi uchun).
      const state = { disappearing: chatDisappearingMap(oldChat),
        keys: chatKeysMap(oldChat), deleted: [],
        tombstonedIds: Object.keys(oldDeleted) };
      const result = mutate(messages, state);
      // Tombstone: eski map/array + mutate qo'shgani birlashadi,
      // kanonik {id:ts} map bo'lib yoziladi (cap 500); xabarlar har
      // saqlashda shu tombstone bilan filtrlanadi.
      const deleted = chatMergeDeleted(oldDeleted, state.deleted, Date.now());
      const next = chatFilterTombstoned(messages, deleted).slice(-1000);
      const tombstoneChanged =
        Object.keys(deleted).length !== Object.keys(oldDeleted).length ||
        Object.keys(deleted).some(id => !(id in oldDeleted));
      if (result === false && !purged && !storedTombstoned &&
          !tombstoneChanged) {
        return { result: { messages: next, changed: false,
          disappearing: state.disappearing, deleted } };
      }
      const chat = { ...oldChat, messages: next, deleted,
        disappearing: chatDisappearingMap(state),
        keys: chatKeysMap(oldChat) };
      return { settings: { ...settings, chat },
        result: { messages: next, changed: true,
          disappearing: chat.disappearing, deleted } };
    }));
}
async function chatRows(table, adminId) {
  try {
    return await rows(table, q => q.eq('admincustomerid', String(adminId)));
  } catch {
    return (await rowsAll(table)).filter(r => String(adminOf(r) || '') === String(adminId));
  }
}
function chatPersonName(row) {
  return String(pick(row, 'fullname', 'fullName', 'name', 'full_name', 'fish', 'fio', 'display_name', 'displayName', 'ism', 'username') || '').trim();
}
// Sessiyadagi ota-ona hali ham mavjud va parol/telefon o'zgarmaganini
// tekshiradi (dashboard bilan bir xil qoida).
async function currentParent(req, res) {
  const guardCenter = req && req._guardCenter &&
    String(idOf(req._guardCenter)) === String(req.parent.parentAdminId)
    ? req._guardCenter : null;
  if (guardCenter) req._chatCenter = guardCenter;
  const parent = guardCenter
    ? parentsOfCenter(guardCenter)
        .find(p => String(p.id) === String(req.parent.parentId)) || null
    : await findParentById(req.parent.parentId, req.parent.parentAdminId);
  if (!parent) {
    res.status(401).json({ success: false, message: 'Foydalanuvchi topilmadi.' });
    return null;
  }
  if (Number(req.parent.pv || 0) !== Number(parent.tokenVersion || 0)) {
    res.status(401).json({ success: false, message: 'Sessiya tugagan. Qayta kiring.' });
    return null;
  }
  return parent;
}
// Upload route'lari uchun: multer 50 MB ni xotiraga olishidan
// OLDIN ota-ona mavjudligi/pv tekshiriladi (o'chirilgan yoki
// paroli o'zgargan sessiya fayl buferlab serverni band qilmasin).
async function requireCurrentParent(req, res, next) {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    req.currentParent = parent;
    next();
  } catch (e) {
    console.error('Parent tekshiruvi:', e.message);
    res.status(500).json({ success: false, message: 'Server xatosi. Keyinroq qayta urining.' });
  }
}
async function chatContactsData(parent, knownCenter) {
  const adminId = String(parent._adminId || '');
  const [center, teachers, students, staff] = await Promise.all([
    knownCenter && String(idOf(knownCenter)) === adminId
      ? Promise.resolve(knownCenter) : one('admincustomers', adminId),
    chatRows('teachers', adminId),
    chatRows('students', adminId),
    chatRows('staff', adminId)
  ]);
  if (!center) return null;
  const settings = settingsOf(center);
  const centerName = pick(center, 'schoolname', 'brandname', 'fullname', 'fullName') || settings.brandName || 'CludeCRM';
  const contacts = [{
    role: 'admin', id: idOf(center),
    name: chatPersonName(center) || centerName || 'Admin',
    avatar: center.avatar || center.logo || settings.brandLogo || null
  }];
  teachers
    .filter(x => String(adminOf(x) || '') === adminId)
    .forEach(x => contacts.push({ role: 'teacher', id: idOf(x), name: chatPersonName(x) || "O'qituvchi", avatar: x.avatar || null }));
  students
    .filter(x => String(adminOf(x) || '') === adminId)
    .forEach(x => contacts.push({ role: 'student', id: idOf(x), name: chatPersonName(x) || "O'quvchi", avatar: x.avatar || null }));
  parentsOfCenter(center)
    .filter(p => String(p.id) !== String(parent.id))
    .forEach(p => contacts.push({ role: 'parent', id: String(p.id), name: String(p.fullName || '').trim() || 'Ota-ona', avatar: p.photo || null }));
  staff
    .filter(x => String(adminOf(x) || '') === adminId)
    .forEach(x => contacts.push({ role: 'staff', id: idOf(x), name: chatPersonName(x) || 'Xodim', avatar: x.avatar || null }));
  return { center, contacts };
}
// Albom previewi: caption bo'lsa caption, bo'lmasa "4 ta rasm"
// (hujjat/fayl bo'lsa "4 ta fayl", video bo'lsa "4 ta video").
function chatAlbumPreviewInfo(messages, msg) {
  const meta = chatAlbumMeta(msg);
  if (!meta.albumId) return null;
  const fromKey = chatKey(msg.from.role, msg.from.id);
  const toKey = chatKey(msg.to.role, msg.to.id);
  const group = (messages || []).filter(x => x && x.from && x.to &&
    chatAlbumMeta(x).albumId === meta.albumId &&
    chatKey(x.from.role, x.from.id) === fromKey &&
    chatKey(x.to.role, x.to.id) === toKey)
    .sort((a, b) => chatAlbumMeta(a).albumIndex - chatAlbumMeta(b).albumIndex);
  const caption = group.map(x => chatIsEnc(x) ? '' : String(x.text || '').trim()).filter(Boolean)[0] || '';
  if (caption) return { caption, text: caption };
  const kinds = group.map(x => {
    if (!x.file || x.asDocument === true) return 'fayl';
    const type = String(x.file.type || '').toLowerCase();
    if (type.startsWith('image/') && type !== 'image/svg+xml') return 'rasm';
    if (type.startsWith('video/')) return 'video';
    return 'fayl';
  });
  const kind = kinds.length && kinds.every(k => k === kinds[0]) ? kinds[0] : 'fayl';
  return { caption: '', text: meta.albumCount + ' ta ' + kind };
}
function chatAlbumPreview(messages, msg) {
  const info = chatAlbumPreviewInfo(messages, msg);
  return info ? info.text : null;
}
function chatContactStats(contacts, messages, me, disappearing) {
  const myKey = chatKey(me.role, me.id);
  const timers = chatDisappearingMap({ disappearing });
  const byKey = new Map(contacts.map(c => [chatKey(c.role, c.id),
    { ...c, unread: 0, lastText: '', lastMessage: null, lastAt: null,
      disappearing: timers[chatConvKey(me.role, me.id, c.role, c.id)] || 0 }]));
  for (const m of messages) {
    if (chatDeletedFor(m, me.role, me.id)) continue; // o'zi uchun o'chirilgan
    const fromKey = chatKey(m.from.role, m.from.id);
    const toKey = chatKey(m.to.role, m.to.id);
    let otherKey = null;
    if (fromKey === myKey) otherKey = toKey;
    else if (toKey === myKey) otherKey = fromKey;
    if (!otherKey || !byKey.has(otherKey)) continue;
    const c = byKey.get(otherKey);
    // Tizim xabari (yo'qoladigan taymer) unread ga kirmaydi.
    if (!chatIsSystem(m) && toKey === myKey && !chatIsReadBy(m, me.role, me.id)) c.unread += 1;
    if (!c.lastAt || String(m.createdAt || '') >= String(c.lastAt)) {
      const meta = chatAlbumMeta(m);
      // Albomning oxirgi elementi preview bo'ladi: caption (birinchi
      // elementda) yoki "N ta rasm" — fayl nomi emas.
      const albumInfo = meta.albumId ? chatAlbumPreviewInfo(
        messages.filter(x => !chatDeletedFor(x, me.role, me.id)), m) : null;
      const albumText = albumInfo ? albumInfo.text : null;
      c.lastAt = m.createdAt || null;
      const enc = chatIsEnc(m);
      const voiceText = chatVoicePreview(m);
      const videoNoteText = chatVideoNotePreview(m);
      const norm = chatNormalizeVideoNote(chatNormalizeVoice(
        { ...m, file: m.file ? { ...m.file } : null }));
      // videoNote meta ochiq: enc bo'lsa ham preview 'Video xabar'.
      c.lastText = chatIsSystem(m) ? chatSystemText(m)
        : videoNoteText ? videoNoteText
        : enc ? CHAT_E2EE_PREVIEW
        : albumText || voiceText || m.text || chatLocationPreview(m) ||
          (m.file ? (m.file.name || 'Fayl') : '');
      c.lastMessage = {
        id: String(m.id),
        readAt: (typeof m.readAt === 'string' &&
            /^\d{4}-\d{2}-\d{2}T/.test(m.readAt) &&
            Number.isFinite(Date.parse(m.readAt)))
          ? new Date(m.readAt).toISOString() : null,
        readBy: Array.isArray(m.readBy) ? m.readBy.map(String) : [],
        text: enc ? '' : (albumInfo ? albumInfo.caption : (m.text || '')),
        // enc: fayl nomi/url previewga chiqmaydi, faqat umumiy shakl
        file: enc
          ? (norm.file ? { name: 'e2ee.bin',
              type: (String(norm.file.type || '').startsWith('audio/') ||
                String(norm.file.type || '').startsWith('video/'))
                ? norm.file.type : 'application/octet-stream',
              size: norm.file.size || 0,
              ...(norm.videoNote ? { videoNote: norm.videoNote } : {}) } : null)
          : (norm.file || null),
        createdAt: m.createdAt || null,
        voice: norm.voice || null,
        videoNote: norm.videoNote || null,
        location: enc ? null : chatLocationOf(m),
        forwardedFrom: enc ? null : chatForwardedFromMeta(m.forwardedFrom),
        e2ee: enc,
        type: m.type || null, system: m.system || null,
        editedAt: m.editedAt || null, expiresAt: m.expiresAt || null,
        fromMe: fromKey === myKey, ...meta
      };
    }
  }
  const roleOrder = { admin: 0, teacher: 1, student: 2, parent: 3, staff: 4 };
  return [...byKey.values()].sort((a, b) =>
    String(b.lastAt || '').localeCompare(String(a.lastAt || '')) ||
    roleOrder[a.role] - roleOrder[b.role] ||
    a.name.localeCompare(b.name));
}
const CHAT_MAX_FILE_SIZE = 50 * 1024 * 1024;
const CHAT_FILE_TOO_BIG = 'Fayl hajmi 50 MB dan oshmasligi kerak!';
function chatValidateFile(file) {
  if (!file) return null;
  if (typeof file !== 'object') return undefined;
  const url = String(file.url || '').trim();
  if (!/^https:\/\//i.test(url) || url.length > 1000) return undefined;
  const size = Number(file.size) || 0;
  if (size < 0 || size > CHAT_MAX_FILE_SIZE) return undefined;
  const out = {
    url,
    name: String(file.name || 'fayl').slice(0, 200),
    type: String(file.type || 'application/octet-stream').slice(0, 100),
    size
  };
  // file.voice (CRM eski shakli) saqlanadi — send uni kanonik
  // message.voice bilan birga normallashtiradi.
  if (file.voice && typeof file.voice === 'object') out.voice = file.voice;
  if (file.videoNote && typeof file.videoNote === 'object') out.videoNote = file.videoNote;
  return out;
}
async function chatTarget(req, res, role, id, knownParent) {
  const parent = knownParent || await currentParent(req, res);
  if (!parent) return null;
  if (!CHAT_ROLES.includes(role) || !id) {
    res.status(400).json({ success: false, message: 'Suhbatdosh tanlanmadi.' });
    return null;
  }
  if (role === 'parent' && String(id) === String(parent.id)) {
    res.status(400).json({ success: false, message: "O'zingiz bilan yozisha olmaysiz." });
    return null;
  }
  const data = await chatContactsData(parent, req && req._chatCenter);
  if (!data) { res.status(404).json({ success: false, message: 'Markaz topilmadi.' }); return null; }
  const contact = data.contacts.find(c => c.role === role && String(c.id) === String(id));
  if (!contact) {
    res.status(404).json({ success: false, message: 'Suhbatdosh topilmadi.' });
    return null;
  }
  return { parent, center: data.center, contact };
}
const chatMe = parent => ({ role: 'parent', id: String(parent.id), name: String(parent.fullName || '').trim() || 'Ota-ona' });

// Belgilab o'chirish: bir martada ko'pi bilan 50 xabar. ids bo'sh,
// massiv emas yoki 50 dan ko'p bo'lsa null (route 400 qaytaradi).
const CHAT_DELETE_MAX = 50;
function chatDeleteIds(body) {
  const raw = body && body.ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > CHAT_DELETE_MAX) return null;
  const ids = [...new Set(raw
    .map(v => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '')
    .filter(Boolean))];
  return ids.length ? ids : null;
}
// Faqat ota-ona o'zi qatnashgan (from/to parent va id = joriy ota-ona)
// va o'z markazining xabari o'chadi — begona suhbat xabari id si
// berilsa ham tegilmaydi.
function chatMessageDeletable(msg, parentId, centerId) {
  if (!msg || !msg.from || !msg.to || chatIsSystem(msg)) return false;
  if (msg.centerId && String(msg.centerId) !== String(centerId)) return false;
  const me = chatKey('parent', parentId);
  return chatKey(msg.from.role, msg.from.id) === me ||
    chatKey(msg.to.role, msg.to.id) === me;
}
// Albom elementi o'chirilganda qolganlar: izoh o'chirilgan
// elementda bo'lsa birinchi qolganiga ko'chadi (frontend birinchi
// matnni ko'rsatadi — ikki marta chiqmaydi). forBoth da qolganlar
// qayta raqamlanadi, bitta qolsa oddiy xabar bo'ladi. Faqat o'zi
// uchun o'chirishda albumCount tegilmaydi (suhbatdoshda butun).
function chatFixAlbumsAfterDelete(universe, removed, parentId, centerId, forBoth) {
  const gone = new Set(removed.map(m => String(m.id)));
  const seen = new Set();
  for (const m of removed) {
    const meta = chatAlbumMeta(m);
    if (!meta.albumId || !m.from || !m.to) continue;
    const pair = [chatKey(m.from.role, m.from.id),
      chatKey(m.to.role, m.to.id)].sort().join('|');
    const key = meta.albumId + '|' + pair;
    if (seen.has(key)) continue;
    seen.add(key);
    const siblings = universe.filter(x => x && x.from && x.to &&
      chatAlbumMeta(x).albumId === meta.albumId &&
      (!x.centerId || String(x.centerId) === String(centerId)) &&
      [chatKey(x.from.role, x.from.id), chatKey(x.to.role, x.to.id)]
        .sort().join('|') === pair)
      .sort((a, b) => chatAlbumMeta(a).albumIndex - chatAlbumMeta(b).albumIndex);
    let rest = siblings.filter(x => !gone.has(String(x.id)));
    if (!forBoth) rest = rest.filter(x => !chatDeletedFor(x, 'parent', parentId));
    if (!rest.length) continue;
    const caption = siblings.map(x => chatIsEnc(x) ? '' : String(x.text || ''))
      .find(t => t.trim());
    if (caption && !rest.some(x => String(x.text || '').trim())) {
      rest[0].text = caption;
    }
    if (forBoth) {
      if (rest.length === 1) {
        rest[0].albumId = null;
        rest[0].albumIndex = 0;
        rest[0].albumCount = 1;
      } else {
        rest.forEach((x, i) => { x.albumIndex = i; x.albumCount = rest.length; });
      }
    }
  }
}
// O'chirishni ro'yxatga qo'llaydi (joyida o'zgartiradi):
// forBoth=true — xabar butunlay ketadi (removed ga tushadi, fayli
// R2 dan ham o'chadi); forBoth=false — faqat ota-onaning o'zi
// uchun: deletedFor ga 'parent:<id>' qo'shiladi, xabar va fayl
// suhbatdosh uchun joyida qoladi. Albom elementma-element o'chadi.
// Qaytaradi: {deleted:[id...], removed:[msg...]} — deleted ikkala
// holatda ham o'chgan id lar.
function chatApplyDelete(list, ids, parentId, centerId, forBoth) {
  const wanted = new Set((ids || []).map(String));
  const universe = list.slice();
  const deleted = [];
  const removed = [];
  const gone = [];
  const kept = [];
  for (const m of list) {
    if (!wanted.has(String(m.id)) || !chatMessageDeletable(m, parentId, centerId)) {
      kept.push(m);
      continue;
    }
    gone.push(m);
    if (forBoth) {
      deleted.push(String(m.id));
      removed.push(m);
    } else {
      if (chatMarkDeletedFor(m, 'parent', parentId)) deleted.push(String(m.id));
      kept.push(m);
    }
  }
  list.splice(0, list.length, ...kept);
  if (gone.length) {
    chatFixAlbumsAfterDelete(universe, gone, parentId, centerId, !!forBoth);
  }
  // forBoth da o'chgan id lar tombstone bo'ladi (chat.deleted) —
  // eski snapshot qayta yozilsa ham xabar qaytib chiqmaydi.
  return { deleted, removed,
    tombstones: forBoth ? [...deleted] : [] };
}
// Tahrirlash: FAQAT sof matn xabari, faqat o'z xabari (from
// parent:<id>), tizim xabari emas. Ovoz/rasm/fayl/albom captioni
// tahrirlanmaydi (2026-12-30 qoida) — bunday xabar 'not_text'
// bilan rad etiladi, matni o'zgarmaydi. Bo'sh matn ham rad.
// Qaytaradi: {message} yoki {error:'not_found'|'empty'|'not_text'}
// — begona xabar not_found (mavjudligi oshkor bo'lmaydi).
function chatApplyEdit(list, messageId, parentId, centerId, rawText, nowIso, rawEnc) {
  const msg = (list || []).find(m => String(m.id) === String(messageId || ''));
  if (!msg || chatIsSystem(msg) || !msg.from ||
      chatKey(msg.from.role, msg.from.id) !== chatKey('parent', parentId) ||
      (msg.centerId && String(msg.centerId) !== String(centerId))) {
    return { error: 'not_found' };
  }
  if (msg.file || chatVoiceOf(msg) || chatVideoNoteOf(msg) || chatLocationOf(msg) ||
      (!chatIsEnc(msg) && chatForwardedFromMeta(msg.forwardedFrom)) ||
      (typeof msg.albumId === 'string' && msg.albumId.trim())) {
    return { error: 'not_text' };
  }
  // E2EE tahrir: yangi matn enc ichida, serverda text '' qoladi.
  // Eski plaintext xabar ham enc bilan tahrirlanishi mumkin.
  if (rawEnc != null) {
    if (chatEncTooLong(rawEnc)) return { error: 'too_long' };
    const enc = chatSanitizeEnc(rawEnc);
    if (!enc) return { error: 'bad_enc' };
    msg.enc = enc;
    msg.text = '';
    delete msg.forwardedFrom;
    msg.editedAt = nowIso || new Date().toISOString();
    return { message: chatNormalizeVideoNote(chatNormalizeVoice(msg)) };
  }
  // enc xabar plaintext bilan tahrirlanmaydi (sizib chiqmasin).
  if (chatIsEnc(msg)) return { error: 'bad_enc' };
  const text = String(rawText == null ? '' : rawText).trim().slice(0, CHAT_TEXT_MAX);
  if (!text) return { error: 'empty' };
  msg.text = text;
  msg.editedAt = nowIso || new Date().toISOString();
  return { message: chatNormalizeVideoNote(chatNormalizeVoice(msg)) };
}
// ===== Chat fayl dedup (Telegramdek) =====
// Kalit: chat/<sha256>.<ext> — markaz/foydalanuvchi kalitda yo'q,
// bir xil baytlar hamma panel va markazda bitta R2 obyektiga
// tushadi. Obyekt bor bo'lsa PUT o'tkazib yuboriladi (HeadObject),
// URL aynan bir xil qaytadi; xabar file {url,name,type,size}
// shakli o'zgarmaydi (name/type joriy so'rovdan olinadi).
// O'chirish siyosati: hash kalitli (dedup) obyekt xabar
// o'chirishda HECH QACHON R2 dan o'chirilmaydi. Global refcount
// xavfsiz emas: xabarlar har markaz qatorida alohida JSON
// (so'nggi 1000 ta), boshqa markaz/panel ham shu faylga havola
// qilishi mumkin; upload xabardan OLDIN bo'ladi — dedup-hit
// qilgan, hali xabar yubormagan foydalanuvchining havolasi hech
// qayerda yozilmagan, refcount 0 ko'rib o'chirsak uning xabari
// o'lik URL oladi; backendlar (CRM/teacher/student/parents)
// orasida umumiy lock ham yo'q, scan bilan delete orasida race
// qoladi. Narxi: oxirgi havola o'chganda obyekt R2 da qoladi
// (orphan) — kelajakda alohida GC kerak (barcha markazlarni
// scan + grace period, masalan 30 kun). Eski noyob kalitlar
// (chat/<markaz>/...) avvalgidek o'chadi, lekin shu markazda
// qolgan xabarlarda havola bo'lsa o'chmaydi.
const CHAT_DEDUP_KEY_RE = /^chat\/[a-f0-9]{64}\.[a-z0-9]{1,10}$/;
function chatDedupExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  return /^[a-z0-9]{1,10}$/.test(e) ? e : 'bin';
}
function chatFileSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
function chatDedupKey(buffer, ext) {
  return `chat/${chatFileSha256(buffer)}.${chatDedupExt(ext)}`;
}
function isChatDedupKey(key) {
  return CHAT_DEDUP_KEY_RE.test(String(key || ''));
}
// R2 kaliti faqat o'z bucketimizdagi chat fayli uchun olinadi:
// dedup kaliti (chat/<sha256>.<ext>, markazsiz) yoki eski noyob
// kalit (chat/<markaz>/...). Xabar fayli sifatida begona URL
// (masalan avatar yoki boshqa markazning eski fayli) berilgan
// bo'lsa, kalit olinmaydi va u o'chirilmaydi.
function r2ChatKeyFromUrl(url, publicUrl, centerId) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  const u = String(url || '');
  if (!base || !u.startsWith(base + '/')) return null;
  let key;
  try { key = decodeURIComponent(u.slice(base.length + 1).split(/[?#]/)[0]); }
  catch { return null; }
  if (isChatDedupKey(key)) return key;
  return key.startsWith(`chat/${centerId}/`) ? key : null;
}

// ===== Presence (online / oxirgi marta online) — umumiy protokol =====
// Har odamga notifications jadvalida bitta qator: id deterministik
// UUID (sha256 "presence|<centerId>|<role>|<personId>" hex, 8-4-4-4-12),
// recipientid=centerId, recipientrole='presence', sentby=personId,
// sentbyrole=role, title='presence', message='<role>:<personId>',
// type='presence', isread=true, isactive=false, expiresat=+365 kun.
// Heartbeat har panelda (faqat chatda emas) 25 soniyada keladi;
// oxirgi heartbeat 30 soniyadan eski bo'lmasa odam online.
const PRESENCE_ONLINE_MS = 30 * 1000;
// Offline yozuv (ilova/tab yopilganda pagehide beacon):
// message='<role>:<id>|off:<ms>', createdat/updatedat 151s
// orqaga suriladi — eski 150s oynali panel ham darhol offline
// ko'radi, yangi panel lastSeen ni aniq off vaqtidan oladi va
// online=false qiladi. Fon tabda beacon yuborilmaydi (ochiq
// tab heartbeat bilan online qoladi); beacon yetmasa 30s
// oyna tugagach offline bo'ladi (heartbeat 10s).
const PRESENCE_OFFLINE_BACKDATE_MS = 151 * 1000;
function presenceId(centerId, role, personId) {
  const hex = crypto.createHash('sha256')
    .update(`presence|${centerId}|${role}|${personId}`).digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20, 32)].join('-');
}
function presenceRow(centerId, role, personId, now, offline) {
  const at = now || new Date();
  const iso = new Date(at.getTime() -
    (offline ? PRESENCE_OFFLINE_BACKDATE_MS : 0)).toISOString();
  return {
    id: presenceId(centerId, role, personId),
    recipientid: String(centerId),
    recipientrole: 'presence',
    sentby: String(personId),
    sentbyrole: String(role),
    title: 'presence',
    message: `${role}:${personId}` +
      (offline ? `|off:${at.getTime()}` : ''),
    type: 'presence',
    isread: true,
    isactive: false,
    createdat: iso,
    updatedat: iso,
    expiresat: new Date(at.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString()
  };
}
function presenceOfflineAt(r) {
  const m = String((r && r.message) || '')
    .match(/\|off:(\d{10,16})$/);
  const t = m ? Number(m[1]) : NaN;
  return Number.isFinite(t) ? t : null;
}
// Qatorlardan "role:id" -> {online, lastSeen} xaritasi. Begona rol,
// buzilgan sana tashlab ketiladi; bir odamga bir nechta qator bo'lsa
// eng yangisi olinadi.
function presenceMapFromRows(list, nowMs) {
  const now = nowMs || Date.now();
  const map = {};
  for (const r of list || []) {
    if (!r || r.type !== 'presence') continue;
    let role = String(r.sentbyrole || '');
    let personId = String(r.sentby || '');
    if (!CHAT_ROLES.includes(role) || !personId) {
      const m = String(r.message || '').match(/^(admin|teacher|student|parent|staff):(.+)$/);
      if (!m) continue;
      role = m[1]; personId = m[2];
    }
    personId = personId.replace(/\|off:\d{10,16}$/, '');
    if (!CHAT_ROLES.includes(role) || !personId) continue;
    const off = presenceOfflineAt(r);
    const t = off !== null ? off
      : Date.parse(r.updatedat || r.createdat || '');
    if (!Number.isFinite(t)) continue;
    const key = chatKey(role, personId);
    if (map[key] && Date.parse(map[key].lastSeen) >= t) continue;
    map[key] = {
      online: off === null && now - t <= PRESENCE_ONLINE_MS,
      lastSeen: new Date(t).toISOString()
    };
  }
  return map;
}
function applyPresenceToContacts(contacts, map) {
  return (contacts || []).map(c => {
    const p = (map || {})[chatKey(c.role, c.id)];
    return { ...c, online: !!(p && p.online), lastSeen: p ? p.lastSeen : null };
  });
}
// Faqat o'z markazi qatorlari o'qiladi (recipientid=centerId).
// Presence o'qilmasa kontaktlar baribir chiqadi (offline ko'rinadi).
async function fetchPresenceMap(centerId) {
  try {
    const list = await rows('notifications', q => q
      .eq('recipientid', String(centerId)).eq('type', 'presence'));
    return presenceMapFromRows(list);
  } catch (e) {
    console.error('Presence o‘qilmadi:', e.message);
    return {};
  }
}
const presenceLimiter = rateLimit({ windowMs: 60 * 1000, max: 240, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });
app.post('/api/presence/heartbeat', requireConfig, auth, subscriptionGuard, presenceLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const row = presenceRow(parent._adminId, 'parent', parent.id);
    const { error } = await supabase.from('notifications')
      .upsert(row, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    return res.json({ success: true, online: true, lastSeen: row.updatedat });
  } catch (e) {
    console.error('Presence heartbeat:', e.message);
    res.status(500).json({ success: false, message: 'Presence saqlanmadi.' });
  }
});
// Ilova/tab yopilganda pagehide beacon (fetch keepalive):
// darhol offline, 30s oyna kutilmaydi. Fon tabda yuborilmaydi.
app.post('/api/presence/offline', requireConfig, auth, subscriptionGuard, presenceLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const row = presenceRow(parent._adminId, 'parent', parent.id,
      new Date(), true);
    const { error } = await supabase.from('notifications')
      .upsert(row, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    return res.json({ success: true, online: false });
  } catch (e) {
    console.error('Presence offline:', e.message);
    res.status(500).json({ success: false, message: 'Presence saqlanmadi.' });
  }
});

// clientId — yuborish idempotentligi: bir xil clientId bilan qayta
// urinish (tarmoq uzilishi, retry) ikkinchi xabar yaratmaydi,
// mavjud xabar qaytadi. Faqat shu yuboruvchining xabari topiladi.
function chatClientId(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^[A-Za-z0-9._:-]{8,80}$/.test(s) ? s : null;
}
function chatFindByClientId(list, clientId, role, id) {
  if (!clientId) return null;
  return (list || []).find(m => m && m.clientId === clientId && m.from &&
    chatKey(m.from.role, m.from.id) === chatKey(role, id)) || null;
}

// Sidebar/menyu Chat badge'i uchun yengil hisob: faqat o'qilmagan
// soni qaytadi (kontaktlar/preview/presence javobga kirmaydi).
// Qoida chatContactStats bilan bir xil: tizim xabari, o'zi uchun
// o'chirilgan, muddati o'tgan (chatMessagesOf) va endi kontakt
// bo'lmagan yuboruvchi (o'chirilgan o'qituvchi/o'quvchi — badge
// ochib bo'lmaydigan suhbatda qotib qolmasin) hisobga kirmaydi.
function chatUnreadCount(messages, me, contactKeys) {
  const myKey = chatKey(me.role, me.id);
  let n = 0;
  for (const m of messages || []) {
    if (!m || !m.from || !m.to || chatIsSystem(m)) continue;
    if (chatKey(m.to.role, m.to.id) !== myKey) continue;
    const fromKey = chatKey(m.from.role, m.from.id);
    if (fromKey === myKey) continue;
    if (contactKeys && !contactKeys.has(fromKey)) continue;
    if (chatDeletedFor(m, me.role, me.id)) continue;
    if (!chatIsReadBy(m, me.role, me.id)) n += 1;
  }
  return n;
}

app.get('/api/chat/unread', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    // Markaz qatori guard dan keladi; teachers/students/staff
    // qatorlari egress keshida (8s TTL) — 2s badge polli asosan
    // keshga uriladi, presence umuman o'qilmaydi.
    const data = await chatContactsData(parent, req._chatCenter);
    if (!data) return res.status(404).json({ success: false, message: 'Markaz topilmadi.' });
    const contactKeys = new Set(data.contacts.map(c => chatKey(c.role, c.id)));
    res.set('Cache-Control', 'no-store');
    return res.json({
      success: true,
      unreadTotal: chatUnreadCount(chatMessagesOf(data.center), chatMe(parent), contactKeys)
    });
  } catch (e) {
    console.error('Chat unread:', e.message);
    res.status(500).json({ success: false, message: "Ma'lumot yuklanmadi." });
  }
});

app.get('/api/chat/contacts', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const [data, presence] = await Promise.all([
      chatContactsData(parent, req._chatCenter),
      fetchPresenceMap(parent._adminId)
    ]);
    if (!data) return res.status(404).json({ success: false, message: 'Markaz topilmadi.' });
    const me = chatMe(parent);
    // Poll faqat o'qiydi: write-navbatga kirmaydi (yuborish
    // orqada qolmaydi). Muddati o'tganlar o'qishda filtrlanadi,
    // JSON dan tozalanishi keyingi haqiqiy yozuvda bo'ladi.
    const messages = chatMessagesOf(data.center);
    const disappearing = chatDisappearingMap(settingsOf(data.center).chat);
    const contacts = applyPresenceToContacts(
      chatContactStats(data.contacts, messages, me, disappearing), presence);
    return res.json({
      success: true, me, contacts,
      unreadTotal: contacts.reduce((s, c) => s + c.unread, 0)
    });
  } catch (e) {
    console.error('Chat contacts:', e.message);
    res.status(500).json({ success: false, message: "Ma'lumot yuklanmadi." });
  }
});

app.get('/api/chat/messages', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    const role = String(req.query.role || '');
    const id = String(req.query.id || '');
    const ctx = await chatTarget(req, res, role, id);
    if (!ctx) return;
    const me = chatMe(ctx.parent);
    const myKey = chatKey(me.role, me.id);
    const otherKey = chatKey(role, id);
    // Presence messages javobida ham: suhbatdosh ilovani yopsa
    // ochiq suhbatda online ~1s da o'chadi.
    const presencePromise = fetchPresenceMap(ctx.parent._adminId);
    // Tez yo'l: o'qilgan belgilash ham, muddati o'tgan tozalash
    // ham kerak bo'lmasa snapshot qaytadi — poll write-navbatda
    // turib yuborishni (soat) orqada qoldirmaydi.
    const snapshot = chatMessagesOf(ctx.center);
    const hasExpired = chatRawMessagesOf(ctx.center).length !== snapshot.length ||
      chatHasTombstoned(ctx.center);
    if (!hasExpired &&
        !chatThreadNeedsReadMark(snapshot, me, { role, id })) {
      const thread0 = snapshot.filter(m => {
        if (chatDeletedFor(m, me.role, me.id)) return false;
        const a = chatKey(m.from.role, m.from.id), b = chatKey(m.to.role, m.to.id);
        return (a === myKey && b === otherKey) || (a === otherKey && b === myKey);
      }).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const disappearing0 = chatDisappearingMap(settingsOf(ctx.center).chat);
      const timer0 = disappearing0[chatConvKey(me.role, me.id, role, id)] || 0;
      return res.json({
        success: true, me, messages: thread0,
        contact: applyPresenceToContacts(
          [{ ...ctx.contact, disappearing: timer0 }],
          await presencePromise)[0],
        disappearing: timer0, timer: timer0
      });
    }
    // Ochilgan suhbatdagi kelgan xabarlar o'qilgan deb belgilanadi.
    const { messages, disappearing } = await saveChatMessages(ctx.parent._adminId, (list) => {
      let changed = false;
      for (const m of list) {
        if (chatIsSystem(m)) continue; // tizim xabari unread emas
        if (chatDeletedFor(m, me.role, me.id)) continue;
        if (chatKey(m.to.role, m.to.id) === myKey && chatKey(m.from.role, m.from.id) === otherKey) {
          if (chatMarkRead(m, me.role, me.id)) changed = true;
        }
      }
      return changed;
    });
    const thread = messages.filter(m => {
      if (chatDeletedFor(m, me.role, me.id)) return false;
      const a = chatKey(m.from.role, m.from.id), b = chatKey(m.to.role, m.to.id);
      return (a === myKey && b === otherKey) || (a === otherKey && b === myKey);
    }).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const timer = (disappearing || {})[chatConvKey(me.role, me.id, role, id)] || 0;
    return res.json({
      success: true, me, messages: thread,
      contact: applyPresenceToContacts(
        [{ ...ctx.contact, disappearing: timer }],
        await presencePromise)[0],
      disappearing: timer, timer
    });
  } catch (e) {
    console.error('Chat messages:', e.message);
    res.status(500).json({ success: false, message: "Ma'lumot yuklanmadi." });
  }
});


// Chat xabari admin (CludeCRM) ga kelsa Bildirishnomalar sahifasiga
// ham yoziladi — CRM FCM kuzatuvchisi shu qatordan telefonga push
// yuboradi (ilova yopiq/ekran o'chiqda ham). Xato xabarni buzmaydi.
async function notifyAdminChat(message) {
  try {
    if (!supabase || !message || !message.to || message.to.role !== 'admin') return;
    const from = message.from || {};
    const file = message.file || null;
    const meta = chatAlbumMeta(message);
    // Albom bitta push beradi: faqat birinchi element (caption o'shanda).
    if (meta.albumId && meta.albumIndex > 0) return;
    const albumBody = meta.albumId
      ? meta.albumCount + ' ta ' + (meta.asDocument ? 'fayl'
        : file && String(file.type || '').startsWith('video/') ? 'video'
        : file && String(file.type || '').startsWith('image/') ? 'rasm' : 'fayl') + ' yubordi'
      : null;
    const body = chatNotifyBody(message) || chatVideoNotePreview(message) ||
      chatVoicePreview(message) || String(message.text || '').trim() ||
      chatLocationPreview(message) || albumBody || (file
      ? (!meta.asDocument && String(file.type || '').startsWith('image/') ? 'Rasm yubordi'
        : !meta.asDocument && String(file.type || '').startsWith('video/') ? 'Video yubordi'
        : 'Fayl yubordi: ' + String(file.name || 'fayl'))
      : 'Yangi xabar');
    const now = new Date().toISOString();
    const { error } = await supabase.from('notifications').insert({
      id: crypto.randomUUID(),
      recipientid: String(message.to.id),
      recipientrole: 'admin_customer',
      sentby: String(from.id || ''),
      sentbyname: String(from.name || 'Chat'),
      sentbyrole: String(from.role || ''),
      title: String(from.name || 'Chat').slice(0, 200),
      message: body.slice(0, 500),
      type: 'chat_message',
      isread: false,
      isactive: true,
      createdat: now,
      updatedat: now,
      expiresat: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    });
    if (error) console.error('Chat notification yozilmadi:', error.message);
  } catch (e) {
    console.error('Chat notification yozilmadi:', e.message);
  }
}

const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });
// Fayl yuklash alohida qattiqroq: har so'rov 50 MB gacha xotira oladi.
const chatUploadLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });

// Xabar yaratishning umumiy yo'li (POST /messages ham, bir so'rovli
// POST /send-file ham shu yerdan o'tadi): clientId takror bo'lsa
// mavjud xabar qaytadi (yangi yozuv yo'q), yo'qoladigan taymer
// expiresAt qo'yadi. Admin bildirishnomasi kutilmaydi
// (fire-and-forget) — push yozuvi xabar javobini sekinlashtirmaydi.
async function createChatMessage(ctx, { role, id, text, file, voice, videoNote, albumSource, clientId, location, forwardedFrom, enc }) {
  const me = chatMe(ctx.parent);
  const message = {
    id: crypto.randomUUID(),
    centerId: String(ctx.parent._adminId || ''),
    from: me,
    to: { role, id: String(id), name: ctx.contact.name },
    // enc bo'lsa plaintext serverga tushmaydi: text '', fayl umumiy,
    // forwardedFrom faqat payload ichida (serverda saqlanmaydi).
    text: enc ? '' : text,
    // Poster plaintext saqlanmaydi: u faqat enc payload ichida.
    file: file ? (() => { const f = { ...file }; delete f.poster;
      if (enc) { f.name = 'e2ee.bin';
        f.type = (voice || videoNote) ? file.type
          : 'application/octet-stream'; }
      return f; })() : file,
    createdAt: new Date().toISOString(),
    ...(enc ? { enc } : {}),
    ...(voice ? { voice } : {}),
    ...(videoNote ? { videoNote } : {}),
    ...(location && !enc ? { location } : {}),
    ...(forwardedFrom && !enc ? { forwardedFrom } : {}),
    ...(clientId ? { clientId } : {}),
    // Albom/hujjat maydonlari sanitizatsiya bilan saqlanadi va
    // javobda ham, pollda ham aynan shu ko'rinishda qaytadi.
    // Ovozli xabar albom bo'lmaydi.
    ...(voice || videoNote || location
      ? { albumId: null, albumIndex: 0, albumCount: 1, asDocument: false }
      : chatAlbumMeta(albumSource)),
    readBy: [chatKey(me.role, me.id), me.id]
  };
  let existing = null;
  let disappearing = 0;
  await saveChatMessages(ctx.parent._adminId, (list, state) => {
    disappearing = state.disappearing[chatConvKey(me.role, me.id, role, id)] || 0;
    existing = chatFindByClientId(list, clientId, me.role, me.id);
    if (existing) return false;
    if (disappearing) {
      message.expiresAt = new Date(Date.now() + disappearing * 1000).toISOString();
    }
    list.push(message);
    return true;
  });
  if (existing) return { message: existing, duplicate: true, disappearing };
  notifyAdminChat(message).catch(() => {});
  return { message, duplicate: false, disappearing };
}

// E2EE ochiq kalitlar: POST /api/chat/keys {deviceId, publicKey}
// — o'z role:id (parent:<id>) ostiga yoziladi, cap 10 qurilma.
// POST /api/chat/keys/list {targets:[{role,id}]} — faqat o'z
// markazi kontaktlari + o'zi; begona target bo'sh qaytadi.
app.post('/api/chat/keys', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const deviceId = chatDeviceIdMeta(req.body && req.body.deviceId);
    const publicKey = chatPublicKeyMeta(req.body && req.body.publicKey);
    if (!deviceId || !publicKey) {
      return res.status(400).json({ success: false, message: 'Kalit noto‘g‘ri.' });
    }
    const parent = await currentParent(req, res);
    if (!parent) return;
    const centerId = String(parent._adminId || '');
    await chatWrite(centerId, () => updateCenterSettings(centerId, (fresh) => {
      const settings = settingsOf(fresh);
      const oldChat = (settings.chat && typeof settings.chat === 'object' &&
        !Array.isArray(settings.chat)) ? settings.chat : {};
      const keys = chatRegisterKey(oldChat.keys, 'parent', parent.id, deviceId, publicKey);
      const deleted = chatDeletedMapOf(oldChat, Date.now());
      const messages = chatFilterTombstoned(
        Array.isArray(oldChat.messages) ? oldChat.messages : [], deleted);
      return { settings: { ...settings,
        chat: { ...oldChat, messages, deleted, keys } } };
    }));
    return res.json({ success: true, me: { role: 'parent', id: String(parent.id) } });
  } catch (e) {
    console.error('Chat keys:', e.message);
    res.status(500).json({ success: false, message: 'Kalit saqlanmadi.' });
  }
});
app.post('/api/chat/keys/list', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const targets = req.body && req.body.targets;
    if (!Array.isArray(targets) || targets.length > 50) {
      return res.status(400).json({ success: false, message: 'Targetlar noto‘g‘ri.' });
    }
    const parent = await currentParent(req, res);
    if (!parent) return;
    const data = await chatContactsData(parent, req._chatCenter);
    if (!data) return res.status(404).json({ success: false, message: 'Markaz topilmadi.' });
    const allowed = new Set(data.contacts.map(c => chatKey(c.role, c.id)));
    allowed.add(chatKey('parent', parent.id));
    const keys = chatKeysForTargets(
      settingsOf(data.center).chat && settingsOf(data.center).chat.keys,
      targets, allowed);
    return res.json({
      success: true,
      me: { role: 'parent', id: String(parent.id) },
      keys
    });
  } catch (e) {
    console.error('Chat keys list:', e.message);
    res.status(500).json({ success: false, message: 'Kalitlar yuklanmadi.' });
  }
});

// Pending/rewrap ishlari: men ishtirokchi bo'lgan enc
// xabarlardan ikkala tomonning ro'yxatdagi biror qurilmasida
// wrap yo'qlari (keyin qo'shilgan qurilma ham) — missing
// qurilmalar kaliti bilan qaytadi, mijoz rewrap qilib
// /api/chat/rewrap ga yuboradi. Cap 50.
app.post('/api/chat/pending', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const data = await chatContactsData(parent, req._chatCenter);
    if (!data) return res.status(404).json({ success: false, message: 'Markaz topilmadi.' });
    const me = { role: 'parent', id: String(parent.id) };
    const chat = settingsOf(data.center).chat;
    const pending = chatPendingJobs(
      chatMessagesOf(data.center), chat && chat.keys, chatKey(me.role, me.id),
      req.body && req.body.deviceId);
    return res.json({ success: true, me, pending });
  } catch (e) {
    console.error('Chat pending:', e.message);
    res.status(500).json({ success: false, message: 'Pending xabarlar yuklanmadi.' });
  }
});

// Rewrap: suhbat ishtirokchisi (yuboruvchi yoki qabul
// qiluvchi) content kalitni ikkala tomonning wrapi yo'q
// ro'yxatdagi qurilmalariga qayta o'rab yuboradi
// {messageId, wrap}. Mavjud wrap ustidan yozilmaydi; qabul
// qiluvchi to'liq o'ralgach enc.pendingFor tozalanadi.
app.post('/api/chat/rewrap', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const messageId = String((req.body && req.body.messageId) || '').trim();
    if (!messageId) {
      return res.status(400).json({ success: false, message: 'Xabar tanlanmadi.' });
    }
    const parent = await currentParent(req, res);
    if (!parent) return;
    const meKey = chatKey('parent', parent.id);
    let result = { error: 'not_found' };
    await saveChatMessages(String(parent._adminId || ''), (list, state) => {
      result = chatApplyRewrap(list, messageId, meKey,
        req.body && req.body.wrap, state && state.keys);
      return !!(result.message && result.changed);
    });
    if (result.error === 'not_own') {
      return res.status(403).json({ success: false, message: "Faqat o'z suhbatingiz xabarini yetkazishingiz mumkin." });
    }
    if (result.error === 'bad_wrap') {
      return res.status(400).json({ success: false, message: 'Shifrlangan kalit noto‘g‘ri.' });
    }
    if (result.error) {
      return res.status(404).json({ success: false, message: 'Xabar topilmadi.' });
    }
    return res.json({ success: true, message: result.message,
      already: !!result.already });
  } catch (e) {
    console.error('Chat rewrap:', e.message);
    res.status(500).json({ success: false, message: 'Xabar yetkazilmadi.' });
  }
});

app.post('/api/chat/messages', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const role = String((req.body && req.body.toRole) || '');
    const id = String((req.body && req.body.toId) || '');
    const text = String((req.body && req.body.text) || '').trim().slice(0, CHAT_TEXT_MAX);
    if (req.body && req.body.file && Number(req.body.file.size) > CHAT_MAX_FILE_SIZE) {
      return res.status(400).json({ success: false, message: CHAT_FILE_TOO_BIG });
    }
    const file = chatValidateFile(req.body && req.body.file);
    if (file === undefined) return res.status(400).json({ success: false, message: 'Fayl noto‘g‘ri.' });
    // Yangi joylashuv yuborish o'chirilgan (2026-12-30): eski
    // joylashuv xabarlari o'qiladi/forward qilinadi, yangisi rad.
    if (chatNewLocationRejected(req.body)) {
      return res.status(400).json({ success: false, message: 'Joylashuv yuborish o‘chirilgan.' });
    }
    const location = null;
    let enc = null;
    if (req.body && req.body.enc != null) {
      if (chatEncTooLong(req.body.enc)) {
        return res.status(413).json({ success: false, message: CHAT_TOO_LONG });
      }
      enc = chatSanitizeEnc(req.body.enc);
      if (!enc) return res.status(400).json({ success: false, message: 'Shifrlangan xabar noto‘g‘ri.' });
    }
    if (!enc && !text && !file) return res.status(400).json({ success: false, message: 'Xabar bo‘sh.' });
    // Ovozli xabar: voice message.voice da ham, file.voice da ham
    // kelishi mumkin (kanonik protokol) — ikkalasi ham qabul
    // qilinadi, saqlashda ikkala joyga ham yoziladi.
    let voice = null;
    const rawVoice = (req.body && req.body.voice != null) ? req.body.voice
      : (file && file.voice != null ? file.voice : null);
    if (rawVoice != null) {
      voice = chatVoiceMeta(rawVoice, file);
      if (!voice) return res.status(400).json({ success: false, message: 'Ovozli xabar noto‘g‘ri.' });
      file.voice = voice;
    } else if (file && file.voice) {
      delete file.voice;
    }
    // Dumaloq video xabar: videoNote message da ham, file da ham
    // kelishi mumkin — saqlashda ikkala joyga ham yoziladi.
    let videoNote = null;
    const rawVideoNote = (req.body && req.body.videoNote != null)
      ? req.body.videoNote
      : (file && file.videoNote != null ? file.videoNote : null);
    if (rawVideoNote != null) {
      videoNote = chatVideoNoteMeta(rawVideoNote, file);
      if (!videoNote) return res.status(400).json({ success: false, message: 'Video xabar noto‘g‘ri.' });
      file.videoNote = videoNote;
    } else if (file && file.videoNote) {
      delete file.videoNote;
    }
    const ctx = await chatTarget(req, res, role, id);
    if (!ctx) return;
    const created = await createChatMessage(ctx, {
      role, id, text: location ? '' : text, file, voice, videoNote, location, enc,
      albumSource: req.body,
      clientId: chatClientId(req.body && req.body.clientId)
    });
    return res.status(created.duplicate ? 200 : 201).json({
      success: true, message: created.message, disappearing: created.disappearing
    });
  } catch (e) {
    console.error('Chat send:', e.message);
    res.status(500).json({ success: false, message: 'Xabar yuborilmadi.' });
  }
});

// Tahrirlash (umumiy protokol): POST /api/chat/edit
// {messageId, text} — ota-ona paneli chat prefiksi /api/chat
// (mavjud /api/chat/messages, .../delete bilan bir xil), shuning
// uchun /api/chat/messages/edit ham alias sifatida ishlaydi.
// Faqat o'z xabari; javobda yangilangan xabar (editedAt bilan).
async function chatEditHandler(req, res) {
  try {
    const messageId = String((req.body && (req.body.messageId || req.body.id)) || '');
    if (!messageId) return res.status(400).json({ success: false, message: 'Xabar tanlanmadi.' });
    const parent = await currentParent(req, res);
    if (!parent) return;
    const centerId = String(parent._adminId || '');
    let result = { error: 'not_found' };
    await saveChatMessages(centerId, (list) => {
      result = chatApplyEdit(list, messageId, parent.id, centerId,
        req.body && req.body.text, null, req.body && req.body.enc);
      return !result.error;
    });
    if (result.error === 'empty') {
      return res.status(400).json({ success: false, message: 'Xabar bo‘sh bo‘lishi mumkin emas.' });
    }
    if (result.error === 'too_long') {
      return res.status(413).json({ success: false, message: CHAT_TOO_LONG });
    }
    if (result.error === 'bad_enc') {
      return res.status(400).json({ success: false, message: 'Shifrlangan xabar noto‘g‘ri.' });
    }
    if (result.error === 'not_text') {
      return res.status(400).json({ success: false, message: 'Faqat matnli xabar tahrirlanadi.' });
    }
    if (result.error) {
      return res.status(404).json({ success: false, message: 'Xabar topilmadi.' });
    }
    return res.json({ success: true, message: result.message });
  } catch (e) {
    console.error('Chat edit:', e.message);
    res.status(500).json({ success: false, message: 'Xabar tahrirlanmadi.' });
  }
}
app.post('/api/chat/edit', requireConfig, auth, subscriptionGuard, chatLimiter, chatEditHandler);
app.post('/api/chat/messages/edit', requireConfig, auth, subscriptionGuard, chatLimiter, chatEditHandler);

// Yo'qoladigan xabarlar taymeri: POST /api/chat/disappearing
// {toRole, toId, seconds} — seconds 0/3600/86400/604800.
// Taymer telegramsettings.chat.disappearing[convKey] da saqlanadi,
// suhbatga tizim xabari tushadi (markazda chip bo'lib chiqadi,
// unread/select ga kirmaydi). Javobda timer qaytadi.
app.post('/api/chat/disappearing', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const role = String((req.body && req.body.toRole) || '');
    const id = String((req.body && req.body.toId) || '');
    const seconds = chatDisappearingSeconds(req.body && req.body.seconds);
    if (seconds === null) {
      return res.status(400).json({ success: false, message: 'Taymer noto‘g‘ri.' });
    }
    const ctx = await chatTarget(req, res, role, id);
    if (!ctx) return;
    const me = chatMe(ctx.parent);
    const convKey = chatConvKey(me.role, me.id, role, id);
    let systemMessage = null;
    await saveChatMessages(ctx.parent._adminId, (list, state) => {
      const prev = state.disappearing[convKey] || 0;
      if (prev === seconds) return false; // o'zgarish yo'q
      if (seconds) state.disappearing[convKey] = seconds;
      else delete state.disappearing[convKey];
      systemMessage = {
        id: crypto.randomUUID(),
        centerId: String(ctx.parent._adminId || ''),
        type: 'system',
        system: { kind: 'disappearing', seconds, byRole: me.role, byId: me.id },
        from: me,
        to: { role, id: String(id), name: ctx.contact.name },
        text: '', file: null, createdAt: new Date().toISOString(),
        albumId: null, albumIndex: 0, albumCount: 1, asDocument: false,
        readBy: [chatKey(me.role, me.id), me.id, chatKey(role, id), String(id)]
      };
      list.push(systemMessage);
      return true;
    });
    return res.json({
      success: true, disappearing: seconds, timer: seconds,
      convKey, message: systemMessage
    });
  } catch (e) {
    console.error('Chat disappearing:', e.message);
    res.status(500).json({ success: false, message: 'Taymer saqlanmadi.' });
  }
});

// ===== Forward qilish (Telegramdek, ko'pi bilan 40 ta) =====
// POST /api/chat/forward {ids, toRole, toId, clientId?} — manba
// xabarlar faqat ota-ona o'zi qatnashgan (from/to parent:<id>),
// o'z markazi suhbatlaridan olinadi; begona/o'zi uchun o'chirilgan/
// tizim/muddati o'tgan xabar forward bo'lmaydi. Qabul qiluvchi
// chatTarget orqali tekshiriladi (faqat o'z markazi kontakti).
// Tartib suhbatdagi tartibda saqlanadi; media/ovoz/fayl URL i
// qayta ishlatiladi (qayta yuklash yo'q), caption saqlanadi,
// albom yangi albumId bilan qayta guruhlanadi (qisman tanlansa
// ham caption birinchi elementga o'tadi). forwardedFrom — asl
// yuboruvchi (qayta forwardda ham o'sha qoladi).
const CHAT_FORWARD_MAX = 40;
function chatForwardIds(body) {
  const raw = body && body.ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > CHAT_FORWARD_MAX) return null;
  const ids = [...new Set(raw
    .map(v => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '')
    .filter(Boolean))];
  return ids.length ? ids : null;
}
function chatMessageForwardable(msg, parentId, centerId, nowMs) {
  if (!msg || !msg.from || !msg.to || chatIsSystem(msg)) return false;
  if (msg.centerId && String(msg.centerId) !== String(centerId)) return false;
  if (chatIsExpired(msg, nowMs)) return false;
  if (chatDeletedFor(msg, 'parent', parentId)) return false;
  const me = chatKey('parent', parentId);
  return chatKey(msg.from.role, msg.from.id) === me ||
    chatKey(msg.to.role, msg.to.id) === me;
}
// Sof mantiq: list ichidan forward nusxalarini yasaydi (list ga
// qo'shmaydi — route saveChatMessages ichida push qiladi).
// Qaytaradi: {messages:[...]} yoki {error:'not_found'} — bitta
// xabar ham topilmasa/forward bo'lmasa hech narsa yuborilmaydi.
function chatBuildForward(list, ids, me, target, centerId, opts) {
  const o = opts || {};
  const wanted = new Set((ids || []).map(String));
  // Suhbat tartibi: list dagi joylashuv (yozilish tartibi).
  const sources = (list || []).filter(m => wanted.has(String(m.id)));
  if (sources.length !== wanted.size) return { error: 'not_found' };
  for (const m of sources) {
    if (!chatMessageForwardable(m, me.id, centerId, o.nowMs)) {
      return { error: 'not_found' };
    }
  }
  // enc xabarni server nusxalamaydi: frontend ochib, yangi
  // qabul qiluvchiga qayta shifrlab yuboradi.
  if (sources.some(m => chatIsEnc(m))) return { error: 'e2ee' };
  const timer = Number(o.disappearing) || 0;
  const baseTime = o.nowMs || Date.now();
  // Albom guruhlari: bir xil albumId + bir xil suhbat juftligi.
  const albumGroups = new Map();
  for (const m of sources) {
    const meta = chatAlbumMeta(m);
    if (!meta.albumId) continue;
    const key = meta.albumId + '|' + chatKey(m.from.role, m.from.id) +
      '|' + chatKey(m.to.role, m.to.id);
    if (!albumGroups.has(key)) albumGroups.set(key, []);
    albumGroups.get(key).push(m);
  }
  const albumPlan = new Map(); // source id -> {albumId, albumIndex, albumCount, caption}
  for (const [key, group] of albumGroups) {
    const sorted = group.slice().sort((a, b) =>
      chatAlbumMeta(a).albumIndex - chatAlbumMeta(b).albumIndex);
    // Caption: tanlanganlar ichidagi birinchi matn; bo'lmasa asl
    // albomning caption i (tanlanmagan birinchi elementda bo'lishi
    // mumkin) — Telegramdek caption yo'qolmaydi.
    let caption = sorted.map(x => String(x.text || '').trim()).filter(Boolean)[0] || '';
    if (!caption) {
      const orig = (list || []).filter(x => x && x.from && x.to &&
        chatAlbumMeta(x).albumId === chatAlbumMeta(sorted[0]).albumId &&
        chatKey(x.from.role, x.from.id) === chatKey(sorted[0].from.role, sorted[0].from.id) &&
        chatKey(x.to.role, x.to.id) === chatKey(sorted[0].to.role, sorted[0].to.id))
        .sort((a, b) => chatAlbumMeta(a).albumIndex - chatAlbumMeta(b).albumIndex);
      caption = orig.map(x => String(x.text || '').trim()).filter(Boolean)[0] || '';
    }
    const newAlbumId = sorted.length > 1
      ? 'album:' + (o.albumSeed || crypto.randomUUID()) + ':' +
        crypto.createHash('sha256').update(key).digest('hex').slice(0, 10)
      : null;
    sorted.forEach((m, i) => {
      albumPlan.set(String(m.id), {
        albumId: newAlbumId, albumIndex: newAlbumId ? i : 0,
        albumCount: newAlbumId ? sorted.length : 1,
        caption: i === 0 ? caption : ''
      });
    });
  }
  const messages = sources.map((m, i) => {
    const voice = chatVoiceOf(m);
    const videoNote = chatVideoNoteOf(m);
    const location = chatLocationOf(m);
    const plan = albumPlan.get(String(m.id));
    const file = m.file ? { ...m.file } : null; // URL qayta ishlatiladi
    if (file) delete file.poster; // poster faqat E2EE payload da
    if (voice && file) file.voice = voice;
    else if (file && file.voice) delete file.voice;
    if (videoNote && file) file.videoNote = videoNote;
    else if (file && file.videoNote) delete file.videoNote;
    const forwardedFrom = chatForwardedFromMeta(m.forwardedFrom) || {
      role: m.from.role, id: String(m.from.id),
      name: String(m.from.name || '').trim() || 'Foydalanuvchi'
    };
    return {
      id: crypto.randomUUID(),
      centerId: String(centerId),
      from: { role: me.role, id: String(me.id), name: me.name },
      to: { role: target.role, id: String(target.id), name: target.name },
      text: plan ? plan.caption : String(m.text || ''),
      file,
      ...(voice ? { voice } : {}),
      ...(videoNote ? { videoNote } : {}),
      ...(location ? { location } : {}),
      forwardedFrom,
      createdAt: new Date(baseTime + i).toISOString(),
      ...(timer ? { expiresAt: new Date(baseTime + timer * 1000).toISOString() } : {}),
      ...(o.clientId ? { clientId: o.clientId + ':' + i } : {}),
      albumId: plan ? plan.albumId : null,
      albumIndex: plan ? plan.albumIndex : 0,
      albumCount: plan ? plan.albumCount : 1,
      asDocument: videoNote ? false : m.asDocument === true,
      readBy: [chatKey(me.role, me.id), String(me.id)]
    };
  });
  return { messages };
}
app.post('/api/chat/forward', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const ids = chatForwardIds(req.body);
    if (!ids) {
      return res.status(400).json({ success: false, message: 'Forward uchun ko‘pi bilan 40 ta xabar tanlanadi.' });
    }
    const role = String((req.body && req.body.toRole) || '');
    const id = String((req.body && req.body.toId) || '');
    const ctx = await chatTarget(req, res, role, id);
    if (!ctx) return;
    const me = chatMe(ctx.parent);
    const centerId = String(ctx.parent._adminId || '');
    const clientId = chatClientId(req.body && req.body.clientId);
    let result = { error: 'not_found' };
    let duplicate = false;
    await saveChatMessages(centerId, (list, state) => {
      // Retry: shu clientId bilan forward allaqachon ketgan bo'lsa
      // nusxalar qayta yaratilmaydi, mavjudlari qaytadi.
      if (clientId) {
        const existing = list.filter(m => m && m.clientId &&
          String(m.clientId).indexOf(clientId + ':') === 0 && m.from &&
          chatKey(m.from.role, m.from.id) === chatKey(me.role, me.id));
        if (existing.length) {
          duplicate = true;
          result = { messages: existing };
          return false;
        }
      }
      const timer = state.disappearing[chatConvKey(me.role, me.id, role, id)] || 0;
      result = chatBuildForward(list, ids, me, ctx.contact, centerId,
        { disappearing: timer, clientId });
      if (result.error) return false;
      for (const m of result.messages) list.push(m);
      return true;
    });
    if (result.error === 'e2ee') {
      return res.status(400).json({ success: false, code: 'E2EE_CLIENT_FORWARD',
        message: 'Shifrlangan xabar qurilmada qayta shifrlab yuboriladi.' });
    }
    if (result.error) {
      return res.status(404).json({ success: false, message: 'Xabar topilmadi.' });
    }
    // Admin ga bitta bildirishnoma (birinchi xabar; albomda ham
    // notifyAdminChat faqat birinchi elementni yuboradi).
    if (!duplicate && result.messages.length) {
      notifyAdminChat(result.messages[0]).catch(() => {});
    }
    return res.status(duplicate ? 200 : 201).json({
      success: true, messages: result.messages, count: result.messages.length
    });
  } catch (e) {
    console.error('Chat forward:', e.message);
    res.status(500).json({ success: false, message: 'Xabar forward qilinmadi.' });
  }
});

// Fayl yuklash: R2 (teacher backend bilan bir xil R2_* envlar).
const R2_ENV = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID', 'R2_BUCKET_NAME', 'R2_PUBLIC_URL'];
const r2Configured = () => R2_ENV.every(k => process.env[k]);
let s3 = null;
function r2Client() {
  if (!r2Configured()) return null;
  if (!s3) {
    const { S3Client } = require('@aws-sdk/client-s3');
    s3 = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }
    });
  }
  return s3;
}
// Obyekt R2 da bormi: HeadObject. 404 — yo'q, PUT kerak.
// Boshqa xato ham PUT ga qaytaradi: bir xil kalit+bayt bilan PUT
// idempotent, shunchaki dedup tejami yo'qoladi, upload buzilmaydi.
// Hajm mos kelmasa obyekt buzilgan deb qayta yoziladi.
async function r2ChatObjectExists(client, bucket, key, size) {
  const { HeadObjectCommand } = require('@aws-sdk/client-s3');
  try {
    const head = await client.send(new HeadObjectCommand({
      Bucket: bucket, Key: key
    }), { abortSignal: AbortSignal.timeout(10000) });
    return !(head && typeof head.ContentLength === 'number' &&
      head.ContentLength !== size);
  } catch (e) {
    const status = e && e.$metadata && e.$metadata.httpStatusCode;
    if (status !== 404 && e.name !== 'NotFound' && e.name !== 'NoSuchKey') {
      console.error('Chat dedup HeadObject:', e.message);
    }
    return false;
  }
}
// Bir jarayondagi parallel bir xil uploadlar (albomda bir rasm
// ikki marta, tugmani ikki marta bosish) birlashtiriladi: keyingi
// birinchisi tugashini kutadi, keyin HeadObject bilan topib PUT
// qilmaydi. Boshqa jarayon/backend bilan race qolsa ham xavfsiz:
// ikkala PUT ham bir xil kalitga bir xil bayt yozadi.
// Eslatma: dedup-hit da birinchi yozuvchining ContentType/
// ContentDisposition i qoladi (masalan avval media, keyin
// asDocument yuklansa URL da attachment bo'lmaydi; karta
// asDocument bayrog'i bilan hujjat bo'lib chiqaveradi).
const chatUploadInFlight = new Map(); // dedup key -> Promise
// 1 MB dan kichik faylda (ovozli xabarlar shu yerda) HeadObject
// tekshiruvi o'tkazib yuboriladi: tekshiruvning o'zi PUT dan
// sekin emas, lekin bitta ortiqcha round-trip ovoz yuborishni
// kechiktiradi. Bir xil kalit+bayt bilan PUT idempotent — obyekt
// allaqachon bo'lsa ham xuddi shu baytlar qayta yoziladi, URL
// o'zgarmaydi. Katta faylda dedup tekshiruvi saqlanadi.
const CHAT_DEDUP_HEAD_MIN = 1024 * 1024;
async function uploadChatFileDedup({ client, bucket, publicUrl, buffer, ext, contentType, contentDisposition }) {
  const key = chatDedupKey(buffer, ext);
  const url = `${String(publicUrl || '').replace(/\/$/, '')}/${key}`;
  const pending = chatUploadInFlight.get(key);
  if (pending) {
    try {
      await pending;
      // Parallel bir xil upload tugadi — obyekt joyida, qayta
      // HEAD/PUT shart emas.
      return { url, key, deduped: true };
    } catch { /* o'zimiz qayta urinamiz */ }
  }
  const run = (async () => {
    if (buffer.length >= CHAT_DEDUP_HEAD_MIN &&
        await r2ChatObjectExists(client, bucket, key, buffer.length)) {
      return { url, key, deduped: true };
    }
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await client.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: buffer,
      ContentType: contentType, CacheControl: 'public, max-age=31536000',
      ...(contentDisposition ? { ContentDisposition: contentDisposition } : {})
    }), { abortSignal: AbortSignal.timeout(60000) });
    return { url, key, deduped: false };
  })();
  chatUploadInFlight.set(key, run);
  try { return await run; }
  finally {
    if (chatUploadInFlight.get(key) === run) chatUploadInFlight.delete(key);
  }
}
async function uploadChatToR2(buffer, ext, contentType, contentDisposition) {
  const client = r2Client();
  if (!client) throw new Error('R2 ulanmagan: serverga R2_* env qo‘shish kerak.');
  const { url } = await uploadChatFileDedup({
    client, bucket: process.env.R2_BUCKET_NAME,
    publicUrl: process.env.R2_PUBLIC_URL,
    buffer, ext, contentType, contentDisposition
  });
  return url;
}
// Ikkala tomon uchun o'chirilgan xabarlardan R2 dan o'chirishga
// ruxsat etilgan kalitlar: faqat eski noyob kalitlar va faqat
// qolgan xabarlarda havolasi bo'lmasa. Dedup (hash) kalitlar
// hech qachon kirmaydi (sabab yuqorida, dedup izohida).
// Albomda bir fayl bir necha xabarda bo'lsa, bittasi o'chganda
// qolganlari havolasi faylni saqlab qoladi.
function chatDeletableR2Keys(removed, remaining, publicUrl, centerId) {
  const stillUsed = new Set((remaining || [])
    .map(m => m && m.file && m.file.url).filter(Boolean).map(String));
  const keys = [];
  for (const m of removed || []) {
    const url = m && m.file && m.file.url;
    if (!url || stillUsed.has(String(url))) continue;
    const key = r2ChatKeyFromUrl(url, publicUrl, centerId);
    if (!key || isChatDedupKey(key)) continue;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}
// O'chirilgan xabarlar faylini R2 dan ham olib tashlashga
// harakat: xato bo'lsa ham xabar o'chishi to'xtamaydi (faqat
// log). Faqat o'zi uchun o'chirishda removed bo'sh — R2 ga
// umuman tegilmaydi, fayl suhbatdosh uchun joyida qoladi.
async function deleteChatFilesFromR2(removed, remaining, centerId, deps) {
  const d = deps || {};
  const publicUrl = d.publicUrl !== undefined ? d.publicUrl : process.env.R2_PUBLIC_URL;
  const keys = chatDeletableR2Keys(removed, remaining, publicUrl, centerId);
  const client = d.client !== undefined ? d.client : r2Client();
  if (!client || !keys.length) return [];
  const bucket = d.bucket !== undefined ? d.bucket : process.env.R2_BUCKET_NAME;
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const deleted = [];
  await Promise.all(keys.map(async (key) => {
    try {
      await client.send(new DeleteObjectCommand({
        Bucket: bucket, Key: key
      }), { abortSignal: AbortSignal.timeout(10000) });
      deleted.push(key);
    } catch (e) {
      console.error('Chat fayli R2 dan o‘chirilmadi:', e.message);
    }
  }));
  return deleted;
}
// Har qanday fayl yuboriladi (50 MB gacha; 8 MB dan katta fayl
// frontendda 2 MB bo'laklar bilan /api/chat/upload-chunk orqali
// keladi, bu yerda yig'ilib xuddi shu shaklda R2 ga tushadi). Brauzerda ochilsa xavfli
// turlar (html/svg/js/exe...) taqiqlanmaydi, lekin R2 ga
// application/octet-stream + attachment sifatida saqlanadi —
// bosilganda sahifa bo'lib ochilmaydi, yuklab olinadi.
const CHAT_DOWNLOAD_EXTS = ['html', 'htm', 'xhtml', 'svg', 'xml', 'js', 'mjs', 'exe', 'bat', 'cmd', 'sh', 'ps1', 'vbs', 'wsf', 'hta', 'jar', 'com', 'msi', 'dll', 'php', 'jsp', 'asp', 'aspx'];
const CHAT_DOWNLOAD_TYPES = ['text/html', 'image/svg+xml', 'text/javascript', 'application/javascript', 'application/x-msdownload', 'application/x-sh', 'text/x-shellscript'];
function chatFileDisposition(name) {
  const safe = String(name || 'fayl').replace(/["\\\r\n]/g, '_');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}
const uploadChatFile = multer({ storage: multer.memoryStorage(), limits: { fileSize: CHAT_MAX_FILE_SIZE } });
// Yuklangan baytlarni dedup kalit bilan R2 ga qo'yadi va xabar
// file shaklini qaytaradi {url,name,type,size} — oddiy upload ham,
// chunk yig'ish ham shu yo'ldan o'tadi.
async function storeChatUpload(buffer, origName, rawType, asDocument) {
  const type = String(rawType || 'application/octet-stream').toLowerCase();
  const name = String(origName || 'fayl').slice(0, 200);
  const extMatch = name.match(/\.([a-z0-9]{1,10})$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'bin';
  const asDownload = CHAT_DOWNLOAD_EXTS.includes(ext) || CHAT_DOWNLOAD_TYPES.includes(type);
  // Hujjat sifatida yuborilgan rasm/video ham attachment bo'lib
  // saqlanadi: bosilsa ochilmay, yuklab olinadi (type saqlanadi).
  const isMedia = !asDownload && !asDocument &&
    (type.startsWith('image/') || type.startsWith('video/') || type.startsWith('audio/'));
  const storedType = asDownload ? 'application/octet-stream' : type;
  // Dedup: kalit chat/<sha256>.<ext>, bir xil fayl qayta yuklansa
  // PUT bo'lmaydi, URL bir xil qaytadi.
  const url = await uploadChatToR2(buffer, ext, storedType,
    isMedia ? null : chatFileDisposition(name));
  return { url, name, type: storedType, size: buffer.length };
}
app.post('/api/chat/upload', requireConfig, auth, subscriptionGuard, chatUploadLimiter, requireCurrentParent, (req, res) => {
  uploadChatFile.single('file')(req, res, async (err) => {
    try {
      if (err) {
        return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE'
          ? CHAT_FILE_TOO_BIG : 'Fayl yuklanmadi.' });
      }
      const parent = req.currentParent;
      if (!r2Configured()) return res.status(503).json({ success: false, message: 'R2 ulanmagan!' });
      if (!req.file || !req.file.buffer.length) return res.status(400).json({ success: false, message: 'Fayl tanlanmadi!' });
      const asDocument = req.body && (req.body.asDocument === '1' || req.body.asDocument === 'true');
      const file = await storeChatUpload(req.file.buffer,
        req.file.originalname, req.file.mimetype, asDocument);
      return res.json({ success: true, ...file, file });
    } catch (e) {
      console.error('Chat upload:', e.message);
      res.status(500).json({ success: false, message: 'Fayl yuklanmadi.' });
    }
  });
});

// Bir so'rovda yuklash + xabar (umumiy protokol): POST
// /api/chat/send-file multipart {file, toRole, toId, text,
// voice (JSON), albumId, albumIndex, albumCount, asDocument,
// clientId}. Frontend 8 MB gacha shu yo'ldan ketadi (ovozli
// xabar ham) — avvalgi upload + messages ikki round-trip o'rniga
// bitta. 8 MB dan katta fayl chunk yo'lida qoladi. clientId
// takror bo'lsa fayl qayta yuklanmaydi, mavjud xabar qaytadi.
// Javob: {success, message, disappearing}.
app.post('/api/chat/send-file', requireConfig, auth, subscriptionGuard, chatUploadLimiter, requireCurrentParent, (req, res) => {
  uploadChatFile.single('file')(req, res, async (err) => {
    try {
      if (err) {
        return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE'
          ? CHAT_FILE_TOO_BIG : 'Fayl yuklanmadi.' });
      }
      const parent = req.currentParent;
      if (!r2Configured()) return res.status(503).json({ success: false, message: 'R2 ulanmagan!' });
      if (!req.file || !req.file.buffer.length) {
        return res.status(400).json({ success: false, message: 'Fayl tanlanmadi!' });
      }
      const body = req.body || {};
      const role = String(body.toRole || '');
      const id = String(body.toId || '');
      const text = String(body.text || '').trim().slice(0, CHAT_TEXT_MAX);
      const clientId = chatClientId(body.clientId);
      let enc = null;
      if (body.enc != null && body.enc !== '') {
        let rawEnc = body.enc;
        if (typeof rawEnc === 'string') {
          try { rawEnc = JSON.parse(rawEnc); } catch { rawEnc = null; }
        }
        if (chatEncTooLong(rawEnc)) {
          return res.status(413).json({ success: false, message: CHAT_TOO_LONG });
        }
        enc = chatSanitizeEnc(rawEnc);
        if (!enc) {
          return res.status(400).json({ success: false, message: 'Shifrlangan xabar noto‘g‘ri.' });
        }
      }
      // Ovoz meta yuklashdan oldin tekshiriladi (noto'g'ri bo'lsa
      // R2 ga ortiqcha obyekt tushmaydi).
      let voice = null;
      if (body.voice != null && body.voice !== '') {
        let rawVoice = body.voice;
        if (typeof rawVoice === 'string') {
          try { rawVoice = JSON.parse(rawVoice); } catch { rawVoice = null; }
        }
        voice = chatVoiceMeta(rawVoice, { type: req.file.mimetype });
        if (!voice) return res.status(400).json({ success: false, message: 'Ovozli xabar noto‘g‘ri.' });
      }
      // Dumaloq video meta ham yuklashdan oldin tekshiriladi.
      let videoNote = null;
      if (body.videoNote != null && body.videoNote !== '') {
        let rawVideoNote = body.videoNote;
        if (typeof rawVideoNote === 'string') {
          try { rawVideoNote = JSON.parse(rawVideoNote); } catch { rawVideoNote = null; }
        }
        videoNote = chatVideoNoteMeta(rawVideoNote, { type: req.file.mimetype });
        if (!videoNote) return res.status(400).json({ success: false, message: 'Video xabar noto‘g‘ri.' });
      }
      const ctx = await chatTarget(req, res, role, id, parent);
      if (!ctx) return;
      // Retry: xabar allaqachon bor bo'lsa upload ham, yozuv ham yo'q.
      if (clientId) {
        const existing = chatFindByClientId(
          chatMessagesOf(ctx.center), clientId, 'parent', parent.id);
        if (existing) {
          const timers = chatDisappearingMap(settingsOf(ctx.center).chat);
          return res.json({
            success: true, message: existing,
            disappearing: timers[chatConvKey('parent', parent.id, role, id)] || 0
          });
        }
      }
      const asDocument = !voice && !videoNote &&
        (body.asDocument === '1' || body.asDocument === 'true' || body.asDocument === true);
      const file = await storeChatUpload(req.file.buffer,
        req.file.originalname, req.file.mimetype, asDocument);
      if (voice) file.voice = voice;
      if (videoNote) file.videoNote = videoNote;
      const created = await createChatMessage(ctx, {
        role, id, text, file, voice, videoNote, clientId, enc,
        albumSource: {
          albumId: typeof body.albumId === 'string' ? body.albumId : null,
          albumIndex: Number(body.albumIndex),
          albumCount: Number(body.albumCount),
          asDocument
        }
      });
      return res.status(created.duplicate ? 200 : 201).json({
        success: true, message: created.message, disappearing: created.disappearing
      });
    } catch (e) {
      console.error('Chat send-file:', e.message);
      res.status(500).json({ success: false, message: 'Xabar yuborilmadi.' });
    }
  });
});

// Bo'laklab yuklash (umumiy protokol): POST /api/chat/upload-chunk
// multipart: chunk (fayl bo'lagi), uploadId, index, total, name,
// type (+ ixtiyoriy asDocument). Frontend 8 MB dan katta faylni
// 2 MB bo'laklar bilan yuboradi; hammasi kelganda yig'ilib dedup
// kalit (chat/<sha256>.<ext>) bilan R2 ga tushadi va oddiy upload
// bilan bir xil {url,name,type,size} qaytadi. Oraliq javob:
// {complete:false, received, total}. Bo'laklar xotirada turadi,
// 30 daqiqada eskirsa tozalanadi; jami 50 MB dan oshsa rad etiladi.
const CHAT_CHUNK_MAX = 8 * 1024 * 1024;
const CHAT_CHUNK_TTL_MS = 30 * 60 * 1000;
const chatChunkSessions = new Map(); // parentId:uploadId -> session
function chatChunkSweep(nowMs) {
  for (const [key, sess] of chatChunkSessions) {
    if (nowMs - sess.updatedAt > CHAT_CHUNK_TTL_MS) chatChunkSessions.delete(key);
  }
}
// Bo'lakni sessiyaga qo'shadi (sof mantiq, test qilinadi).
// Qaytaradi: {error} yoki {complete, received, total, buffer?}
const CHAT_CHUNK_MAX_SESSIONS_PER_PARENT = 3;
const CHAT_CHUNK_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
function chatChunkAdd(sessions, key, meta, index, buffer, nowMs) {
  const now = nowMs || Date.now();
  let sess = sessions.get(key);
  if (!sess) {
    if (sessions.size >= 40) return { error: 'busy' };
    // Bitta ota-ona barcha sessiyalarni egallab xotirani
    // to'ldirmasin: kalit 'parentId:uploadId' shaklida.
    const owner = String(key).split(':')[0] + ':';
    let own = 0;
    for (const k of sessions.keys()) if (String(k).startsWith(owner)) own++;
    if (own >= CHAT_CHUNK_MAX_SESSIONS_PER_PARENT) return { error: 'busy' };
    sess = {
      total: meta.total, name: meta.name, type: meta.type,
      asDocument: meta.asDocument === true,
      chunks: new Map(), bytes: 0, updatedAt: now
    };
    sessions.set(key, sess);
  }
  if (sess.total !== meta.total) return { error: 'mismatch' };
  const prev = sess.chunks.get(index);
  const nextBytes = sess.bytes - (prev ? prev.length : 0) + buffer.length;
  if (nextBytes > CHAT_MAX_FILE_SIZE) {
    sessions.delete(key);
    return { error: 'too_big' };
  }
  // Barcha sessiyalar jami xotirasi ham cheklangan (OOM himoyasi).
  let totalBytes = nextBytes;
  for (const [k, s] of sessions) if (k !== key) totalBytes += s.bytes || 0;
  if (totalBytes > CHAT_CHUNK_MAX_TOTAL_BYTES) return { error: 'busy' };
  sess.chunks.set(index, buffer);
  sess.bytes = nextBytes;
  sess.updatedAt = now;
  if (sess.chunks.size < sess.total) {
    return { complete: false, received: sess.chunks.size, total: sess.total };
  }
  const parts = [];
  for (let i = 0; i < sess.total; i++) {
    const part = sess.chunks.get(i);
    if (!part) return { complete: false, received: sess.chunks.size, total: sess.total };
    parts.push(part);
  }
  sessions.delete(key);
  return {
    complete: true, received: sess.total, total: sess.total,
    buffer: Buffer.concat(parts), name: sess.name, type: sess.type,
    asDocument: sess.asDocument
  };
}
const chatChunkLimiter = rateLimit({ windowMs: 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });
const uploadChatChunk = multer({ storage: multer.memoryStorage(), limits: { fileSize: CHAT_CHUNK_MAX } });
app.post('/api/chat/upload-chunk', requireConfig, auth, subscriptionGuard, chatChunkLimiter, requireCurrentParent, (req, res) => {
  uploadChatChunk.single('chunk')(req, res, async (err) => {
    try {
      if (err) {
        return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE'
          ? CHAT_FILE_TOO_BIG : 'Fayl yuklanmadi.' });
      }
      const parent = req.currentParent;
      if (!r2Configured()) return res.status(503).json({ success: false, message: 'R2 ulanmagan!' });
      const body = req.body || {};
      const uploadId = String(body.uploadId || '');
      const index = Number(body.index);
      const total = Number(body.total);
      const name = String(body.name || 'fayl').slice(0, 200);
      const type = String(body.type || 'application/octet-stream').slice(0, 100);
      if (!/^[A-Za-z0-9._:-]{8,80}$/.test(uploadId) ||
          !Number.isInteger(total) || total < 1 || total > 128 ||
          !Number.isInteger(index) || index < 0 || index >= total ||
          !req.file || !req.file.buffer.length) {
        return res.status(400).json({ success: false, message: 'Fayl bo‘lagi noto‘g‘ri.' });
      }
      chatChunkSweep(Date.now());
      const key = String(parent.id) + ':' + uploadId;
      const result = chatChunkAdd(chatChunkSessions, key, {
        total, name, type,
        asDocument: body.asDocument === '1' || body.asDocument === 'true'
      }, index, req.file.buffer);
      if (result.error === 'too_big') {
        return res.status(400).json({ success: false, message: CHAT_FILE_TOO_BIG });
      }
      if (result.error) {
        return res.status(400).json({ success: false, message: 'Fayl yuklanmadi. Qayta urinib ko‘ring.' });
      }
      if (!result.complete) {
        return res.json({ success: true, complete: false, received: result.received, total: result.total });
      }
      if (result.buffer.length > CHAT_MAX_FILE_SIZE) {
        return res.status(400).json({ success: false, message: CHAT_FILE_TOO_BIG });
      }
      const file = await storeChatUpload(result.buffer, result.name, result.type, result.asDocument);
      return res.json({ success: true, complete: true, ...file, file });
    } catch (e) {
      console.error('Chat upload-chunk:', e.message);
      res.status(500).json({ success: false, message: 'Fayl yuklanmadi.' });
    }
  });
});


// Belgilab o'chirish (Telegramdek): body.forBoth=true bo'lsa
// xabarlar markaz telegramsettings.chat.messages JSON dan butunlay
// olib tashlanadi (ikkala tomonda yo'qoladi); eski noyob kalitli
// fayl R2 dan ham o'chiriladi, dedup (hash) kalitli fayl esa
// hech qachon o'chirilmaydi (boshqa havolalar bo'lishi mumkin —
// dedup izohiga qarang). forBoth bo'lmasa (default) faqat
// ota-onaning o'zi uchun o'chadi: deletedFor ga 'parent:<id>'
// yoziladi, suhbatdoshda xabar ham, fayl ham qoladi.
app.post('/api/chat/messages/delete', requireConfig, auth, subscriptionGuard, chatLimiter, async (req, res) => {
  try {
    const ids = chatDeleteIds(req.body);
    if (!ids) {
      return res.status(400).json({ success: false, message: 'O‘chiriladigan xabarlar tanlanmadi (ko‘pi bilan 50 ta).' });
    }
    const parent = await currentParent(req, res);
    if (!parent) return;
    const forBoth = !!(req.body &&
      (req.body.forBoth === true || req.body.forEveryone === true));
    const centerId = String(parent._adminId || '');
    let result = { deleted: [], removed: [] };
    const saved = await saveChatMessages(centerId, (list, state) => {
      result = chatApplyDelete(list, ids, parent.id, centerId, forBoth);
      if (result.tombstones && result.tombstones.length) {
        state.deleted.push(...result.tombstones);
      }
      // Allaqachon tombstone da bo'lgan id (boshqa panel o'chirgan /
      // takror so'rov) ham o'chirilgan hisoblanadi — frontend count
      // tekshiruvi yolg'on xato bermasin (CRM bilan bir xil).
      if (forBoth) {
        const already = ids.filter(id =>
          state.tombstonedIds.includes(String(id)) &&
          !result.deleted.includes(String(id)));
        result = { ...result, deleted: [...result.deleted, ...already] };
      }
      if (!result.deleted.length) return false; // o'zgarish yo'q — yozmaymiz
      return true;
    });
    // R2 fayli faqat ikkala tomon uchun o'chirilganda ketadi va
    // faqat eski noyob kalit bo'lsa; qolgan xabarlarda havola
    // bo'lsa (albom egizagi) fayl saqlanadi.
    await deleteChatFilesFromR2(result.removed, saved.messages, centerId);
    return res.json({ success: true, deleted: result.deleted, count: result.deleted.length, forBoth, forEveryone: forBoth });
  } catch (e) {
    console.error('Chat delete:', e.message);
    res.status(500).json({ success: false, message: 'Xabarlar o‘chirilmadi.' });
  }
});

// ---- Bildirishnomalar paneli ----
// Hodisalar (davomat/to'lov/imtihon/uy vazifasi/jurnal bahosi)
// notifications jadvalida ota-ona nomiga turadi
// (recipientrole='parent', deterministik id — utils/
// parentNotifications). Yangi hodisani odatda CRM backend FCM
// kuzatuvchisi yozadi va push yuboradi; bu endpoint yetishmaganini
// biriktirilgan farzandlar ma'lumotidan to'ldiradi (eski tarix
// o'qilgan bo'lib yoziladi — push yog'maydi), o'qilgan holati
// shu qatorda saqlanadi. Chat o'qilmaganlari jonli chiqadi
// (o'qish holati chatning o'zida), qarz/keyingi to'lov
// eslatmalari ham jonli — ular unread hisobiga kirmaydi.
const NOTIF_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
async function deriveParentEvents(parent, linked, center) {
  const adminId = String(parent._adminId || '');
  const since = Date.now() - NOTIF_WINDOW_MS;
  const events = [];
  const students = linked.students || [];
  // Biriktirilgan o'qituvchi/xodim: davomat + maosh ham
  // bildirishnoma bo'ladi (jadval o'zgarishini CRM kuzatuvchisi
  // yozadi — tarix yo'q, bu yerda chiqarib bo'lmaydi).
  for (const [people, role] of [[linked.teachers || [], 'teacher'], [linked.staff || [], 'staff']]) {
    for (const person of people) {
      const pid = idOf(person);
      const name = pick(person, 'fullname', 'fullName') || '';
      const [attendances, salaryRows] = await Promise.all([
        rows('attendances', q => q.eq(role === 'teacher' ? 'teacherid' : 'staffid', pid)).catch(() => []),
        role === 'teacher'
          ? rows('payments', q => q.eq('teacherid', pid)).catch(() => [])
          : rows('staffpayments', q => q.eq('staffid', pid)).catch(() => [])
      ]);
      for (const a of attendances) {
        if (String(adminOf(a) || adminId) !== adminId) continue;
        const ev = parentNotif.personAttendanceEvent(a, name, role);
        if (ev) events.push(ev);
      }
      for (const r of salaryRows) {
        if (String(adminOf(r) || adminId) !== adminId) continue;
        const ev = parentNotif.salaryEvent(r, name, role);
        if (ev) events.push(ev);
      }
    }
  }
  for (const student of students) {
    const sid = idOf(student);
    const name = pick(student, 'fullname', 'fullName') || '';
    const [attendances, payments] = await Promise.all([
      rows('attendances', q => q.eq('studentid', sid)).catch(() => []),
      rows('payments', q => q.eq('studentid', sid)).catch(() => [])
    ]);
    for (const a of attendances) {
      if (String(adminOf(a) || adminId) !== adminId) continue;
      const ev = parentNotif.attendanceEvent(a, name);
      if (ev) events.push(ev);
    }
    for (const p of payments) {
      if (String(adminOf(p) || adminId) !== adminId) continue;
      const ev = parentNotif.paymentEvent(p, name);
      if (ev) events.push(ev);
    }
    events.push(...parentNotif.settingsEvents(center, sid, name));
  }
  return events.filter(ev => {
    const t = Date.parse(ev.eventAt || '');
    return !Number.isFinite(t) || t >= since;
  });
}
// Qarz va yaqin to'lov eslatmasi (dashboard kartasidagi kabi,
// lekin ro'yxatda ham ko'rinadi). Saqlanmaydi, unread emas.
async function parentReminders(parent, students) {
  const adminId = String(parent._adminId || '');
  const fmtMoney = n => Number(n || 0).toLocaleString('uz-UZ') + " so'm";
  const out = [];
  for (const student of students) {
    const sid = idOf(student);
    const name = pick(student, 'fullname', 'fullName') || '';
    const debts = await rows('debts', q => q.eq('entityid', sid)).catch(() => []);
    const debtAmount = debts
      .filter(d => ['unpaid', 'partial'].includes(String(d.status || '').toLowerCase()) &&
        String(adminOf(d) || adminId) === adminId)
      .reduce((s, d) => s + Math.max(0, money(d.amount) - money(pick(d, 'paidamount', 'paidAmount'))), 0);
    if (debtAmount > 0) out.push({
      id: 'reminder-debt-' + sid, kind: 'debt', severity: 'bad',
      title: 'Qarz', message: `${name}: ${fmtMoney(debtAmount)} qarz bor.`,
      studentId: sid, studentName: name, eventAt: null,
      isRead: true, reminder: true
    });
    const nextPay = pick(student, 'nextpaymentdate', 'nextPaymentDate');
    const days = nextPay ? daysUntil(nextPay) : null;
    if (days !== null && days <= 7) {
      const monthly = money(pick(student, 'paymentamount', 'paymentAmount', 'monthlypayment', 'monthlyPayment'));
      out.push({
        id: 'reminder-nextpay-' + sid, kind: 'payment', severity: days < 0 ? 'bad' : 'warn',
        title: "Keyingi to'lov eslatmasi",
        message: `${name}: ` + (days < 0
          ? `to'lov sanasi ${Math.abs(days)} kun oldin o'tib ketgan.`
          : days === 0 ? "to'lov bugun." : `${days} kundan keyin to'lov.`) +
          (monthly ? ` Summa: ${fmtMoney(monthly)}.` : ''),
        studentId: sid, studentName: name, eventAt: null,
        isRead: true, reminder: true
      });
    }
  }
  return out;
}
// O'qilmagan chat: yuboruvchi bo'yicha guruhlanadi (albom bitta
// hisoblanadi). Enc xabarda matn chiqmaydi — "Yangi xabar".
function parentChatNotifications(center, parent) {
  const me = chatMe(parent);
  const myKey = chatKey(me.role, me.id);
  const bySender = new Map();
  for (const m of chatMessagesOf(center)) {
    if (chatIsSystem(m) || chatDeletedFor(m, me.role, me.id)) continue;
    if (chatKey(m.to.role, m.to.id) !== myKey) continue;
    if (chatIsReadBy(m, me.role, me.id)) continue;
    const meta = chatAlbumMeta(m);
    if (meta.albumId && meta.albumIndex > 0) continue;
    const fromKey = chatKey(m.from.role, m.from.id);
    const prev = bySender.get(fromKey);
    const body = chatNotifyBody(m) || chatVideoNotePreview(m) || chatVoicePreview(m) ||
      String(m.text || '').trim() || chatLocationPreview(m) ||
      (m.file ? 'Fayl yubordi' : 'Yangi xabar');
    if (!prev) {
      bySender.set(fromKey, {
        id: 'chat-' + fromKey, kind: 'chat', severity: 'ok',
        title: String(m.from.name || 'Chat'),
        message: body.slice(0, 200),
        studentId: '', studentName: '',
        chatRole: m.from.role, chatId: String(m.from.id),
        count: 1, eventAt: m.createdAt || null, isRead: false
      });
    } else {
      prev.count += 1;
      if (String(m.createdAt || '') >= String(prev.eventAt || '')) {
        prev.eventAt = m.createdAt || prev.eventAt;
        prev.message = body.slice(0, 200);
        prev.title = String(m.from.name || prev.title);
      }
    }
  }
  return [...bySender.values()];
}
const notifLimiter = rateLimit({ windowMs: 60 * 1000, max: 240, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Juda tez yuboryapsiz. Biroz kuting.' } });
app.get('/api/parent/notifications', requireConfig, auth, subscriptionGuard, notifLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const linked = await linkedPeople(parent);
    const center = await one('admincustomers', parent._adminId);
    if (!center) return res.status(404).json({ success: false, message: 'Markaz topilmadi.' });
    const linkedKeys = new Set([
      ...linked.students.map(x => 'student|' + idOf(x)),
      ...linked.teachers.map(x => 'teacher|' + idOf(x)),
      ...linked.staff.map(x => 'staff|' + idOf(x))
    ]);
    const [events, reminders, stored] = await Promise.all([
      deriveParentEvents(parent, linked, center),
      parentReminders(parent, linked.students),
      rows('notifications', q => q.eq('recipientid', String(parent.id))
        .eq('recipientrole', 'parent')).catch(() => [])
    ]);
    const now = Date.now();
    const byId = new Map();
    for (const r of stored) {
      if (r.isactive === false || r.type === 'chat_message' || r.type === 'presence') continue;
      // Biriktirish olib tashlangan odam yozuvi chiqmaydi.
      const sentRole = ['teacher', 'staff'].includes(r.sentbyrole) ? r.sentbyrole : 'student';
      if (!linkedKeys.has(sentRole + '|' + String(r.sentby || ''))) continue;
      byId.set(String(r.id), r);
    }
    const hasBaseline = byId.size > 0;
    const derivedById = new Map();
    const toInsert = [];
    for (const ev of events) {
      const id = parentNotif.parentNotifId(parent.id, ev.key);
      derivedById.set(id, ev);
      if (!byId.has(id)) {
        const row = parentNotif.notificationRow(parent.id, ev, {
          isRead: parentNotif.backlogIsRead(ev.eventAt, hasBaseline, now),
          now
        });
        byId.set(id, row);
        toInsert.push(row);
      }
    }
    if (toInsert.length) {
      // Deterministik id: parallel yozuvda dublikat xatosi
      // e'tiborsiz — qator baribir bitta bo'ladi.
      const { error } = await supabase.from('notifications').insert(toInsert);
      if (error) {
        for (const row of toInsert) {
          await supabase.from('notifications').insert(row).then(
            () => {}, () => {});
        }
      }
    }
    const list = [...byId.values()].map(r => {
      const ev = derivedById.get(String(r.id));
      const kind = String(r.type || '').replace(/^parent_/, '') || 'info';
      return {
        id: String(r.id), kind,
        severity: (ev && ev.severity) || parentNotif.severityFromText(kind, r.message),
        title: r.title || 'Bildirishnoma', message: r.message || '',
        studentId: String(r.sentby || ''), studentName: r.sentbyname || '',
        personId: String(r.sentby || ''), personName: r.sentbyname || '',
        personRole: ['teacher', 'staff'].includes(r.sentbyrole) ? r.sentbyrole : 'student',
        eventAt: (ev && ev.eventAt) || r.createdat || null,
        isRead: r.isread === true
      };
    });
    // Chat xabarlari Bildirishnomalar ro'yxatiga kirmaydi —
    // ular Chat panelida; bu yerda faqat chat badge soni qoladi.
    const chat = parentChatNotifications(center, parent);
    const all = [...reminders, ...list]
      .sort((a, b) => {
        if (!!a.reminder !== !!b.reminder) return a.reminder ? -1 : 1;
        return String(b.eventAt || '').localeCompare(String(a.eventAt || ''));
      })
      .slice(0, 120);
    return res.json({
      success: true,
      notifications: all,
      unreadCount: list.filter(n => !n.isRead).length,
      chatUnread: chat.reduce((s, n) => s + (n.count || 1), 0)
    });
  } catch (e) {
    console.error('Parent notifications:', e.message);
    res.status(500).json({ success: false, message: "Ma'lumot yuklanmadi." });
  }
});
async function parentUnreadCount(parentId) {
  const stored = await rows('notifications', q => q
    .eq('recipientid', String(parentId)).eq('recipientrole', 'parent'))
    .catch(() => []);
  return stored.filter(r => r.isactive !== false && r.isread !== true).length;
}
app.post('/api/parent/notifications/read', requireConfig, auth, subscriptionGuard, notifLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const id = String((req.body && req.body.id) || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ success: false, message: 'Bildirishnoma topilmadi.' });
    }
    // Faqat o'z qatori o'qilgan bo'ladi.
    const { error } = await supabase.from('notifications')
      .update({ isread: true, updatedat: new Date().toISOString() })
      .eq('id', id).eq('recipientid', String(parent.id))
      .eq('recipientrole', 'parent');
    if (error) throw new Error(error.message);
    return res.json({ success: true, unreadCount: await parentUnreadCount(parent.id) });
  } catch (e) {
    console.error('Parent notification read:', e.message);
    res.status(500).json({ success: false, message: 'Saqlanmadi.' });
  }
});
app.post('/api/parent/notifications/read-all', requireConfig, auth, subscriptionGuard, notifLimiter, async (req, res) => {
  try {
    const parent = await currentParent(req, res);
    if (!parent) return;
    const { error } = await supabase.from('notifications')
      .update({ isread: true, updatedat: new Date().toISOString() })
      .eq('recipientid', String(parent.id))
      .eq('recipientrole', 'parent').eq('isread', false);
    if (error) throw new Error(error.message);
    return res.json({ success: true, unreadCount: 0 });
  } catch (e) {
    console.error('Parent notifications read-all:', e.message);
    res.status(500).json({ success: false, message: 'Saqlanmadi.' });
  }
});

// ---- Ota-ona Android ilovasi FCM (push) ----
// Ilova Firebase sozlamasini shu yerdan oladi (maxfiy emas).
// Envlar: FCM_PROJECT_ID, FCM_SENDER_ID, FCM_API_KEY va ota-ona
// ilovasi uchun FCM_PARENTS_ANDROID_APP_ID (Firebase consolida
// uz.cludecrm.parents ro'yxatdan o'tgach beriladi; bo'lmasa
// FCM_ANDROID_APP_ID ishlatiladi). Env bo'lmasa ilova CRM
// backendning fcm-config iga qaytadi.
function parentsFcmConfig() {
  const projectId = process.env.FCM_PROJECT_ID || '';
  const senderId = process.env.FCM_SENDER_ID || '';
  const appId = process.env.FCM_PARENTS_ANDROID_APP_ID || process.env.FCM_ANDROID_APP_ID || '';
  const apiKey = process.env.FCM_API_KEY || '';
  if (!projectId || !senderId || !appId || !apiKey) return null;
  return { projectId, senderId, appId, apiKey };
}
app.get('/api/parent/fcm-config', (req, res) => {
  const cfg = parentsFcmConfig();
  res.json({ success: true, configured: !!cfg, config: cfg });
});

// Token markaz sozlamasida saqlanadi:
// telegramsettings.parentFcmTokens = { [parentId]: [{token, updatedAt}] }
// Pushni CRM backend kuzatuvchisi yuboradi (chat xabari ota-onaga
// kelganda), shuning uchun bu yerda service account kerak emas.
function mergeParentFcmToken(settings, parentId, token, nowIso) {
  const st = (settings && typeof settings === 'object' && !Array.isArray(settings)) ? settings : {};
  const all = (st.parentFcmTokens && typeof st.parentFcmTokens === 'object' && !Array.isArray(st.parentFcmTokens))
    ? { ...st.parentFcmTokens } : {};
  const prev = Array.isArray(all[String(parentId)]) ? all[String(parentId)] : [];
  all[String(parentId)] = prev
    .filter(t => (typeof t === 'string' ? t : t && t.token) !== token)
    .concat([{ token, updatedAt: nowIso || new Date().toISOString() }])
    .slice(-10); // eng ko'pi 10 qurilma
  return { ...st, parentFcmTokens: all };
}
app.post('/api/parent/fcm-token', requireConfig, auth, subscriptionGuard, async (req, res) => {
  try {
    const token = String((req.body && req.body.token) || '').trim();
    if (token.length < 20 || token.length > 500) {
      return res.status(400).json({ success: false, message: 'Token xato.' });
    }
    const parent = await currentParent(req, res);
    if (!parent) return;
    const centerId = String(parent._adminId || req.parent.parentAdminId || '');
    // Chat yozuvi bilan bir vaqtda tushib qolmasligi uchun navbatda.
    await chatWrite(centerId, () => updateCenterSettings(centerId, (fresh) => {
      const next = mergeParentFcmToken(settingsOf(fresh), parent.id, token);
      const chat = (next.chat && typeof next.chat === 'object' &&
        !Array.isArray(next.chat)) ? next.chat : null;
      if (chat) {
        const deleted = chatDeletedMapOf(chat, Date.now());
        next.chat = { ...chat, deleted, messages: chatFilterTombstoned(
          Array.isArray(chat.messages) ? chat.messages : [], deleted) };
      }
      return { settings: next };
    }));
    return res.json({ success: true });
  } catch (e) {
    console.error('Parent FCM token:', e.message);
    return res.status(500).json({ success: false, message: 'Token saqlanmadi.' });
  }
});

app.use((req, res) => res.status(404).json({ success: false, message: 'Topilmadi.' }));
// Buzilgan JSON ham HTML emas, JSON xato qaytarsin.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err && err.type === 'entity.parse.failed' ? 400 : (err && err.status) || 500;
  const message = status === 413 ? CHAT_TOO_LONG
    : status === 400 ? 'So‘rov noto‘g‘ri.' : 'Server xatosi. Keyinroq qayta urining.';
  res.status(status).json({ success: false, message });
});
if (require.main === module) app.listen(PORT, () => console.log(`CludeParentsBackend ${PORT} portda`));
module.exports = app;
module.exports.normalizePhone = normalizePhone;
module.exports.daysUntil = daysUntil;
module.exports.normalizeDay = normalizeDay;
module.exports.normSchedule = normSchedule;
module.exports.parentsOfCenter = parentsOfCenter;
module.exports.subscriptionBlock = subscriptionBlock;
module.exports.studentExams = studentExams;
module.exports.studentMarketPurchases = studentMarketPurchases;
module.exports.studentCoinHistory = studentCoinHistory;
module.exports.dedupeLessons = dedupeLessons;
module.exports.chatMessagesOf = chatMessagesOf;
module.exports.chatContactStats = chatContactStats;
module.exports.chatUnreadCount = chatUnreadCount;
module.exports.chatValidateFile = chatValidateFile;
module.exports.CHAT_MAX_FILE_SIZE = CHAT_MAX_FILE_SIZE;
module.exports.chatFileDisposition = chatFileDisposition;
module.exports.chatIsReadBy = chatIsReadBy;
module.exports.chatMarkRead = chatMarkRead;
module.exports.chatNormalizeReadAt = chatNormalizeReadAt;
module.exports.chatDeletedMap = chatDeletedMap;
module.exports.chatDeletedMapOf = chatDeletedMapOf;
module.exports.chatMergeDeleted = chatMergeDeleted;
module.exports.chatThreadNeedsReadMark = chatThreadNeedsReadMark;
module.exports.mergeParentFcmToken = mergeParentFcmToken;
module.exports.parentNotif = parentNotif;
module.exports.parentChatNotifications = parentChatNotifications;
module.exports.parentsFcmConfig = parentsFcmConfig;
module.exports.chatDeleteIds = chatDeleteIds;
module.exports.chatMessageDeletable = chatMessageDeletable;
module.exports.chatDeletedFor = chatDeletedFor;
module.exports.chatApplyDelete = chatApplyDelete;
module.exports.chatDeletedIdsOf = chatDeletedIdsOf;
module.exports.chatMergeDeletedIds = chatMergeDeletedIds;
module.exports.chatFilterTombstoned = chatFilterTombstoned;
module.exports.chatHasTombstoned = chatHasTombstoned;
module.exports.CHAT_DELETED_CAP = CHAT_DELETED_CAP;
module.exports.CHAT_SAVE_MAX_ATTEMPTS = CHAT_SAVE_MAX_ATTEMPTS;
module.exports.chatNextUpdatedAt = chatNextUpdatedAt;
module.exports.r2ChatKeyFromUrl = r2ChatKeyFromUrl;
module.exports.chatFileSha256 = chatFileSha256;
module.exports.chatDedupKey = chatDedupKey;
module.exports.isChatDedupKey = isChatDedupKey;
module.exports.uploadChatFileDedup = uploadChatFileDedup;
module.exports.chatDeletableR2Keys = chatDeletableR2Keys;
module.exports.deleteChatFilesFromR2 = deleteChatFilesFromR2;
module.exports.CHAT_DELETE_MAX = CHAT_DELETE_MAX;
module.exports.chatAlbumMeta = chatAlbumMeta;
module.exports.chatAlbumPreview = chatAlbumPreview;
module.exports.chatVoiceMeta = chatVoiceMeta;
module.exports.chatVoicePreview = chatVoicePreview;
module.exports.chatVoiceDurationLabel = chatVoiceDurationLabel;
module.exports.chatVoiceOf = chatVoiceOf;
module.exports.chatNormalizeVoice = chatNormalizeVoice;
module.exports.chatVideoNoteMeta = chatVideoNoteMeta;
module.exports.chatVideoNotePreview = chatVideoNotePreview;
module.exports.chatVideoNoteOf = chatVideoNoteOf;
module.exports.chatNormalizeVideoNote = chatNormalizeVideoNote;
module.exports.CHAT_VIDEO_NOTE_SHAPES = CHAT_VIDEO_NOTE_SHAPES;
module.exports.CHAT_VIDEO_NOTE_MAX_DURATION = CHAT_VIDEO_NOTE_MAX_DURATION;
module.exports.chatConvKey = chatConvKey;
module.exports.CHAT_ROLES = CHAT_ROLES;
module.exports.chatDisappearingSeconds = chatDisappearingSeconds;
module.exports.chatDisappearingMap = chatDisappearingMap;
module.exports.CHAT_DISAPPEARING_VALUES = CHAT_DISAPPEARING_VALUES;
module.exports.chatIsSystem = chatIsSystem;
module.exports.chatSystemText = chatSystemText;
module.exports.chatIsExpired = chatIsExpired;
module.exports.chatPurgeExpired = chatPurgeExpired;
module.exports.chatApplyEdit = chatApplyEdit;
module.exports.chatChunkAdd = chatChunkAdd;
module.exports.CHAT_FILE_TOO_BIG = CHAT_FILE_TOO_BIG;
module.exports.presenceId = presenceId;
module.exports.presenceRow = presenceRow;
module.exports.presenceMapFromRows = presenceMapFromRows;
module.exports.applyPresenceToContacts = applyPresenceToContacts;
module.exports.PRESENCE_ONLINE_MS = PRESENCE_ONLINE_MS;
module.exports.presenceOfflineAt = presenceOfflineAt;
module.exports.chatClientId = chatClientId;
module.exports.chatFindByClientId = chatFindByClientId;
module.exports.CHAT_DEDUP_HEAD_MIN = CHAT_DEDUP_HEAD_MIN;
module.exports.chatLocationMeta = chatLocationMeta;
module.exports.chatNewLocationRejected = chatNewLocationRejected;
module.exports.chatLocationOf = chatLocationOf;
module.exports.chatLocationPreview = chatLocationPreview;
module.exports.chatForwardedFromMeta = chatForwardedFromMeta;
module.exports.chatForwardIds = chatForwardIds;
module.exports.chatMessageForwardable = chatMessageForwardable;
module.exports.chatBuildForward = chatBuildForward;
module.exports.CHAT_FORWARD_MAX = CHAT_FORWARD_MAX;
module.exports.chatSanitizeEnc = chatSanitizeEnc;
module.exports.chatSanitizeWrap = chatSanitizeWrap;
module.exports.chatSanitizePendingFor = chatSanitizePendingFor;
module.exports.chatPendingForSender = chatPendingForSender;
module.exports.chatPendingJobs = chatPendingJobs;
module.exports.chatMissingWrapDevices = chatMissingWrapDevices;
module.exports.CHAT_PENDING_MAX = CHAT_PENDING_MAX;
module.exports.chatApplyRewrap = chatApplyRewrap;
module.exports.chatIsEnc = chatIsEnc;
module.exports.chatNormalizeEnc = chatNormalizeEnc;
module.exports.chatDeviceIdMeta = chatDeviceIdMeta;
module.exports.chatPublicKeyMeta = chatPublicKeyMeta;
module.exports.chatKeysMap = chatKeysMap;
module.exports.chatRegisterKey = chatRegisterKey;
module.exports.chatKeysForTargets = chatKeysForTargets;
module.exports.chatNotifyBody = chatNotifyBody;
module.exports.CHAT_E2EE_PREVIEW = CHAT_E2EE_PREVIEW;
module.exports.CHAT_E2EE_MAX_DEVICES = CHAT_E2EE_MAX_DEVICES;
module.exports.CHAT_ENC_CT_MAX = CHAT_ENC_CT_MAX;
module.exports.CHAT_TEXT_MAX = CHAT_TEXT_MAX;
module.exports.CHAT_TOO_LONG = CHAT_TOO_LONG;
module.exports.chatEncTooLong = chatEncTooLong;

module.exports.studentJournal = studentJournal;
module.exports.journalSvc = journalSvc;
module.exports.childHomework = childHomework;
module.exports.homeworkSvc = homeworkSvc;
module.exports.rankingSvc = rankingSvc;
