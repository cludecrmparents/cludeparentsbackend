// Delete-for-both realtime: chat.deleted tombstone (cap 500),
// GET/preview dan chiqadi, eski snapshot qayta yozilsa ham
// qaytmaydi; conditional updatedat update + 3 urinish.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  chatApplyDelete, chatMessagesOf, chatContactStats,
  chatDeletedIdsOf, chatMergeDeletedIds, chatFilterTombstoned,
  chatHasTombstoned, CHAT_DELETED_CAP, CHAT_SAVE_MAX_ATTEMPTS,
  chatNextUpdatedAt
} = require('../server');

const msg = (id, text, at) => ({
  id, centerId: 'c1',
  from: { role: 'parent', id: 'p1' }, to: { role: 'admin', id: 'c1' },
  text, file: null, createdAt: at, readBy: ['parent:p1']
});
const centerWith = (messages, deleted) => ({
  id: 'c1',
  telegramsettings: { chat: { messages, deleted } }
});

test('tombstone: faqat forBoth da yoziladi, cap 500, dedup', () => {
  const list = [msg('m1', 'A', '2027-01-02T10:00:00Z'),
    msg('m2', 'B', '2027-01-02T11:00:00Z')];
  const self = chatApplyDelete(list, ['m1'], 'p1', 'c1', false);
  assert.deepEqual(self.tombstones, []); // faqat o'zi uchun — yo'q
  const both = chatApplyDelete(list, ['m1', 'm2'], 'p1', 'c1', true);
  assert.deepEqual(both.deleted, ['m1', 'm2']);
  assert.deepEqual(both.tombstones, ['m1', 'm2']);
  assert.equal(CHAT_DELETED_CAP, 500);
  const many = Array.from({ length: 600 }, (_, i) => 'id' + i);
  const capped = chatDeletedIdsOf({ deleted: [...many, 'id599', '', null] });
  assert.equal(capped.length, 500);
  assert.equal(capped[0], 'id100'); // eng eskisi tushadi
  assert.equal(capped[499], 'id599');
  assert.deepEqual(chatMergeDeletedIds(['a', 'b'], ['b', 'c']),
    ['a', 'b', 'c']);
  assert.deepEqual(chatDeletedIdsOf(null), []);
  assert.deepEqual(chatDeletedIdsOf({ deleted: 'x' }), []);
});

test('GET/preview: tombstone xabar chiqmaydi (eski snapshot qaytsa ham)', () => {
  // Boshqa panel eski snapshotni yozib yuborgan: m2 messages ichida
  // qaytib kelgan, lekin chat.deleted da tombstone bor.
  const center = centerWith(
    [msg('m1', 'Birinchi', '2027-01-02T10:00:00Z'),
     msg('m2', 'O‘chirilgan', '2027-01-02T11:00:00Z')],
    ['m2']);
  assert.equal(chatHasTombstoned(center), true);
  const visible = chatMessagesOf(center);
  assert.deepEqual(visible.map(m => m.id), ['m1']);
  const stats = chatContactStats(
    [{ role: 'admin', id: 'c1', name: 'Admin', avatar: null }],
    visible, { role: 'parent', id: 'p1' });
  assert.equal(stats[0].lastText, 'Birinchi'); // preview orqaga qaytdi
  assert.equal(stats[0].lastAt, '2027-01-02T10:00:00Z');
  // Saqlash filtri ham xuddi shu: tombstone qolmaydi
  assert.deepEqual(
    chatFilterTombstoned(center.telegramsettings.chat.messages, ['m2'])
      .map(m => m.id), ['m1']);
  assert.equal(chatHasTombstoned(centerWith([msg('m1', 'A',
    '2027-01-02T10:00:00Z')], ['m2'])), false);
});

test('conditional update: updatedat sharti, 3 urinish, forEveryone alias', () => {
  assert.equal(CHAT_SAVE_MAX_ATTEMPTS, 3);
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // PATCH o'qilgan updatedat bilan shartlanadi, 0 qatorda qayta o'qiladi
  assert.match(src, /\.eq\('updatedat', fresh\.updatedat\)/);
  assert.match(src, /\.is\('updatedat', null\)/);
  assert.match(src, /attempt <= CHAT_SAVE_MAX_ATTEMPTS/);
  assert.match(src, /if \(data && data\.length\) return built\.result;/);
  // Har saqlash tombstone ni saqlaydi + filtrlaydi (save/keys/FCM)
  assert.match(src, /const deleted = chatMergeDeleted\(oldDeleted, state\.deleted, Date\.now\(\)\);/);
  assert.match(src, /chatFilterTombstoned\(messages, deleted\)/);
  assert.ok((src.match(/chatFilterTombstoned\(/g) || []).length >= 4);
  // Delete route ikkala nomni ham qabul qiladi, tombstone yozadi
  assert.match(src, /req\.body\.forBoth === true \|\| req\.body\.forEveryone === true/);
  assert.match(src, /state\.deleted\.push\(\.\.\.result\.tombstones\)/);
  // Yangi updatedat eskidan qat'iy katta (bir xil ms da ham shart ishlaydi)
  const prev = new Date(Date.now() + 60000).toISOString();
  assert.ok(Date.parse(chatNextUpdatedAt(prev)) > Date.parse(prev));
  assert.ok(Date.parse(chatNextUpdatedAt(null)) > 0);
});
