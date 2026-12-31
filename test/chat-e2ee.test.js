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
  chatMessagesOf, CHAT_E2EE_PREVIEW, CHAT_E2EE_MAX_DEVICES,
  chatSanitizeWrap, chatSanitizePendingFor, chatPendingForSender,
  chatPendingJobs, chatMissingWrapDevices, CHAT_PENDING_MAX,
  chatApplyRewrap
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
  assert.strictEqual(chatSanitizeEnc(enc({ ct: 'A'.repeat(160001) })), null);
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

test('pending: sanitize pendingFor + wrap.via saqlanadi, buzilgani rad', () => {
  const out = chatSanitizeEnc(enc({
    pendingFor: 'parent:p1',
    wrap: { device1234: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }
  }));
  assert.strictEqual(out.pendingFor, 'parent:p1');
  assert.deepStrictEqual(out.wrap.device1234.via, PUB);
  assert.strictEqual(chatSanitizeEnc(enc({ pendingFor: 'begona:p1' })), null);
  assert.strictEqual(chatSanitizeEnc(enc({ pendingFor: 'parent:' })), null);
  assert.strictEqual(chatSanitizeEnc(enc({
    wrap: { device1234: { iv: 'aXY=', ct: 'Y3Q=', via: { ...PUB, x: 'qisqa' } } }
  })), null);
  assert.strictEqual(chatSanitizePendingFor('teacher:t9'), 'teacher:t9');
  assert.ok(chatSanitizeWrap({ device1234: { iv: 'aXY=', ct: 'Y3Q=' } }));
});

test('pending: keyin qo‘shilgan qurilma — ikkala tomonga ham job', () => {
  // Yuboruvchi parent:p1 (device1234 wrap bor), qabul qiluvchi
  // teacher:t1 keyin device9999 bilan ro'yxatdan o'tgan.
  const keys = {
    'parent:p1': { devices: { device1234: { publicKey: PUB } } },
    'teacher:t1': { devices: { device9999: { publicKey: PUB } } }
  };
  const mine = msg({ id: 'pend1',
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    to: { role: 'teacher', id: 't1', name: 'Ustoz' },
    enc: enc({ pendingFor: 'teacher:t1' }) });
  const plain = msg({ id: 'plain1', enc: undefined, text: 'salom' });
  delete plain.enc;
  // Yuboruvchiga ham, qabul qiluvchiga ham job chiqadi.
  for (const me of ['parent:p1', 'teacher:t1']) {
    const out = chatPendingJobs([mine, plain], keys, me);
    assert.strictEqual(out.length, 1, me);
    assert.strictEqual(out[0].messageId, 'pend1');
    assert.strictEqual(out[0].pendingFor, 'teacher:t1');
    assert.deepStrictEqual(out[0].keys.map(d => d.deviceId), ['device9999']);
    assert.deepStrictEqual(out[0].devices, out[0].keys);
    assert.deepStrictEqual(out[0].recipientKeys, out[0].keys);
    assert.strictEqual(out[0].keys[0].owner, 'teacher:t1');
    assert.deepStrictEqual(out[0].keys[0].publicKey, PUB);
  }
  // Begona odamga job yo'q.
  assert.deepStrictEqual(chatPendingJobs([mine], keys, 'parent:begona'), []);
  assert.deepStrictEqual(chatPendingJobs([mine], keys, 'teacher:t2'), []);
  // Qabul qiluvchida hali qurilma yo'q: o'raydigan narsa yo'q — job yo'q.
  assert.deepStrictEqual(chatPendingJobs([mine],
    { 'parent:p1': keys['parent:p1'] }, 'parent:p1'), []);
  // Eski nom ham shu funksiya.
  assert.strictEqual(chatPendingForSender, chatPendingJobs);
});

test('pending: pendingFor siz ham yangi qurilma uchun job (ko‘p qurilma)', () => {
  // Xabar ikkala tomonga yetgan edi, keyin parent ikkinchi
  // qurilma (device5555) qo'shdi — wrap yo'q, job chiqishi shart.
  const keys = {
    'parent:p1': { devices: {
      device1234: { publicKey: PUB }, device5555: { publicKey: PUB } } },
    'teacher:t1': { devices: { device9999: { publicKey: PUB } } }
  };
  const m = msg({ id: 'multi1',
    from: { role: 'teacher', id: 't1', name: 'Ustoz' },
    to: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    enc: enc({ wrap: {
      device1234: { iv: 'aXY=', ct: 'Y3Q=' },
      device9999: { iv: 'aXY=', ct: 'Y3Q=' } } }) });
  const out = chatPendingJobs([m], keys, 'parent:p1');
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].pendingFor, null);
  assert.deepStrictEqual(out[0].keys.map(d => d.deviceId), ['device5555']);
  assert.strictEqual(out[0].keys[0].owner, 'parent:p1');
  // Hamma qurilmada wrap bo'lsa job yo'q.
  const full = { ...m, enc: enc({ wrap: {
    device1234: { iv: 'aXY=', ct: 'Y3Q=' },
    device5555: { iv: 'aXY=', ct: 'Y3Q=' },
    device9999: { iv: 'aXY=', ct: 'Y3Q=' } } }) };
  assert.deepStrictEqual(chatPendingJobs([full], keys, 'parent:p1'), []);
  assert.deepStrictEqual(chatMissingWrapDevices(full,
    chatKeysMap({ keys })), []);
});

