// Forward (max 40) + joylashuv: cap, "Forward qilingan xabar"
// asl yuboruvchisi, tartib/caption/albom/ovoz/fayl URL saqlanishi,
// begona suhbat rad etilishi, location validatsiyasi.
// Ishga tushirish: node --test test/chat-forward-location.test.js
const test = require('node:test');
const assert = require('node:assert');
const {
  chatLocationMeta, chatLocationPreview, chatNewLocationRejected, chatForwardIds,
  chatMessageForwardable, chatBuildForward, chatApplyEdit,
  chatContactStats, CHAT_FORWARD_MAX
} = require('../server');

const ME = { role: 'parent', id: 'p1', name: 'Ota Ona' };
const TARGET = { role: 'teacher', id: 't1', name: 'Ustoz' };
const CENTER = 'c1';
const msg = (over) => ({
  id: 'm1', centerId: CENTER,
  from: { role: 'teacher', id: 't9', name: 'Asl Ustoz' },
  to: { role: 'parent', id: 'p1', name: 'Ota Ona' },
  text: 'salom', file: null, createdAt: '2026-12-30T10:00:00.000Z',
  albumId: null, albumIndex: 0, albumCount: 1, asDocument: false,
  readBy: [], ...over
});

test('forward cap: 40 ta bo‘ladi, 41 ta rad etiladi', () => {
  assert.strictEqual(CHAT_FORWARD_MAX, 40);
  const ids40 = Array.from({ length: 40 }, (_, i) => 'id' + i);
  assert.strictEqual(chatForwardIds({ ids: ids40 }).length, 40);
  assert.strictEqual(chatForwardIds({ ids: [...ids40, 'id40'] }), null);
  assert.strictEqual(chatForwardIds({ ids: [] }), null);
  assert.strictEqual(chatForwardIds({}), null);
  assert.deepStrictEqual(chatForwardIds({ ids: ['a', 'a', 'b'] }), ['a', 'b']);
});

test('forward: label uchun asl yuboruvchi, tartib va matn saqlanadi', () => {
  const list = [
    msg({ id: 'a', text: 'birinchi' }),
    msg({ id: 'b', text: 'ikkinchi', from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
      to: { role: 'teacher', id: 't9', name: 'Asl Ustoz' } })
  ];
  // ids teskari tartibda kelsa ham suhbat tartibi saqlanadi
  const { messages, error } = chatBuildForward(list, ['b', 'a'], ME, TARGET, CENTER, {});
  assert.strictEqual(error, undefined);
  assert.deepStrictEqual(messages.map(m => m.text), ['birinchi', 'ikkinchi']);
  assert.deepStrictEqual(messages[0].forwardedFrom,
    { role: 'teacher', id: 't9', name: 'Asl Ustoz' });
  assert.deepStrictEqual(messages[1].forwardedFrom,
    { role: 'parent', id: 'p1', name: 'Ota Ona' });
  assert.strictEqual(messages[0].from.id, 'p1');
  assert.strictEqual(messages[0].to.id, 't1');
  assert.ok(messages[0].createdAt < messages[1].createdAt);
});

test('qayta forwardda asl yuboruvchi qoladi', () => {
  const list = [msg({ id: 'a', forwardedFrom: { role: 'student', id: 's1', name: 'O‘quvchi' } })];
  const { messages } = chatBuildForward(list, ['a'], ME, TARGET, CENTER, {});
  assert.deepStrictEqual(messages[0].forwardedFrom,
    { role: 'student', id: 's1', name: 'O‘quvchi' });
});

test('forward: media/ovoz/fayl URL qayta ishlatiladi, albom qayta guruhlanadi', () => {
  const file = (n) => ({ url: 'https://pub.example/chat/' + n + '.jpg', name: n + '.jpg', type: 'image/jpeg', size: 10 });
  const list = [
    msg({ id: 'a1', text: 'caption', file: file('a'), albumId: 'alb1', albumIndex: 0, albumCount: 3 }),
    msg({ id: 'a2', text: '', file: file('b'), albumId: 'alb1', albumIndex: 1, albumCount: 3 }),
    msg({ id: 'a3', text: '', file: file('c'), albumId: 'alb1', albumIndex: 2, albumCount: 3 }),
    msg({ id: 'v', text: '', file: { url: 'https://pub.example/chat/v.webm', name: 'v.webm', type: 'audio/webm', size: 5 },
      voice: { duration: 3.5, peaks: Array(48).fill(50) } }),
    msg({ id: 'loc', text: '', location: { lat: 41.3111, lng: 69.2797 } })
  ];
  const { messages } = chatBuildForward(list, ['a1', 'a2', 'a3', 'v', 'loc'], ME, TARGET, CENTER, {});
  assert.strictEqual(messages[0].file.url, 'https://pub.example/chat/a.jpg');
  assert.strictEqual(messages[0].text, 'caption');
  assert.strictEqual(messages[1].text, '');
  assert.ok(messages[0].albumId && messages[0].albumId !== 'alb1');
  assert.strictEqual(messages[0].albumId, messages[2].albumId);
  assert.deepStrictEqual(messages.slice(0, 3).map(m => m.albumIndex), [0, 1, 2]);
  assert.strictEqual(messages[0].albumCount, 3);
  assert.strictEqual(messages[3].voice.duration, 3.5);
  assert.strictEqual(messages[3].file.voice.duration, 3.5);
  assert.deepStrictEqual(messages[4].location, { lat: 41.3111, lng: 69.2797 });
});

