process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'test-secret';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt';
const test = require('node:test');
const assert = require('node:assert');
const m = require('../utils/parentNotifications');

const settings = {
  exams: [{ id: 'e1', name: 'CEFR test', date: '2026-12-30', maxScore: 50, scores: { s1: 42, s2: 10 } }],
  homework: {
    assignments: [{ id: 'h1', title: 'Matematika' }],
    submissions: [
      { id: 'sub1', assignmentId: 'h1', studentId: 's1', status: 'checked', grade: 5, totalScore: 9, maxScore: 10, percent: 90, checkedAt: '2026-12-31T06:00:00Z' },
      { id: 'sub2', assignmentId: 'h1', studentId: 's1', status: 'submitted', grade: null },
      { id: 'sub3', assignmentId: 'h1', studentId: 's2', status: 'checked', grade: 2 }
    ]
  },
  journal: [
    { id: 'j1', date: '2026-12-31', marks: { s1: { grade: 3, comment: '' }, s2: { grade: 5 } }, updatedAt: '2026-12-31T07:00:00Z' },
    { id: 'j2', date: '2026-12-31', marks: { s1: { grade: null } } }
  ],
  parents: [
    { id: 'par1', links: [{ type: 'student', id: 's1' }] },
    { id: 'par2', links: [{ type: 'teacher', id: 's1' }] },
    { id: 'par3', links: [{ type: 'student', id: 's2' }] }
  ]
};

test('attendanceEvent: holatlar, kechikish vaqti, sabab', () => {
  const late = m.attendanceEvent(
    { id: 'a1', studentid: 's1', status: 'kechikdi', date: '2026-12-31', latetime: '09:15', reason: 'tirbandlik' }, 'Ali');
  assert.equal(late.key, 'att|a1|late');
  assert.equal(late.severity, 'warn');
  assert.match(late.message, /kechikib keldi \(09:15\)/);
  const absent = m.attendanceEvent(
    { id: 'a1', studentid: 's1', status: 'kelmadi', date: '2026-12-31' }, 'Ali');
  assert.equal(absent.severity, 'bad');
  // Holat tuzatilsa kalit o'zgaradi — yangi bildirishnoma chiqadi.
  assert.notEqual(absent.key, late.key);
  const excused = m.attendanceEvent(
    { id: 'a2', studentid: 's1', status: 'sababli', date: '2026-12-31' }, 'Ali');
  assert.equal(excused.severity, 'warn');
  // O'qituvchi davomati (studentid yo'q) ota-onaga ketmaydi.
  assert.equal(m.attendanceEvent({ id: 'a3', teacherid: 't1', status: 'keldi' }, ''), null);
  assert.equal(m.attendanceEvent({ id: 'a4', studentid: 's1', status: 'nomaʼlum' }, 'Ali'), null);
});

test('paymentEvent: faqat to‘langan o‘quvchi to‘lovi', () => {
  const paid = m.paymentEvent(
    { id: 'p1', studentid: 's1', status: 'paid', amount: 250000, month: '2026-12', paidat: '2026-12-31T05:00:00Z' }, 'Ali');
  assert.equal(paid.key, 'pay|p1');
  assert.match(paid.message, /250/);
  assert.equal(m.paymentEvent({ id: 'p2', studentid: 's1', status: 'unpaid', amount: 5 }, 'Ali'), null);
  assert.equal(m.paymentEvent({ id: 'p3', studentid: 's1', status: 'paid', amount: 5, paymenttype: 'teacher_salary' }, 'Ali'), null);
  assert.equal(m.paymentEvent({ id: 'p4', studentid: null, status: 'paid', amount: 5 }, 'Ali'), null);
});

test('settingsEvents: faqat shu farzand imtihon/uy vazifasi/jurnali', () => {
  const events = m.settingsEvents(settings, 's1', 'Ali');
  assert.deepEqual(events.map(e => e.kind), ['exam', 'homework', 'journal']);
  assert.match(events[0].message, /42\/50 ball \(84%\)/);
  assert.match(events[1].message, /baho 5/);
  assert.equal(events[2].severity, 'warn'); // jurnal baho 3
  // Boshqa farzandniki aralashmaydi.
  const other = m.settingsEvents(settings, 's2', 'Vali');
  assert.ok(other.every(e => e.studentId === 's2'));
  assert.ok(!other.some(e => e.message.includes('Ali')));
});