test('pending: cap 50', () => {
  const keys = { 'teacher:t1': { devices: {
    device9999: { publicKey: PUB } } } };
  const list = [];
  for (let i = 0; i < 80; i++) {
    list.push(msg({ id: 'p' + i,
      from: { role: 'parent', id: 'p1' },
      to: { role: 'teacher', id: 't1' },
      enc: enc({ pendingFor: 'teacher:t1' }) }));
  }
  assert.strictEqual(CHAT_PENDING_MAX, 50);
  assert.strictEqual(chatPendingJobs(list, keys, 'parent:p1').length, 50);
});

test('rewrap: ishtirokchi o‘raydi, ustidan yozilmaydi, pendingFor tozalanadi', () => {
  const keys = {
    'parent:p1': { devices: { device1234: { publicKey: PUB } } },
    'teacher:t1': { devices: { device9999: { publicKey: PUB } } }
  };
  const list = [msg({ id: 'pend1',
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    to: { role: 'teacher', id: 't1', name: 'Ustoz' },
    enc: enc({ pendingFor: 'teacher:t1' }) })];
  const wrap = { device9999: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } };
  // Begona rewrap qila olmaydi.
  assert.strictEqual(
    chatApplyRewrap(list, 'pend1', 'parent:begona', wrap, keys).error,
    'not_own');
  assert.strictEqual(list[0].enc.pendingFor, 'teacher:t1');
  // via siz wrap rad etiladi.
  assert.strictEqual(chatApplyRewrap(list, 'pend1', 'parent:p1',
    { device9999: { iv: 'aXY=', ct: 'Y3Q=' } }, keys).error, 'bad_wrap');
  // Mavjud wrap ustidan yozish rad (device1234 allaqachon bor).
  assert.strictEqual(chatApplyRewrap(list, 'pend1', 'parent:p1',
    { device1234: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys).error,
    'bad_wrap');
  // Ro'yxatda yo'q/begona qurilmaga o'rash rad.
  assert.strictEqual(chatApplyRewrap(list, 'pend1', 'parent:p1',
    { device7777: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys).error,
    'bad_wrap');
  assert.strictEqual(list[0].enc.wrap.device9999, undefined);
  const out = chatApplyRewrap(list, 'pend1', 'parent:p1', wrap, keys);
  assert.ok(out.message);
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.message.enc.pendingFor, undefined);
  assert.deepStrictEqual(out.message.enc.wrap.device9999.via, PUB);
  assert.ok(out.message.enc.wrap.device1234, 'eski wrap saqlanadi');
  // Hech narsa yetishmasa already:true (qayta rewrap ham).
  assert.strictEqual(
    chatApplyRewrap(list, 'pend1', 'teacher:t1', wrap, keys).already, true);
  assert.strictEqual(
    chatApplyRewrap(list, 'yoq', 'parent:p1', wrap, keys).error, 'not_found');
});

