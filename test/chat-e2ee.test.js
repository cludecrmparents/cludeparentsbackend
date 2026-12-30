// E2EE (umumiy protokol): sanitizeEnc, kalit register/list
// (faqat o'z markazi), enc xabarda text='' va umumiy fayl nomi,
// preview/notify plaintextsiz, forward enc rad etilishi,
// edit enc bilan.
// Ishga tushirish: node --test test/chat-e2ee.test.js
const test = require('node:test');
const assert = require('node:assert');
const {
  chatSanitizeEnc, chatIsEnc, chatNormalizeEnc, chatDeviceIdMeta,
  chatPublicKeyMeta, chatKeysMap, chatRegisterKey, chatKeysForTargets,
  chatNotifyBody, chatApplyEdit, chatBuildForward, chatContactStats,
  chatMessagesOf, CHAT_E2EE_PREVIEW, CHAT_E2EE_MAX_DEVICES
} = require('../server');

const X = 'A'.repeat(43), Y = 'B'.repeat(43);
const PUB = { kty: 'EC', crv: 'P-256', x: X, y: Y };
const enc = (over) => ({
  v: 1, alg: 'ECDH-P256+HKDF-SHA256+AES-GCM-256',
  eph: { ...PUB }, iv: 'aXYxMjM0NTY3ODkw',
  ct: 'Y2lwaGVydGV4dA==',
  wrap: { device1234: { iv: 'aXYxMjM0NTY3ODkw', ct: 'd3JhcHBlZA==' } },
  senderDevice: 'device1234', ...over
});
const ME = { role: 'parent', id: 'p1', name: 'Ota Ona' };
const msg = (over) => ({
  id: 'm1', centerId: 'c1',
  from: { role: 'teacher', id: 't1', name: 'Ustoz' },
  to: { role: 'parent', id: 'p1', name: 'Ota Ona' },
  text: '', file: null, enc: enc(),
  createdAt: '2026-12-31T10:00:00.000Z',
  albumId: null, albumIndex: 0, albumCount: 1, asDocument: false,
  readBy: [], ...over
});

test('sanitizeEnc: to‘g‘ri enc o‘tadi, ortiqcha maydonlar tashlanadi', () => {
  const out = chatSanitizeEnc(enc({ extra: 'x', eph: { ...PUB, d: 'maxfiy' } }));
  assert.ok(out);
  assert.strictEqual(out.v, 1);
  assert.deepStrictEqual(out.eph, PUB);
  assert.strictEqual(out.extra, undefined);
  assert.strictEqual(out.eph.d, undefined);
  assert.ok(chatIsEnc({ enc: out }));
  assert.ok(!chatIsEnc({ text: 'salom' }));
});

test('sanitizeEnc: buzilgan shakllar rad etiladi', () => {
  assert.strictEqual(chatSanitizeEnc(null), null);
  assert.strictEqual(chatSanitizeEnc(enc({ v: 2 })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ eph: { ...PUB, x: 'qisqa' } })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ eph: { ...PUB, crv: 'P-384' } })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ iv: '!!!' })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ ct: 'A'.repeat(40001) })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ wrap: {} })), null);
  const many = {};
  for (let i = 0; i < 31; i++) many['device' + i + 'xx'] = { iv: 'aXY=', ct: 'Y3Q=' };
  assert.strictEqual(chatSanitizeEnc(enc({ wrap: many })), null);
  assert.strictEqual(chatSanitizeEnc(enc({
    wrap: { device1234: { iv: 'aXY=', ct: 'A'.repeat(201) } }
  })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ senderDevice: '!!' })), null);
});

test('kalit validatsiyasi: deviceId va publicKey', () => {
  assert.strictEqual(chatDeviceIdMeta('abcd1234'), 'abcd1234');
  assert.strictEqual(chatDeviceIdMeta('qisqa'), null);
  assert.strictEqual(chatDeviceIdMeta('a'.repeat(65)), null);
  assert.deepStrictEqual(chatPublicKeyMeta(PUB), PUB);
  assert.strictEqual(chatPublicKeyMeta({ ...PUB, kty: 'RSA' }), null);
  assert.strictEqual(chatPublicKeyMeta({ ...PUB, x: 'A'.repeat(39) }), null);
});

test('register: o‘z role:id ostiga yoziladi, cap 10 eng eskisi chiqadi', () => {
  let keys = {};
  for (let i = 0; i < 12; i++) {
    keys = chatRegisterKey(keys, 'parent', 'p1', 'device' + String(i).padStart(4, '0'),
      PUB, '2026-12-31T10:' + String(i).padStart(2, '0') + ':00.000Z');
  }
  const devices = keys['parent:p1'].devices;
  assert.strictEqual(Object.keys(devices).length, CHAT_E2EE_MAX_DEVICES);
  assert.ok(!devices.device0000 && !devices.device0001);
  assert.ok(devices.device0011);
  // boshqa odam kaliti tegilmaydi
  keys = chatRegisterKey(keys, 'teacher', 't1', 'device9999', PUB);
  assert.ok(keys['teacher:t1'].devices.device9999);
  assert.strictEqual(Object.keys(keys['parent:p1'].devices).length, 10);
});

