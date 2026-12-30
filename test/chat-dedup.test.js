// Chat fayl dedup (Telegramdek): SHA-256 kalit, bor bo'lsa PUT
// yo'q, hash kalitli obyekt o'chirishda hech qachon ketmaydi.
// R2 mock: aws-sdk commandlarini constructor.name + input orqali
// ajratadi, haqiqiy tarmoqqa chiqmaydi.
const test = require('node:test');
const assert = require('node:assert');
const {
  chatFileSha256, chatDedupKey, isChatDedupKey, r2ChatKeyFromUrl,
  uploadChatFileDedup, chatDeletableR2Keys, deleteChatFilesFromR2,
  chatApplyDelete, chatDeletedFor
} = require('../server');

const PUB = 'https://pub.example.r2.dev';
const BUCKET = 'test-bucket';

function mockR2(opts) {
  const o = opts || {};
  const store = new Map(); // key -> {body, contentType, disposition}
  const calls = { head: [], put: [], del: [] };
  const delay = ms => new Promise(r => setTimeout(r, ms));
  const client = {
    async send(cmd) {
      const input = cmd.input || {};
      if (cmd.constructor.name === 'HeadObjectCommand') {
        calls.head.push(input.Key);
        if (o.headDelay) await delay(o.headDelay);
        if (o.headError) throw o.headError;
        const obj = store.get(input.Key);
        if (!obj) {
          const e = new Error('NotFound');
          e.name = 'NotFound';
          e.$metadata = { httpStatusCode: 404 };
          throw e;
        }
        return { ContentLength: obj.body.length };
      }
      if (cmd.constructor.name === 'PutObjectCommand') {
        calls.put.push(input.Key);
        if (o.putDelay) await delay(o.putDelay);
        store.set(input.Key, {
          body: input.Body, contentType: input.ContentType,
          disposition: input.ContentDisposition || null
        });
        return {};
      }
      if (cmd.constructor.name === 'DeleteObjectCommand') {
        calls.del.push(input.Key);
        store.delete(input.Key);
        return {};
      }
      throw new Error('kutilmagan command: ' + cmd.constructor.name);
    }
  };
  return { client, store, calls };
}

const up = (mock, buffer, ext, extra) => uploadChatFileDedup({
  client: mock.client, bucket: BUCKET, publicUrl: PUB,
  buffer, ext, contentType: 'image/jpeg', contentDisposition: null,
  ...(extra || {})
});

