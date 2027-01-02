// Read receipts (readAt) + delete-for-everyone ikki tomonlama:
// tombstone umumiy protokol {id:ts} map (CRM/teacher/student),
// eski [id] array ham o'qiladi va map ga aylanadi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  chatMarkRead, chatIsReadBy, chatMessagesOf, chatHasTombstoned,
  chatDeletedIdsOf, chatDeletedMapOf, chatMergeDeleted,
  chatFilterTombstoned, chatContactStats, chatNormalizeReadAt
} = require('../server');

const msg = (id, extra) => ({
  id, centerId: 'c1',
  from: { role: 'parent', id: 'p1' }, to: { role: 'admin', id: 'c1' },
  text: 'salom', file: null, createdAt: '2027-01-02T10:00:00.000Z',
  readBy: ['parent:p1', 'p1'], ...(extra || {})
});
const centerWith = (messages, deleted) => ({
  id: 'c1', telegramsettings: { chat: { messages, deleted } }
});

test('mark-read: readBy ikkala shakl + readAt birinchi o‘qishda', () => {
  const m = msg('m1');
  assert.equal(chatMarkRead(m, 'admin', 'c1', '2027-01-02T10:05:06.000Z'), true);
  assert.ok(m.readBy.includes('admin:c1') && m.readBy.includes('c1'));
  assert.equal(m.readAt, '2027-01-02T10:05:06.000Z');
  assert.equal(chatIsReadBy(m, 'admin', 'c1'), true);
  // Ikkinchi o'qish readAt ni o'zgartirmaydi, o'zgarish ham yo'q
  assert.equal(chatMarkRead(m, 'admin', 'c1', '2027-01-02T11:00:00.000Z'), false);
  assert.equal(m.readAt, '2027-01-02T10:05:06.000Z');
});

test('mark-read: allaqachon o‘qilgan (bir shakl) — readAt soxtalashtirilmaydi', () => {
  const m = msg('m1', { readBy: ['parent:p1', 'admin:c1'] });
  chatMarkRead(m, 'admin', 'c1', '2027-01-02T11:00:00.000Z');
  assert.ok(m.readBy.includes('c1')); // yetishmagan shakl qo'shildi
  assert.equal(m.readAt, undefined); // birinchi vaqt noma'lum
  const m2 = msg('m2', { readAt: '2027-01-02T10:01:00.000Z' });
  chatMarkRead(m2, 'admin', 'c1', '2027-01-02T11:00:00.000Z');
  assert.equal(m2.readAt, '2027-01-02T10:01:00.000Z'); // bor readAt qoladi
});

test('readAt GET da chiqadi, buzilgan qiymat tashlanadi', () => {
  const center = centerWith([
    msg('m1', { readAt: '2027-01-02T10:05:06.000Z' }),
    msg('m2', { readAt: 'buzuq' })
  ], {});
  const visible = chatMessagesOf(center);
  assert.equal(visible[0].readAt, '2027-01-02T10:05:06.000Z');
  assert.equal(visible[1].readAt, undefined);
  assert.equal(chatNormalizeReadAt({ readAt: 0 }).readAt, undefined);
  // Preview lastMessage da ham id/readAt/readBy bor
  const stats = chatContactStats(
    [{ role: 'admin', id: 'c1', name: 'Admin', avatar: null }],
    visible, { role: 'parent', id: 'p1' });
  assert.equal(stats[0].lastMessage.id, 'm2');
});

test('CRM delete (map tombstone): parents GET tirilgan xabarni ko‘rsatmaydi', () => {
  // CRM o'chirdi: deleted={m2:ts}; eski snapshot m2 ni qaytarib qo'ydi
  const center = centerWith([msg('m1'), msg('m2')], { m2: 1760000000000 });
  assert.deepEqual(chatDeletedIdsOf(center.telegramsettings.chat), ['m2']);
  assert.equal(chatHasTombstoned(center), true);
  assert.deepEqual(chatMessagesOf(center).map(m => m.id), ['m1']);
  assert.deepEqual(
    chatFilterTombstoned([msg('m1'), msg('m2')], { m2: 1760000000000 })
      .map(m => m.id), ['m1']);
});

test('parents delete yozuvi kanonik map; eski array map ga aylanadi', () => {
  // Eski array + yangi id: ts sizlarga saqlash vaqti qo'yiladi
  // (teacher/student cap i ts=0 ni tashlab yubormasin)
  const merged = chatMergeDeleted(['eski1', 'eski2'], ['yangi1'], 1760000000000);
  assert.deepEqual(merged, {
    eski1: 1760000000000, eski2: 1760000000000, yangi1: 1760000000000
  });
  // Map + array birlashadi, eng yangi ts qoladi, cap 500
  const both = chatMergeDeleted({ a: 100, b: 200 }, ['b', 'c'], 300);
  assert.deepEqual(both, { a: 100, b: 200, c: 300 });
  const many = {};
  for (let i = 0; i < 600; i++) many['id' + i] = 1000 + i;
  const capped = chatDeletedMapOf({ deleted: many });
  assert.equal(Object.keys(capped).length, 500);
  assert.ok(!('id0' in capped) && ('id599' in capped));
  assert.deepEqual(chatDeletedMapOf({ deleted: 'x' }), {});
  assert.deepEqual(chatDeletedMapOf(null), {});
});

test('saqlash yo‘llari tombstone map yozadi, markaz bir marta o‘qiladi', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // Array shaklida yozadigan joy qolmagan
  assert.doesNotMatch(src, /const deleted = chatDeletedIdsOf\(/);
  assert.match(src, /chatMergeDeleted\(oldDeleted, state\.deleted, Date\.now\(\)\)/);
  assert.match(src, /state\.tombstonedIds\.includes/); // takror delete = muvaffaqiyat
  // Poll egress: guard markazi qayta ishlatiladi
  assert.match(src, /req\._guardCenter = center/);
  assert.match(src, /chatContactsData\(parent, req\._chatCenter\)/);
  assert.match(src, /chatContactsData\(parent, req && req\._chatCenter\)/);
});