test('keys/list: faqat o‘z markazi + o‘zi, begona bo‘sh', () => {
  let keys = {};
  keys = chatRegisterKey(keys, 'parent', 'p1', 'device1111', PUB);
  keys = chatRegisterKey(keys, 'teacher', 't1', 'device2222', PUB);
  keys = chatRegisterKey(keys, 'teacher', 'begona', 'device3333', PUB);
  const allowed = new Set(['parent:p1', 'teacher:t1', 'admin:c1']);
  const out = chatKeysForTargets(keys, [
    { role: 'teacher', id: 't1' },
    { role: 'teacher', id: 'begona' },
    { role: 'parent', id: 'p1' },
    { role: 'admin', id: 'c1' },
    { role: 'hacker', id: 'x' }
  ], allowed);
  assert.strictEqual(out['teacher:t1'].length, 1);
  assert.strictEqual(out['teacher:t1'][0].deviceId, 'device2222');
  assert.deepStrictEqual(out['teacher:t1'][0].publicKey, PUB);
  assert.deepStrictEqual(out['teacher:begona'], []);
  assert.strictEqual(out['parent:p1'].length, 1);
  assert.deepStrictEqual(out['admin:c1'], []);
  assert.strictEqual(out['hacker:x'], undefined);
});

test('keysMap: buzilgan yozuvlar tashlanadi, chat.keys saqlanadi', () => {
  const map = chatKeysMap({ keys: {
    'parent:p1': { devices: { device1111: { publicKey: PUB, updatedAt: '2026-12-31T10:00:00.000Z' },
      yomon: { publicKey: { kty: 'RSA' } } } },
    'begona:x': { devices: { device2222: { publicKey: PUB } } },
    'teacher:t1': 'buzilgan'
  } });
  assert.deepStrictEqual(Object.keys(map), ['parent:p1']);
  assert.deepStrictEqual(Object.keys(map['parent:p1'].devices), ['device1111']);
});

test('normalizeEnc: text majburan bo‘sh, fayl umumiy, forwardedFrom yo‘q', () => {
  const m = chatNormalizeEnc(msg({
    text: 'maxfiy matn',
    forwardedFrom: { role: 'teacher', id: 't1', name: 'Ustoz' },
    file: { url: 'https://r2.test/chat/x.bin', name: 'hujjat.pdf',
      type: 'application/pdf', size: 10 }
  }));
  assert.strictEqual(m.text, '');
  assert.strictEqual(m.forwardedFrom, undefined);
  assert.strictEqual(m.file.name, 'e2ee.bin');
  assert.strictEqual(m.file.type, 'application/octet-stream');
  // ovoz: audio/* qoladi (UI kerak), nom umumiy
  const v = chatNormalizeEnc(msg({
    file: { url: 'https://r2.test/chat/v.bin', name: 'ovoz.webm',
      type: 'audio/webm', size: 10 }
  }));
  assert.strictEqual(v.file.name, 'e2ee.bin');
  assert.strictEqual(v.file.type, 'audio/webm');
  // buzilgan enc tashlanadi
  const bad = chatNormalizeEnc({ text: 'salom', enc: { v: 9 } });
  assert.strictEqual(bad.enc, undefined);
});

test('o‘qish (chatMessagesOf): enc xabar plaintextsiz chiqadi', () => {
  const center = { id: 'c1', telegramsettings: { chat: {
    keys: { 'parent:p1': { devices: { device1111: { publicKey: PUB } } } },
    messages: [msg({ text: 'sizib chiqmasin',
      file: { url: 'https://r2.test/chat/x.bin', name: 'maxfiy.pdf',
        type: 'application/pdf', size: 5 } })]
  } } };
  const list = chatMessagesOf(center);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].text, '');
  assert.strictEqual(list[0].file.name, 'e2ee.bin');
  assert.ok(chatIsEnc(list[0]));
});