test('dedup kalit: chat/<sha256>.<ext>, ext sanitizatsiyasi', () => {
  // Ma'lum vektor: sha256("abc")
  assert.equal(chatFileSha256(Buffer.from('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(chatDedupKey(Buffer.from('abc'), 'jpg'),
    'chat/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.jpg');
  assert.equal(chatDedupKey(Buffer.from('abc'), '.JPG'),
    'chat/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.jpg');
  // Yomon ext bin bo'ladi, kalitga yo'l/bo'shliq tushmaydi
  assert.match(chatDedupKey(Buffer.from('abc'), '../evil'), /\.bin$/);
  assert.match(chatDedupKey(Buffer.from('abc'), ''), /\.bin$/);
  assert.equal(isChatDedupKey(chatDedupKey(Buffer.from('x'), 'png')), true);
  assert.equal(isChatDedupKey('chat/c1/p1_1_ab.jpg'), false);
  assert.equal(isChatDedupKey('chat/' + 'A'.repeat(64) + '.jpg'), false); // katta harf — bizniki emas
  assert.equal(isChatDedupKey('chat/' + 'a'.repeat(63) + '.jpg'), false);
  assert.equal(isChatDedupKey('chat/' + 'a'.repeat(64) + '/x.jpg'), false);
});

test('dedup upload: 1 MB+ birinchi PUT, ikkinchi bir xil fayl PUT siz, URL bir xil', async () => {
  const mock = mockR2();
  // HEAD tekshiruvi faqat 1 MB va undan katta faylda ishlaydi
  const bytes = Buffer.alloc(1024 * 1024 + 16, 'a');
  const first = await up(mock, bytes, 'jpg');
  assert.equal(first.deduped, false);
  assert.equal(first.url, PUB + '/' + chatDedupKey(bytes, 'jpg'));
  assert.deepEqual(mock.calls.put, [first.key]);

  // Boshqa nom/disposition bilan qayta yuklash: PUT yo'q, URL o'sha
  const second = await up(mock, bytes, 'jpg', {
    contentDisposition: 'attachment; filename="boshqa.jpg"'
  });
  assert.equal(second.deduped, true);
  assert.equal(second.url, first.url);
  assert.equal(mock.calls.put.length, 1);
  assert.equal(mock.calls.head.length, 2);

  // Boshqa baytlar — boshqa kalit va PUT
  const other = await up(mock, Buffer.alloc(1024 * 1024 + 16, 'b'), 'jpg');
  assert.equal(other.deduped, false);
  assert.notEqual(other.url, first.url);
  assert.equal(mock.calls.put.length, 2);

  // Bir xil bayt, boshqa ext — boshqa kalit (dizayn: ext kalitda)
  const png = await up(mock, bytes, 'png');
  assert.equal(png.deduped, false);
  assert.match(png.key, /\.png$/);
  assert.equal(mock.calls.put.length, 3);
});

test('dedup upload: 1 MB dan kichik fayl HEAD siz to‘g‘ridan PUT (ovoz tezligi)', async () => {
  const mock = mockR2();
  const bytes = Buffer.from('ovozli-xabar-baytlari');
  const first = await up(mock, bytes, 'webm', { contentType: 'audio/webm' });
  const second = await up(mock, bytes, 'webm', { contentType: 'audio/webm' });
  // HEAD umuman chaqirilmaydi, URL bir xil, PUT idempotent
  assert.deepEqual(mock.calls.head, []);
  assert.equal(second.url, first.url);
  assert.equal(mock.calls.put.length, 2);
  assert.equal(mock.store.get(first.key).body.length, bytes.length);
});

test('dedup upload: HeadObject xatosi PUT ga qaytaradi, hajm mos kelmasa qayta yozadi', async () => {
  // Head 500: upload buzilmaydi, PUT qilinadi
  const err = new Error('InternalError');
  err.$metadata = { httpStatusCode: 500 };
  const mock1 = mockR2({ headError: err });
  const r1 = await up(mock1, Buffer.alloc(1024 * 1024 + 8, 'h'), 'pdf',
    { contentType: 'application/pdf' });
  assert.equal(r1.deduped, false);
  assert.equal(mock1.calls.head.length, 1);
  assert.equal(mock1.calls.put.length, 1);

  // Obyekt bor, lekin hajmi boshqa (buzilgan) — qayta yoziladi
  const mock2 = mockR2();
  const bytes = Buffer.alloc(1024 * 1024 + 8, 't');
  const key = chatDedupKey(bytes, 'jpg');
  mock2.store.set(key, { body: Buffer.from('qisqa'), contentType: 'image/jpeg' });
  const r2 = await up(mock2, bytes, 'jpg');
  assert.equal(r2.deduped, false);
  assert.deepEqual(mock2.calls.put, [key]);
  assert.equal(mock2.store.get(key).body.length, bytes.length);
});

test('dedup upload: parallel bir xil fayl bitta PUT (albom egizagi/ikki bosish)', async () => {
  const mock = mockR2({ putDelay: 30, headDelay: 5 });
  const bytes = Buffer.from('parallel-bir-xil');
  const [a, b, c] = await Promise.all([
    up(mock, bytes, 'jpg'), up(mock, bytes, 'jpg'), up(mock, bytes, 'jpg')
  ]);
  assert.equal(a.url, b.url);
  assert.equal(b.url, c.url);
  assert.equal(mock.calls.put.length, 1);
  assert.equal([a, b, c].filter(r => !r.deduped).length, 1);

  // Parallel boshqa-boshqa fayllar bir-birini to'smaydi
  const mock2 = mockR2({ putDelay: 10 });
  const [x, y] = await Promise.all([
    up(mock2, Buffer.from('parallel-a'), 'jpg'),
    up(mock2, Buffer.from('parallel-b'), 'jpg')
  ]);
  assert.notEqual(x.url, y.url);
  assert.equal(mock2.calls.put.length, 2);
});

test('dedup o‘chirish: hash kalit hech qachon ketmaydi, eski noyob kalit ketadi', async () => {
  const mock = mockR2();
  const bytes = Buffer.from('ochiriladigan-rasm');
  const { url, key } = await up(mock, bytes, 'jpg');
  const dedupMsg = { id: 'm1', file: { url, name: 'a.jpg' } };
  const oldUrl = PUB + '/chat/c1/p1_1700000000000_ab12cd34.jpg';
  const oldMsg = { id: 'm2', file: { url: oldUrl, name: 'eski.jpg' } };
  mock.store.set('chat/c1/p1_1700000000000_ab12cd34.jpg',
    { body: Buffer.from('eski'), contentType: 'image/jpeg' });

  // Dedup xabar ikkala tomon uchun o'chsa ham obyekt qoladi:
  // boshqa markaz/panelda havola bo'lishi mumkin, refcount xavfli
  let deleted = await deleteChatFilesFromR2([dedupMsg], [], 'c1',
    { client: mock.client, bucket: BUCKET, publicUrl: PUB });
  assert.deepEqual(deleted, []);
  assert.deepEqual(mock.calls.del, []);
  assert.equal(mock.store.has(key), true);

  // Eski noyob kalit avvalgidek o'chadi
  deleted = await deleteChatFilesFromR2([oldMsg], [], 'c1',
    { client: mock.client, bucket: BUCKET, publicUrl: PUB });
  assert.deepEqual(deleted, ['chat/c1/p1_1700000000000_ab12cd34.jpg']);
  assert.equal(mock.store.has('chat/c1/p1_1700000000000_ab12cd34.jpg'), false);
});

test('dedup o‘chirish: qolgan xabarda havola bo‘lsa eski fayl ham saqlanadi, dublikat bitta DELETE', () => {
  const oldUrl = PUB + '/chat/c1/p1_1_ab.jpg';
  const removed = [
    { id: 'm1', file: { url: oldUrl } },
    { id: 'm2', file: { url: oldUrl } } // bir xil eski URL ikki xabarda
  ];
  // Qolgan xabarda havola bor — o'chmaydi
  assert.deepEqual(
    chatDeletableR2Keys(removed, [{ id: 'm3', file: { url: oldUrl } }], PUB, 'c1'),
    []);
  // Havola qolmadi — ikkala removed uchun bitta kalit
  assert.deepEqual(chatDeletableR2Keys(removed, [], PUB, 'c1'),
    ['chat/c1/p1_1_ab.jpg']);
  // Begona URL / avatar / boshqa markaz eski fayli — tegilmaydi
  assert.deepEqual(chatDeletableR2Keys([
    { id: 'm4', file: { url: PUB + '/avatars/p1.jpg' } },
    { id: 'm5', file: { url: PUB + '/chat/c2/p9_1_ab.jpg' } },
    { id: 'm6', file: { url: 'https://evil.example/chat/c1/x.jpg' } },
    { id: 'm7', file: null },
    { id: 'm8' }
  ], [], PUB, 'c1'), []);
  // Dedup URL kaliti taniladi, lekin o'chirish ro'yxatiga kirmaydi
  const dedupUrl = PUB + '/' + chatDedupKey(Buffer.from('z'), 'jpg');
  assert.equal(r2ChatKeyFromUrl(dedupUrl, PUB, 'c1'),
    chatDedupKey(Buffer.from('z'), 'jpg'));
  assert.equal(r2ChatKeyFromUrl(dedupUrl, PUB, 'boshqa-markaz'),
    chatDedupKey(Buffer.from('z'), 'jpg')); // markazsiz kalit
  assert.deepEqual(
    chatDeletableR2Keys([{ id: 'm9', file: { url: dedupUrl } }], [], PUB, 'c1'),
    []);
});

test('albom + o‘chirish: egizak qoladi, o‘zi uchun o‘chirish R2 ga tegmaydi', async () => {
  const mock = mockR2();
  const bytes = Buffer.from('albom-rasmi');
  const { url, key } = await up(mock, bytes, 'jpg');
  const albumMsg = (id, i) => ({
    id, centerId: 'c1',
    from: { role: 'parent', id: 'p1' }, to: { role: 'teacher', id: 't1' },
    text: i === 0 ? 'Rasmlar' : '', file: { url, name: 'a.jpg' },
    albumId: 'album:1', albumIndex: i, albumCount: 2, asDocument: false,
    createdAt: '2026-12-30T10:00:00Z', readBy: ['parent:p1']
  });
  const list = [albumMsg('a0', 0), albumMsg('a1', 1)];

  // Faqat o'zi uchun: xabar qoladi (deletedFor), removed bo'sh,
  // R2 ga umuman tegilmaydi — suhbatdoshda fayl joyida
  let r = chatApplyDelete(list, ['a0'], 'p1', 'c1', false);
  assert.deepEqual(r.removed, []);
  assert.equal(chatDeletedFor(list[0], 'parent', 'p1'), true);
  assert.equal(chatDeletedFor(list[1], 'parent', 'p1'), false);
  assert.equal(list[1].text, 'Rasmlar'); // izoh qolgan elementda ham
  assert.equal(chatDeletedFor(list[0], 'teacher', 't1'), false);
  await deleteChatFilesFromR2(r.removed, list, 'c1',
    { client: mock.client, bucket: BUCKET, publicUrl: PUB });
  assert.deepEqual(mock.calls.del, []);
  assert.equal(mock.store.has(key), true);

  // Ikkala tomon uchun bitta albom elementi: egizagi qoladi,
  // fayl baribir ketmaydi (dedup)
  r = chatApplyDelete(list, ['a0'], 'p1', 'c1', true);
  assert.deepEqual(r.deleted, ['a0']);
  assert.deepEqual(list.map(m => m.id), ['a1']);
  assert.equal(list[0].albumId, null); // bitta qolsa oddiy xabar
  assert.equal(list[0].albumCount, 1);
  assert.equal(list[0].text, 'Rasmlar'); // izoh saqlandi
  await deleteChatFilesFromR2(r.removed, list, 'c1',
    { client: mock.client, bucket: BUCKET, publicUrl: PUB });
  assert.deepEqual(mock.calls.del, []);
  assert.equal(mock.store.has(key), true);

  // Oxirgi havola ham o'chsa obyekt qoladi (orphan; GC kelajakda)
  r = chatApplyDelete(list, ['a1'], 'p1', 'c1', true);
  assert.deepEqual(list, []);
  await deleteChatFilesFromR2(r.removed, list, 'c1',
    { client: mock.client, bucket: BUCKET, publicUrl: PUB });
  assert.deepEqual(mock.calls.del, []);
  assert.equal(mock.store.has(key), true);
});