test('linkedParentIds: faqat student sifatida biriktirilgan ota-ona', () => {
  assert.deepEqual(m.linkedParentIds(settings, 's1'), ['par1']);
  assert.deepEqual(m.linkedParentIds(settings, 's2'), ['par3']);
  assert.deepEqual(m.linkedParentIds(settings, 'yoq'), []);
});

test('parentNotifId deterministik, notificationRow shakli', () => {
  const ev = m.attendanceEvent(
    { id: 'a1', studentid: 's1', status: 'kelmadi', date: '2026-12-31' }, 'Ali');
  const row1 = m.notificationRow('par1', ev, { now: Date.parse('2026-12-31T10:00:00Z') });
  const row2 = m.notificationRow('par1', ev, { now: Date.parse('2027-01-01T10:00:00Z') });
  assert.equal(row1.id, row2.id); // qayta yozilsa dublikat bo'lmaydi
  assert.match(row1.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(row1.recipientid, 'par1');
  assert.equal(row1.recipientrole, 'parent');
  assert.equal(row1.type, 'parent_attendance');
  assert.equal(row1.sentby, 's1');
  assert.equal(row1.isread, false);
  assert.notEqual(m.parentNotifId('par2', ev.key), row1.id);
});

test('backlogIsRead: birinchi ochilishda tarix o‘qilgan, eski hodisa push bo‘lmaydi', () => {
  const now = Date.parse('2026-12-31T10:00:00Z');
  assert.equal(m.backlogIsRead('2026-12-31T09:00:00Z', false, now), true);
  assert.equal(m.backlogIsRead('2026-12-31T09:00:00Z', true, now), false);
  assert.equal(m.backlogIsRead('2026-12-20T09:00:00Z', true, now), true);
});

test('severityFromText: saqlangan qatordan rang', () => {
  assert.equal(m.severityFromText('attendance', 'Ali darsga kelmadi.'), 'bad');
  assert.equal(m.severityFromText('attendance', 'Ali sababli kelmadi.'), 'warn');
  assert.equal(m.severityFromText('attendance', 'Ali darsga keldi.'), 'ok');
  assert.equal(m.severityFromText('journal', 'Ali baho oldi: 2.'), 'bad');
  assert.equal(m.severityFromText('exam', 'Ali: 10/50 ball (20%).'), 'warn');
});

test('parentChatNotifications: o‘qilmagan guruhlanadi, enc matn chiqmaydi', () => {
  const { parentChatNotifications } = require('../server');
  const center = {
    id: 'c1',
    telegramsettings: {
      chat: {
        messages: [
          { id: 'm1', from: { role: 'teacher', id: 't1', name: 'Ustoz' }, to: { role: 'parent', id: 'par1' }, text: 'Salom', createdAt: '2026-12-31T08:00:00Z', readBy: [] },
          { id: 'm2', from: { role: 'teacher', id: 't1', name: 'Ustoz' }, to: { role: 'parent', id: 'par1' }, text: '', enc: { v: 1 }, createdAt: '2026-12-31T09:00:00Z', readBy: [] },
          { id: 'm3', from: { role: 'admin', id: 'c1', name: 'Admin' }, to: { role: 'parent', id: 'par1' }, text: 'O‘qilgan', createdAt: '2026-12-31T07:00:00Z', readBy: ['parent:par1'] },
          { id: 'm4', from: { role: 'admin', id: 'c1', name: 'Admin' }, to: { role: 'parent', id: 'boshqa' }, text: 'Begona', createdAt: '2026-12-31T07:00:00Z', readBy: [] }
        ]
      }
    }
  };
  const list = parentChatNotifications(center, { id: 'par1', fullName: 'Ona' });
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'chat');
  assert.equal(list[0].count, 2);
  assert.equal(list[0].message, 'Yangi xabar'); // enc plaintext yo'q
  assert.equal(list[0].chatRole, 'teacher');
});

test('notifications endpointlari tokensiz 401', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    for (const [method, path] of [
      ['GET', '/api/parent/notifications'],
      ['POST', '/api/parent/notifications/read'],
      ['POST', '/api/parent/notifications/read-all']
    ]) {
      const r = await fetch(base + path, { method });
      assert.equal(r.status, 401, path);
    }
  } finally { srv.close(); }
});
