const test = require('node:test');
const assert = require('node:assert');
test('server loads without env and reports unconfigured', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/health`);
    const j = await r.json();
    assert.equal(j.success, true);
  } finally { srv.close(); }
});
test('phone normalization matches +998 / 998 / bare formats', () => {
  const { normalizePhone } = require('../server');
  assert.equal(normalizePhone('+998 90 123 45 67'), '901234567');
  assert.equal(normalizePhone('998901234567'), '901234567');
  assert.equal(normalizePhone('90 123-45-67'), '901234567');
});
test('daysUntil counts by Tashkent date, not server UTC date', () => {
  const { daysUntil } = require('../server');
  // 2026-12-19T20:30Z = Toshkentda 2026-12-20 01:30
  const now = new Date('2026-12-19T20:30:00Z');
  assert.equal(daysUntil('2026-12-20', now), 0);
  assert.equal(daysUntil('2026-12-19', now), -1);
  assert.equal(daysUntil('2026-12-27', now), 7);
  // Timestamp ham Toshkent kuniga o'tkaziladi
  assert.equal(daysUntil('2026-12-19T20:30:00Z', now), 0);
});
test('daysUntil returns null for invalid dates (no NaN/null banner)', () => {
  const { daysUntil } = require('../server');
  assert.equal(daysUntil('garbage'), null);
  assert.equal(daysUntil('2026-02-30'), null);
  assert.equal(daysUntil(''), null);
  assert.equal(daysUntil(null), null);
});
test('normalizeDay maps uz/en/ru/abbr day names', () => {
  const { normalizeDay } = require('../server');
  assert.equal(normalizeDay('Dushanba'), 'Dushanba');
  assert.equal(normalizeDay('monday'), 'Dushanba');
  assert.equal(normalizeDay('SHAN'), 'Shanba');
  assert.equal(normalizeDay('Shanba kuni'), 'Shanba');
  assert.equal(normalizeDay('Воскресенье'), 'Yakshanba');
  assert.equal(normalizeDay(5), 'Juma');
});
test('normSchedule maps staff workdays (day/startTime/endTime)', () => {
  const { normSchedule } = require('../server');
  const out = normSchedule([{ day: 'monday', startTime: '09:00', endTime: '18:00', subject: 'Administrator' }]);
  assert.deepEqual(out, [{ day: 'Dushanba', startTime: '09:00', endTime: '18:00', subject: 'Administrator', group: '', room: '' }]);
});

test('obuna tugagan markaz ota-onani kiritmaydi, faol obuna o‘tadi', () => {
  const { subscriptionBlock } = require('../server');
  const now = new Date('2026-12-23T12:00:00Z');
  assert.equal(subscriptionBlock({ role: 'admin_customer', subscription: { type: 'monthly', status: 'active', endDate: '2027-01-22T00:00:00Z' } }, now), null);
  const expired = subscriptionBlock({ role: 'admin_customer', subscription: { type: 'monthly', status: 'inactive', endDate: '2026-12-01T00:00:00Z' } }, now);
  assert.equal(expired.code, 'subscription_expired');
  assert.match(expired.message, /o'chmagan/);
  assert.equal(subscriptionBlock({ role: 'admin_customer', subscription: { type: 'none' } }, now).code, 'no_subscription');
  assert.equal(subscriptionBlock(null, now).code, 'account_deleted');
});

test('studentExams faqat shu o‘quvchi bahosini beradi', () => {
  const { studentExams } = require('../server');
  const center = { telegramsettings: { exams: [
    { id: 'e1', name: 'Oraliq', date: '2026-12-20', deadline: '2026-12-20T18:00:00+05:00', groupId: 'g1', maxScore: 100, scores: { s1: 85, s2: 40 } },
    { id: 'e2', name: 'Yakuniy', date: '2026-12-22', groupId: 'g1', maxScore: 50, scores: { s2: 50 } },
    { id: 'e3', name: 'Eski', date: '2026-11-01', groupId: 'g9', maxScore: 10, scores: { s1: 7 } }
  ] } };
  const out = studentExams(center, 's1', [{ id: 'g1', name: 'CEFR gr', subject: 'Ingliz tili' }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 'e1');
  assert.equal(out[0].score, 85);
  assert.equal(out[0].percent, 85);
  assert.equal(out[0].groupName, 'CEFR gr');
  assert.equal(out[0].deadline, '2026-12-20T13:00:00.000Z');
  assert.equal(out[1].deadline, null);
  assert.equal(JSON.stringify(out).includes('40'), false);
  assert.deepEqual(studentExams(null, 's1', []), []);
  assert.deepEqual(studentExams({ telegramsettings: 'buzilgan' }, 's1', []), []);
});

test('dedupeLessons bir darsni ikki marta chiqarmaydi', () => {
  const { dedupeLessons } = require('../server');
  const out = dedupeLessons([
    { day: 'Dushanba', startTime: '09:00', endTime: '10:00', group: 'A' },
    { day: 'Dushanba', startTime: '09:00', endTime: '10:00', group: 'A' },
    { day: 'Dushanba', startTime: '11:00', endTime: '12:00', group: 'A' }
  ]);
  assert.equal(out.length, 2);
});
test('begona Origin 500 bermaydi, buzilgan JSON JSON xato qaytaradi', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    // /health ataylab ochiq (Admin Main diagnostikasi, maxfiy narsa yo'q):
    // versiya va ishga tushish vaqti chiqadi, boshqa domendan ham o'qiladi
    const r1 = await fetch(base + '/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('access-control-allow-origin'), '*');
    const h = await r1.json();
    assert.equal(h.status, 'ok');
    assert.ok(typeof h.version === 'string' && h.version.startsWith('v-'));
    assert.ok(typeof h.startedAt === 'string' && h.startedAt.length > 0);
    // API esa begona Origin ga yopiq qoladi
    const r3 = await fetch(base + '/api/parent/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
    assert.notEqual(r3.status, 200); // test muhitida sozlanmagan: 403 yoki 503
    assert.equal(r3.headers.get('access-control-allow-origin'), null);
    const r2 = await fetch(base + '/api/parent/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{buzilgan' });
    assert.equal(r2.status, 400);
    assert.equal((await r2.json()).success, false);
  } finally { srv.close(); }
});

test('chat: kontakt statistikasi, unread va oxirgi xabar (parent roli)', () => {
  const { chatContactStats, chatMessagesOf, chatValidateFile, chatIsReadBy } = require('../server');
  const center = { telegramsettings: { chat: { messages: [
    { id: 'm1', from: { role: 'admin', id: 'c1', name: 'Admin' }, to: { role: 'parent', id: 'p1', name: 'Ona' }, text: 'Salom', file: null, createdAt: '2026-12-28T10:00:00Z', readBy: ['admin:c1', 'c1'] },
    { id: 'm2', from: { role: 'parent', id: 'p1', name: 'Ona' }, to: { role: 'teacher', id: 't1', name: 'Ustoz' }, text: 'Rahmat', file: null, createdAt: '2026-12-28T11:00:00Z', readBy: ['parent:p1', 'p1'] },
    { id: 'm3', from: { role: 'parent', id: 'p2', name: 'Ota' }, to: { role: 'parent', id: 'p1', name: 'Ona' }, text: '', file: { url: 'https://x/y.pdf', name: 'y.pdf', type: 'application/pdf', size: 10 }, createdAt: '2026-12-28T12:00:00Z', readBy: ['p1'] },
    { id: 'buzilgan' }
  ] } } };
  const messages = chatMessagesOf(center);
  assert.equal(messages.length, 3);
  const contacts = [
    { role: 'admin', id: 'c1', name: 'Admin', avatar: null },
    { role: 'teacher', id: 't1', name: 'Ustoz', avatar: null },
    { role: 'parent', id: 'p2', name: 'Ota', avatar: null }
  ];
  const out = chatContactStats(contacts, messages, { role: 'parent', id: 'p1' });
  // Eng yangi suhbat birinchi: p2 (fayl), keyin teacher, keyin admin
  assert.deepEqual(out.map(c => c.role + ':' + c.id), ['parent:p2', 'teacher:t1', 'admin:c1']);
  assert.equal(out[0].unread, 0); // readBy da oddiy id ham o'qilgan hisoblanadi
  assert.equal(out[0].lastText, 'y.pdf');
  assert.equal(out[2].unread, 1);
  assert.equal(chatIsReadBy(messages[0], 'parent', 'p1'), false);
  assert.equal(chatValidateFile(null), null);
  assert.equal(chatValidateFile({ url: 'http://x/y', size: 1 }), undefined);
  assert.equal(chatValidateFile({ url: 'https://x/y', size: 51 * 1024 * 1024 }), undefined);
  assert.ok(chatValidateFile({ url: 'https://x/y', size: 50 * 1024 * 1024 }));
  assert.equal(chatValidateFile({ url: 'https://x/y.pdf', name: 'y.pdf', type: 'application/pdf', size: 10 }).name, 'y.pdf');
});

test('parent FCM token merge: dedupe va boshqa kalitlar saqlanadi', () => {
  const { mergeParentFcmToken } = require('../server');
  let next = mergeParentFcmToken({ chat: { messages: [] } }, 'p1', 'token-aaaaaaaaaaaaaaaaaaaa');
  assert.equal(next.parentFcmTokens.p1.length, 1);
  assert.deepEqual(next.chat, { messages: [] });
  next = mergeParentFcmToken(next, 'p1', 'token-aaaaaaaaaaaaaaaaaaaa');
  assert.equal(next.parentFcmTokens.p1.length, 1);
});

test('chat o‘chirish: ids tekshiruvi (bo‘sh/50 dan ko‘p = rad, dublikat yig‘iladi)', () => {
  const { chatDeleteIds } = require('../server');
  assert.equal(chatDeleteIds(null), null);
  assert.equal(chatDeleteIds({}), null);
  assert.equal(chatDeleteIds({ ids: [] }), null);
  assert.equal(chatDeleteIds({ ids: 'm1' }), null);
  assert.equal(chatDeleteIds({ ids: Array.from({ length: 51 }, (_, i) => 'm' + i) }), null);
  assert.deepEqual(chatDeleteIds({ ids: ['m1', ' m2 ', 'm1', '', null] }), ['m1', 'm2']);
  assert.equal(chatDeleteIds({ ids: Array.from({ length: 50 }, (_, i) => 'm' + i) }).length, 50);
});

test('chat o‘chirish: faqat o‘zi qatnashgan, o‘z markazi xabari o‘chadi', () => {
  const { chatMessageDeletable } = require('../server');
  const mine = { id: 'm1', centerId: 'c1', from: { role: 'parent', id: 'p1' }, to: { role: 'admin', id: 'c1' } };
  const incoming = { id: 'm2', centerId: 'c1', from: { role: 'teacher', id: 't1' }, to: { role: 'parent', id: 'p1' } };
  const others = { id: 'm3', centerId: 'c1', from: { role: 'parent', id: 'p2' }, to: { role: 'admin', id: 'c1' } };
  const otherCenter = { id: 'm4', centerId: 'c2', from: { role: 'parent', id: 'p1' }, to: { role: 'admin', id: 'c2' } };
  assert.equal(chatMessageDeletable(mine, 'p1', 'c1'), true);
  assert.equal(chatMessageDeletable(incoming, 'p1', 'c1'), true);
  assert.equal(chatMessageDeletable(others, 'p1', 'c1'), false);
  assert.equal(chatMessageDeletable(otherCenter, 'p1', 'c1'), false);
  assert.equal(chatMessageDeletable(null, 'p1', 'c1'), false);
});

test('chat o‘chirish: R2 kaliti faqat o‘z markazi chat fayli uchun olinadi', () => {
  const { r2ChatKeyFromUrl } = require('../server');
  const pub = 'https://pub.example.r2.dev';
  assert.equal(r2ChatKeyFromUrl(pub + '/chat/c1/p1_1_ab.jpg', pub, 'c1'), 'chat/c1/p1_1_ab.jpg');
  assert.equal(r2ChatKeyFromUrl(pub + '/chat/c2/p1_1_ab.jpg', pub, 'c1'), null);
  assert.equal(r2ChatKeyFromUrl(pub + '/avatars/p1.jpg', pub, 'c1'), null);
  assert.equal(r2ChatKeyFromUrl('https://evil.example/chat/c1/x.jpg', pub, 'c1'), null);
  assert.equal(r2ChatKeyFromUrl('', pub, 'c1'), null);
});

test('chat o‘chirish route mavjud (404 emas; envsiz 503)', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/chat/messages/delete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['m1'] })
    });
    assert.notEqual(r.status, 404);
    assert.equal((await r.json()).success, false);
  } finally { srv.close(); }
});

test('chat o‘chirish: faqat o‘zi uchun — deletedFor, suhbatdoshda qoladi', () => {
  const { chatApplyDelete, chatDeletedFor, chatContactStats } = require('../server');
  const list = [
    { id: 'm1', centerId: 'c1', from: { role: 'parent', id: 'p1' }, to: { role: 'teacher', id: 't1' }, text: 'Salom', file: { url: 'https://x/a.jpg', name: 'a.jpg' }, createdAt: '2026-12-30T10:00:00Z', readBy: ['parent:p1'] },
    { id: 'm2', centerId: 'c1', from: { role: 'teacher', id: 't1' }, to: { role: 'parent', id: 'p1' }, text: 'Javob', file: null, createdAt: '2026-12-30T11:00:00Z', readBy: ['teacher:t1'] },
    { id: 'm3', centerId: 'c1', from: { role: 'parent', id: 'p2' }, to: { role: 'admin', id: 'c1' }, text: 'Begona', file: null, createdAt: '2026-12-30T12:00:00Z', readBy: [] }
  ];
  // forBoth=false: xabar ro'yxatda qoladi, fayl removed ga tushmaydi
  const r1 = chatApplyDelete(list, ['m1', 'm2', 'm3'], 'p1', 'c1', false);
  assert.deepEqual(r1.deleted, ['m1', 'm2']); // begona m3 tegilmadi
  assert.deepEqual(r1.removed, []);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0].deletedFor, ['parent:p1']);
  assert.equal(chatDeletedFor(list[0], 'parent', 'p1'), true);
  assert.equal(chatDeletedFor(list[0], 'teacher', 't1'), false); // suhbatdoshda bor
  assert.equal(chatDeletedFor(list[2], 'parent', 'p1'), false);
  // Qayta o'chirish dublikat yozmaydi
  const r2 = chatApplyDelete(list, ['m1'], 'p1', 'c1', false);
  assert.deepEqual(r2.deleted, []);
  assert.deepEqual(list[0].deletedFor, ['parent:p1']);
  // Statistika: o'zi uchun o'chirilgan unread/preview ga kirmaydi,
  // suhbatdosh (teacher) tomonida esa ko'rinadi
  const contacts = [{ role: 'teacher', id: 't1', name: 'Ustoz', avatar: null }];
  const mine = chatContactStats(contacts, list, { role: 'parent', id: 'p1' });
  assert.equal(mine[0].unread, 0);
  assert.equal(mine[0].lastText, '');
  assert.equal(mine[0].lastAt, null);
  const theirs = chatContactStats(
    [{ role: 'parent', id: 'p1', name: 'Ona', avatar: null }], list, { role: 'teacher', id: 't1' });
  assert.equal(theirs[0].lastText, 'Javob');
});

test('chat o‘chirish: ikkala tomon uchun — butunlay ketadi, removed da fayli bilan', () => {
  const { chatApplyDelete } = require('../server');
  const list = [
    { id: 'm1', centerId: 'c1', from: { role: 'parent', id: 'p1' }, to: { role: 'admin', id: 'c1' }, text: '', file: { url: 'https://x/a.jpg', name: 'a.jpg' }, createdAt: '2026-12-30T10:00:00Z', readBy: [], deletedFor: ['parent:p1'] },
    { id: 'm2', centerId: 'c1', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' }, text: 'Qoladi', file: null, createdAt: '2026-12-30T11:00:00Z', readBy: [] }
  ];
  const r = chatApplyDelete(list, ['m1'], 'p1', 'c1', true);
  assert.deepEqual(r.deleted, ['m1']);
  assert.equal(r.removed.length, 1);
  assert.equal(r.removed[0].file.name, 'a.jpg'); // R2 dan o'chirish shu ro'yxatdan
  assert.deepEqual(list.map(m => m.id), ['m2']);
});

test('chat statistika: deletedFor preview ni oldingi xabarga qaytaradi', () => {
  const { chatContactStats } = require('../server');
  const messages = [
    { id: 'm1', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' }, text: 'Birinchi', file: null, createdAt: '2026-12-30T10:00:00Z', readBy: ['parent:p1'] },
    { id: 'm2', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' }, text: 'O‘chirilgan', file: null, createdAt: '2026-12-30T11:00:00Z', readBy: [], deletedFor: ['parent:p1'] }
  ];
  const out = chatContactStats(
    [{ role: 'admin', id: 'c1', name: 'Admin', avatar: null }], messages, { role: 'parent', id: 'p1' });
  assert.equal(out[0].lastText, 'Birinchi');
  assert.equal(out[0].unread, 0); // o'chirilgani unread ga ham kirmaydi
});

test('chat albom: maydonlar sanitizatsiyasi (umumiy protokol)', () => {
  const { chatAlbumMeta, chatMessagesOf } = require('../server');
  assert.deepEqual(chatAlbumMeta({ albumId: 'album:1-abc', albumIndex: 2, albumCount: 4, asDocument: true }),
    { albumId: 'album:1-abc', albumIndex: 2, albumCount: 4, asDocument: true });
  // Albom yo'q: null/0/1/false doim qaytadi
  assert.deepEqual(chatAlbumMeta({}), { albumId: null, albumIndex: 0, albumCount: 1, asDocument: false });
  assert.deepEqual(chatAlbumMeta(null), { albumId: null, albumIndex: 0, albumCount: 1, asDocument: false });
  // Buzilgan: index countdan katta, count 1, yomon id, asDocument string
  assert.deepEqual(chatAlbumMeta({ albumId: 'a1', albumIndex: 4, albumCount: 4, asDocument: 'yes' }),
    { albumId: null, albumIndex: 0, albumCount: 1, asDocument: false });
  assert.equal(chatAlbumMeta({ albumId: 'a1', albumIndex: 0, albumCount: 1 }).albumId, null);
  assert.equal(chatAlbumMeta({ albumId: '<script>', albumIndex: 0, albumCount: 2 }).albumId, null);
  assert.equal(chatAlbumMeta({ albumId: 'x'.repeat(81), albumIndex: 0, albumCount: 2 }).albumId, null);
  assert.equal(chatAlbumMeta({ albumId: 'a1', albumIndex: 0.5, albumCount: 2 }).albumId, null);
  assert.equal(chatAlbumMeta({ albumId: 'a1', albumIndex: -1, albumCount: 2 }).albumId, null);
  // Saqlangan eski xabar (maydonlarsiz) ham normallashib qaytadi
  const center = { telegramsettings: { chat: { messages: [
    { id: 'old', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' }, text: 'Salom' },
    { id: 'alb', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' }, text: '',
      albumId: 'album:9', albumIndex: 1, albumCount: 3, asDocument: true }
  ] } } };
  const msgs = chatMessagesOf(center);
  assert.deepEqual(
    msgs.map(m => [m.albumId, m.albumIndex, m.albumCount, m.asDocument]),
    [[null, 0, 1, false], ['album:9', 1, 3, true]]);
});

test('chat albom: kontakt preview caption yoki "N ta rasm/fayl"', () => {
  const { chatContactStats } = require('../server');
  const img = n => ({ url: 'https://x/' + n, name: n, type: 'image/jpeg', size: 10 });
  const album = (id, i, text, file, asDocument) => ({
    id, centerId: 'c1', from: { role: 'teacher', id: 't1' }, to: { role: 'parent', id: 'p1' },
    text, file, createdAt: '2026-12-30T10:0' + i + ':00Z', readBy: ['teacher:t1'],
    albumId: 'album:7', albumIndex: i, albumCount: 4, asDocument: !!asDocument
  });
  const contacts = [{ role: 'teacher', id: 't1', name: 'Ustoz', avatar: null }];
  // Captionsiz 4 rasm -> "4 ta rasm" (oxirgi fayl nomi emas)
  let out = chatContactStats(contacts, [
    album('a0', 0, '', img('1.jpg')), album('a1', 1, '', img('2.jpg')),
    album('a2', 2, '', img('3.jpg')), album('a3', 3, '', img('4.jpg'))
  ], { role: 'parent', id: 'p1' });
  assert.equal(out[0].lastText, '4 ta rasm');
  assert.equal(out[0].lastMessage.albumId, 'album:7');
  assert.equal(out[0].lastMessage.albumCount, 4);
  assert.equal(out[0].unread, 4);
  // Caption birinchi elementda -> preview caption
  out = chatContactStats(contacts, [
    album('a0', 0, 'Dars rasmlari', img('1.jpg')), album('a1', 1, '', img('2.jpg')),
    album('a2', 2, '', img('3.jpg')), album('a3', 3, '', img('4.jpg'))
  ], { role: 'parent', id: 'p1' });
  assert.equal(out[0].lastText, 'Dars rasmlari');
  assert.equal(out[0].lastMessage.text, 'Dars rasmlari');
  // Hujjat sifatida -> "4 ta fayl"
  out = chatContactStats(contacts, [
    album('a0', 0, '', img('1.jpg'), true), album('a1', 1, '', img('2.jpg'), true),
    album('a2', 2, '', img('3.jpg'), true), album('a3', 3, '', img('4.jpg'), true)
  ], { role: 'parent', id: 'p1' });
  assert.equal(out[0].lastText, '4 ta fayl');
  assert.equal(out[0].lastMessage.asDocument, true);
});