test('preview: enc uchun qulf matni, fayl nomi/matn chiqmaydi', () => {
  const contacts = [{ role: 'teacher', id: 't1', name: 'Ustoz', avatar: null }];
  const messages = [msg({
    text: 'maxfiy',
    file: { url: 'https://r2.test/chat/x.bin', name: 'maxfiy.pdf',
      type: 'application/pdf', size: 5 }
  })];
  const stats = chatContactStats(contacts, messages, ME, {});
  assert.strictEqual(stats[0].lastText, CHAT_E2EE_PREVIEW);
  assert.strictEqual(stats[0].lastMessage.text, '');
  assert.strictEqual(stats[0].lastMessage.file.name, 'e2ee.bin');
  assert.strictEqual(stats[0].lastMessage.file.url, undefined);
  assert.strictEqual(stats[0].lastMessage.e2ee, true);
  assert.strictEqual(stats[0].lastMessage.forwardedFrom, null);
  // albom enc ham qulf preview (caption chiqmaydi)
  const album = [msg({ id: 'a1', albumId: 'alb1', albumIndex: 0, albumCount: 2,
      file: { url: 'https://r2.test/1.bin', name: 'rasm.jpg', type: 'application/octet-stream', size: 1 } }),
    msg({ id: 'a2', albumId: 'alb1', albumIndex: 1, albumCount: 2,
      createdAt: '2026-12-31T10:00:01.000Z',
      file: { url: 'https://r2.test/2.bin', name: 'rasm2.jpg', type: 'application/octet-stream', size: 1 } })];
  assert.strictEqual(chatContactStats(contacts, album, ME, {})[0].lastText,
    CHAT_E2EE_PREVIEW);
});

test('notify: enc uchun umumiy matn, ovozda umumiy ovoz yorlig‘i', () => {
  assert.strictEqual(chatNotifyBody(msg({ text: 'maxfiy' })), 'Yangi xabar');
  const voice = msg({
    file: { url: 'https://r2.test/v.bin', name: 'e2ee.bin',
      type: 'audio/webm', size: 5 },
    voice: { duration: 3.5, peaks: Array(48).fill(50) }
  });
  assert.strictEqual(chatNotifyBody(voice), '🎤 Ovozli xabar');
  assert.strictEqual(chatNotifyBody({ text: 'salom' }), null);
});

test('forward: enc xabar serverda nusxalanmaydi (e2ee xato)', () => {
  const target = { role: 'student', id: 's1', name: 'O‘quvchi' };
  const out = chatBuildForward([msg({})], ['m1'], ME, target, 'c1', {});
  assert.strictEqual(out.error, 'e2ee');
  // eski plaintext forward avvalgidek ishlaydi
  const plain = msg({ enc: undefined, text: 'salom' });
  delete plain.enc;
  const ok = chatBuildForward([plain], ['m1'], ME, target, 'c1', {});
  assert.strictEqual(ok.error, undefined);
  assert.strictEqual(ok.messages[0].text, 'salom');
});

test('edit: enc bilan text bo‘sh qoladi, plaintext bilan enc tahrirlanmaydi', () => {
  const mine = msg({ from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    to: { role: 'teacher', id: 't1', name: 'Ustoz' } });
  const list = [mine];
  const out = chatApplyEdit(list, 'm1', 'p1', 'c1', 'yangi maxfiy',
    '2026-12-31T11:00:00.000Z', enc({ ct: 'bmV3Y2lwaGVy' }));
  assert.strictEqual(out.error, undefined);
  assert.strictEqual(out.message.text, '');
  assert.strictEqual(out.message.enc.ct, 'bmV3Y2lwaGVy');
  assert.strictEqual(out.message.editedAt, '2026-12-31T11:00:00.000Z');
  // enc xabarni plaintext bilan tahrirlash rad
  assert.strictEqual(chatApplyEdit(list, 'm1', 'p1', 'c1', 'ochiq').error, 'bad_enc');
  // buzilgan enc rad
  assert.strictEqual(chatApplyEdit(list, 'm1', 'p1', 'c1', '', null, { v: 2 }).error,
    'bad_enc');
  // eski plaintext xabar enc bilan tahrirlanadi (shifrlanadi)
  const plain = msg({ enc: undefined, text: 'eski',
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    to: { role: 'teacher', id: 't1', name: 'Ustoz' } });
  delete plain.enc;
  const conv = chatApplyEdit([plain], 'm1', 'p1', 'c1', '', null, enc());
  assert.strictEqual(conv.message.text, '');
  assert.ok(chatIsEnc(conv.message));
  // eski plaintext edit avvalgidek
  const plain2 = { ...plain, enc: undefined, text: 'eski' };
  delete plain2.enc;
  assert.strictEqual(chatApplyEdit([plain2], 'm1', 'p1', 'c1', 'yangi').message.text,
    'yangi');
});

test('keys endpointlari mavjud (404 emas; envsiz 503)', async () => {
  const app = require('../server');
  const server = app.listen(0);
  try {
    const port = server.address().port;
    for (const path of ['/api/chat/keys', '/api/chat/keys/list']) {
      const r = await fetch('http://127.0.0.1:' + port + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      assert.notStrictEqual(r.status, 404, path);
    }
  } finally {
    await new Promise(r => server.close(r));
  }
});