test('albom qisman tanlansa caption yo‘qolmaydi, bitta element albom bo‘lmaydi', () => {
  const file = (n) => ({ url: 'https://pub.example/chat/' + n + '.jpg', name: n + '.jpg', type: 'image/jpeg', size: 10 });
  const list = [
    msg({ id: 'a1', text: 'caption', file: file('a'), albumId: 'alb1', albumIndex: 0, albumCount: 2 }),
    msg({ id: 'a2', text: '', file: file('b'), albumId: 'alb1', albumIndex: 1, albumCount: 2 })
  ];
  const { messages } = chatBuildForward(list, ['a2'], ME, TARGET, CENTER, {});
  assert.strictEqual(messages[0].albumId, null);
  assert.strictEqual(messages[0].albumCount, 1);
  assert.strictEqual(messages[0].text, 'caption');
});

test('begona suhbat / o‘chirilgan / tizim xabari forward bo‘lmaydi', () => {
  const alien = msg({ id: 'x', from: { role: 'teacher', id: 't9', name: 'A' },
    to: { role: 'student', id: 's1', name: 'B' } });
  assert.strictEqual(chatMessageForwardable(alien, 'p1', CENTER), false);
  assert.strictEqual(chatBuildForward([alien], ['x'], ME, TARGET, CENTER, {}).error, 'not_found');
  const deleted = msg({ id: 'd', deletedFor: ['parent:p1'] });
  assert.strictEqual(chatMessageForwardable(deleted, 'p1', CENTER), false);
  const system = msg({ id: 's', type: 'system', system: { kind: 'disappearing', seconds: 3600 } });
  assert.strictEqual(chatMessageForwardable(system, 'p1', CENTER), false);
  const otherCenter = msg({ id: 'o', centerId: 'c2' });
  assert.strictEqual(chatMessageForwardable(otherCenter, 'p1', CENTER), false);
  assert.strictEqual(chatBuildForward([msg({ id: 'a' })], ['yoq'], ME, TARGET, CENTER, {}).error, 'not_found');
});

test('location validatsiya va preview', () => {
  assert.deepStrictEqual(chatLocationMeta({ lat: '41.3111', lng: 69.2797 }),
    { lat: 41.3111, lng: 69.2797 });
  assert.deepStrictEqual(chatLocationMeta({ lat: 41, lng: 69, label: ' Uy ' }),
    { lat: 41, lng: 69, label: 'Uy' });
  assert.strictEqual(chatLocationMeta({ lat: 91, lng: 69 }), null);
  assert.strictEqual(chatLocationMeta({ lat: 41, lng: -181 }), null);
  assert.strictEqual(chatLocationMeta({ lat: 'x', lng: 69 }), null);
  assert.strictEqual(chatLocationMeta(null), null);
  assert.strictEqual(chatLocationPreview(msg({ location: { lat: 41, lng: 69 } })), '📍 Joylashuv');
  assert.strictEqual(chatLocationPreview(msg({})), null);
});

test('location va forward xabari tahrirlanmaydi', () => {
  const loc = msg({ id: 'l', text: '', location: { lat: 41, lng: 69 },
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' } });
  assert.strictEqual(chatApplyEdit([loc], 'l', 'p1', CENTER, 'yangi').error, 'not_text');
  const fwd = msg({ id: 'f', forwardedFrom: { role: 'teacher', id: 't9', name: 'A' },
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' } });
  assert.strictEqual(chatApplyEdit([fwd], 'f', 'p1', CENTER, 'yangi').error, 'not_text');
});

test('kontakt previewida joylashuv chiqadi', () => {
  const contacts = [{ role: 'teacher', id: 't9', name: 'Asl Ustoz', avatar: null }];
  const messages = [msg({ id: 'l', text: '', location: { lat: 41.3, lng: 69.2 } })];
  const stats = chatContactStats(contacts, messages, ME, {});
  assert.strictEqual(stats[0].lastText, '📍 Joylashuv');
  assert.deepStrictEqual(stats[0].lastMessage.location, { lat: 41.3, lng: 69.2 });
});

test('yangi joylashuv yuborish rad etiladi, eski xabar o‘qiladi', () => {
  assert.strictEqual(chatNewLocationRejected({ location: { lat: 41.3, lng: 69.2 } }), true);
  assert.strictEqual(chatNewLocationRejected({ location: null, text: 'salom' }), false);
  assert.strictEqual(chatNewLocationRejected({ text: 'salom' }), false);
  assert.strictEqual(chatNewLocationRejected(null), false);
  // Eski joylashuv xabari preview/forward uchun saqlanadi
  assert.strictEqual(chatLocationPreview(msg({ location: { lat: 41.3, lng: 69.2 } })),
    '📍 Joylashuv');
});