test('rewrap: qabul qiluvchi ham yuboruvchining yangi qurilmasiga o‘raydi', () => {
  // Teacher yuborgan, parentda wrap bor; teacher keyin
  // device8888 qo'shgan. Parent qurilmasi rewrap qiladi.
  const keys = {
    'teacher:t1': { devices: {
      device9999: { publicKey: PUB }, device8888: { publicKey: PUB } } },
    'parent:p1': { devices: { device1234: { publicKey: PUB } } }
  };
  const list = [msg({ id: 'multi2', enc: enc({ wrap: {
    device1234: { iv: 'aXY=', ct: 'Y3Q=' },
    device9999: { iv: 'aXY=', ct: 'Y3Q=' } } }) })];
  const out = chatApplyRewrap(list, 'multi2', 'parent:p1',
    { device8888: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys);
  assert.strictEqual(out.changed, true);
  assert.ok(out.message.enc.wrap.device8888);
  assert.strictEqual(
    chatApplyRewrap(list, 'multi2', 'parent:p1',
      { device8888: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys).already,
    true);
});

test('rewrap: pendingFor qabul qiluvchi to‘liq o‘ralmaguncha qoladi', () => {
  const keys = {
    'parent:p1': { devices: { device1234: { publicKey: PUB } } },
    'teacher:t1': { devices: {
      device9999: { publicKey: PUB }, device8888: { publicKey: PUB } } }
  };
  const list = [msg({ id: 'pend2',
    from: { role: 'parent', id: 'p1' },
    to: { role: 'teacher', id: 't1' },
    enc: enc({ pendingFor: 'teacher:t1' }) })];
  // Faqat bitta qurilmaga o'ralsa pendingFor qoladi.
  let out = chatApplyRewrap(list, 'pend2', 'parent:p1',
    { device9999: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys);
  assert.strictEqual(out.message.enc.pendingFor, 'teacher:t1');
  out = chatApplyRewrap(list, 'pend2', 'parent:p1',
    { device8888: { iv: 'aXY=', ct: 'Y3Q=', via: PUB } }, keys);
  assert.strictEqual(out.message.enc.pendingFor, undefined);
});

test('pending/rewrap endpointlari mavjud (404 emas; envsiz 503/401)', async () => {
  const app = require('../server');
  const server = app.listen(0);
  try {
    const port = server.address().port;
    for (const path of ['/api/chat/pending', '/api/chat/rewrap']) {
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

test('pending: eng yangi avval, deviceId faqat ocha oladiganini beradi', () => {
  const keys = {
    'parent:p1': { devices: {
      device1234: { publicKey: PUB }, device5555: { publicKey: PUB } } },
    'teacher:t1': { devices: { device9999: { publicKey: PUB } } }
  };
  const list = [];
  for (let i = 0; i < 80; i++) {
    list.push(msg({ id: 'old' + i,
      from: { role: 'parent', id: 'p1' },
      to: { role: 'teacher', id: 't1' },
      enc: enc({ wrap: { device9999: { iv: 'aXY=', ct: 'Y3Q=' } } }) }));
  }
  list.push(msg({ id: 'own-new',
    from: { role: 'parent', id: 'p1' },
    to: { role: 'teacher', id: 't1' },
    enc: enc({ wrap: {
      device1234: { iv: 'aXY=', ct: 'Y3Q=' },
      device9999: { iv: 'aXY=', ct: 'Y3Q=' } } }) }));
  const out = chatPendingJobs(list, keys, 'parent:p1', 'device1234');
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].messageId, 'own-new');
  assert.deepStrictEqual(out[0].keys.map(d => d.deviceId), ['device5555']);
  const all = chatPendingJobs(list, keys, 'parent:p1');
  assert.strictEqual(all[0].messageId, 'own-new');
});

test('ovoz/fayl multi-device: pending job + rewrap file/voice saqlanadi', () => {
  // Ota-ona ovoz yuborgan, o'z ikkinchi qurilmasi keyin qo'shilgan:
  // job chiqadi, rewrap wrap qo'shadi, fayl/ovoz meta buzilmaydi,
  // pendingFor tozalanadi — yangi qurilma ochib ijro eta oladi.
  let keys = chatRegisterKey({}, 'parent', 'p1', 'device1234', PUB);
  keys = chatRegisterKey(keys, 'parent', 'p1', 'device5678', PUB);
  keys = chatRegisterKey(keys, 'teacher', 't1', 'teacherdev1', PUB);
  const voice = { duration: 3.2, peaks: Array(48).fill(50) };
  const m = msg({
    id: 'm-voice-1',
    from: { role: 'parent', id: 'p1', name: 'Ota Ona' },
    to: { role: 'teacher', id: 't1', name: 'Ustoz' },
    voice,
    file: { url: 'https://r2.test/chat/voice.bin', name: 'e2ee.bin',
      type: 'audio/webm', size: 4321, voice },
    enc: enc({ pendingFor: 'teacher:t1' })
  });
  const jobs = chatPendingJobs([m], keys, 'parent:p1', 'device1234');
  assert.strictEqual(jobs.length, 1);
  const missingIds = jobs[0].keys.map(k => k.deviceId).sort();
  assert.deepStrictEqual(missingIds, ['device5678', 'teacherdev1']);
  const wrap = {
    device5678: { iv: 'aXYxMjM0NTY3ODkw', ct: 'd3JhcHBlZA==', via: PUB },
    teacherdev1: { iv: 'aXYxMjM0NTY3ODkw', ct: 'd3JhcHBlZA==', via: PUB }
  };
  const res = chatApplyRewrap([m], 'm-voice-1', 'parent:p1', wrap, keys);
  assert.strictEqual(res.changed, true);
  assert.ok(m.enc.wrap.device5678.via, 'yangi qurilma wrapi via bilan');
  assert.ok(m.enc.wrap.teacherdev1.via, 'qabul qiluvchi wrapi via bilan');
  assert.strictEqual(m.enc.pendingFor, undefined, 'pendingFor tozalandi');
  assert.strictEqual(m.file.url, 'https://r2.test/chat/voice.bin');
  assert.strictEqual(m.file.type, 'audio/webm');
  assert.deepStrictEqual(m.voice, voice);
  assert.deepStrictEqual(m.file.voice, voice);
  // Hammasi o'ralgach job qolmaydi.
  assert.strictEqual(
    chatPendingJobs([m], keys, 'parent:p1', 'device1234').length, 0);
});
