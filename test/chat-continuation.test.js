// Chat davomi: kanonik voice (message.voice + file.voice), tahrirlash,
// yo'qoladigan xabarlar, 50 MB + chunk yuklash.
const test = require('node:test');
const assert = require('node:assert');
const {
  chatVoiceOf, chatNormalizeVoice, chatVoicePreview, chatMessagesOf,
  chatContactStats, chatValidateFile, CHAT_MAX_FILE_SIZE, CHAT_FILE_TOO_BIG,
  chatConvKey, chatDisappearingSeconds, chatDisappearingMap,
  chatSystemText, chatPurgeExpired, chatApplyEdit, chatApplyDelete,
  chatChunkAdd
} = require('../server');

const peaks100 = Array.from({ length: 48 }, (_, i) => (i * 7) % 101);
const peaks01 = peaks100.map(x => x / 100);
const audioFile = { url: 'https://r2.example/chat/' + 'a'.repeat(64) + '.webm', name: 'ovozli-xabar.webm', type: 'audio/webm', size: 12345 };
const centerWith = messages => ({ id: 'c1', telegramsettings: { chat: { messages } } });
const base = {
  id: 'm1', centerId: 'c1',
  from: { role: 'parent', id: 'p1', name: 'Ona' },
  to: { role: 'admin', id: 'c1', name: 'Admin' },
  text: 'salom', file: null, createdAt: '2026-12-30T10:00:00.000Z', readBy: []
};

test('voice kanonik: faqat file.voice (CRM eski, peaks 0..1) ikkala joyga chiqadi', () => {
  const m = { ...base, text: '', file: { ...audioFile, voice: { duration: 4, peaks: peaks01 } } };
  const out = chatMessagesOf(centerWith([JSON.parse(JSON.stringify(m))]))[0];
  assert.equal(out.voice.duration, 4);
  assert.deepEqual(out.file.voice, out.voice);
  assert.ok(out.voice.peaks.every(x => x >= 0 && x <= 100));
  assert.equal(Math.max(...out.voice.peaks), Math.max(...peaks100));
  assert.equal(chatVoicePreview(m), '🎤 Ovozli xabar (0:04)');
});

test('voice kanonik: faqat message.voice file.voice ga ham yoziladi', () => {
  const m = { ...base, text: '', file: { ...audioFile }, voice: { duration: 5, peaks: peaks100, transcript: 'salom' } };
  const out = chatNormalizeVoice(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(out.file.voice, out.voice);
  assert.equal(out.file.voice.transcript, undefined); // eski transcript tashlanadi
  // kontakt preview ham ikkala shakldan oladi
  const stats = chatContactStats([{ role: 'admin', id: 'c1', name: 'Admin' }],
    [JSON.parse(JSON.stringify(m))], { role: 'parent', id: 'p1' });
  assert.equal(stats[0].lastMessage.voice.duration, 5);
  assert.deepEqual(stats[0].lastMessage.file.voice, stats[0].lastMessage.voice);
});

test('voice: audio bo\'lmasa voice tushadi, chatValidateFile file.voice ni saqlaydi', () => {
  const m = { ...base, file: { ...audioFile, type: 'image/png', voice: { duration: 4, peaks: peaks100 } }, voice: { duration: 4, peaks: peaks100 } };
  const out = chatNormalizeVoice(JSON.parse(JSON.stringify(m)));
  assert.equal(out.voice, undefined);
  assert.equal(out.file.voice, undefined);
  const f = chatValidateFile({ ...audioFile, voice: { duration: 4, peaks: peaks01 } });
  assert.equal(f.voice.duration, 4);
  assert.equal(chatVoiceOf({ file: f }).duration, 4);
});

test('tahrirlash: faqat sof matn — ovoz/rasm/fayl/albom caption rad etiladi', () => {
  const list = [JSON.parse(JSON.stringify(base)),
    { ...base, id: 'm2', from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' } },
    { ...base, id: 'm3', text: 'izoh', file: { ...audioFile, type: 'image/png' } },
    { ...base, id: 'm4', text: 'ovoz izohi', voice: { duration: 4, peaks: peaks100 },
      file: { ...audioFile, voice: { duration: 4, peaks: peaks100 } } },
    { ...base, id: 'm5', text: 'fayl izohi',
      file: { ...audioFile, name: 'a.pdf', type: 'application/pdf' } },
    { ...base, id: 'm6', text: 'albom izohi', albumId: 'alb1', albumIndex: 0,
      albumCount: 2, file: { ...audioFile, type: 'image/png' } },
    { ...base, id: 'm7', text: 'albom matni', albumId: 'alb1', albumIndex: 1,
      albumCount: 2 }];
  const r = chatApplyEdit(list, 'm1', 'p1', 'c1', '  yangi matn ', '2026-12-30T11:00:00.000Z');
  assert.equal(r.message.text, 'yangi matn'); // sof matn tahrirlanadi
  assert.equal(r.message.editedAt, '2026-12-30T11:00:00.000Z');
  assert.equal(chatApplyEdit(list, 'm2', 'p1', 'c1', 'x').error, 'not_found'); // begona
  assert.equal(chatApplyEdit(list, 'm1', 'p2', 'c1', 'x').error, 'not_found'); // boshqa ota-ona
  assert.equal(chatApplyEdit(list, 'm1', 'p1', 'boshqa', 'x').error, 'not_found'); // boshqa markaz
  assert.equal(chatApplyEdit(list, 'm1', 'p1', 'c1', '   ').error, 'empty'); // bo'sh matn
  for (const id of ['m3', 'm4', 'm5', 'm6', 'm7']) {
    const before = list.find(m => m.id === id).text;
    assert.equal(chatApplyEdit(list, id, 'p1', 'c1', 'yangi').error, 'not_text', id);
    assert.equal(chatApplyEdit(list, id, 'p1', 'c1', '').error, 'not_text', id + ' bo\'sh ham');
    assert.equal(list.find(m => m.id === id).text, before, id + ' matni o\'zgarmadi');
    assert.equal(list.find(m => m.id === id).editedAt, undefined, id + ' editedAt yo\'q');
  }
});

test('disappearing: convKey tartibdan qat\'i nazar bir xil, admin = markaz id', () => {
  assert.equal(chatConvKey('parent', 'p1', 'admin', 'c1'), 'admin:c1|parent:p1');
  assert.equal(chatConvKey('admin', 'c1', 'parent', 'p1'), 'admin:c1|parent:p1');
  assert.equal(chatDisappearingSeconds(3600), 3600);
  assert.equal(chatDisappearingSeconds('86400'), 86400);
  assert.equal(chatDisappearingSeconds(123), null);
  assert.deepEqual(
    chatDisappearingMap({ disappearing: { 'admin:c1|parent:p1': 3600, 'x': 3600, 'a|b': 5, 'c|d': 0 } }),
    { 'admin:c1|parent:p1': 3600 });
});

test('disappearing: tizim xabari unread emas, preview o\'zbekcha, o\'chirilmaydi', () => {
  const sys = {
    id: 's1', centerId: 'c1', type: 'system',
    system: { kind: 'disappearing', seconds: 86400, byRole: 'admin', byId: 'c1' },
    from: { role: 'admin', id: 'c1' }, to: { role: 'parent', id: 'p1' },
    text: '', file: null, createdAt: '2026-12-30T12:00:00.000Z', readBy: []
  };
  assert.equal(chatSystemText(sys), 'Yo‘qoladigan xabarlar yoqildi: 1 kun');
  assert.equal(chatSystemText({ system: { kind: 'disappearing', seconds: 0 } }),
    'Yo‘qoladigan xabarlar o‘chirildi');
  const stats = chatContactStats([{ role: 'admin', id: 'c1', name: 'Admin' }],
    [sys], { role: 'parent', id: 'p1' }, { 'admin:c1|parent:p1': 86400 });
  assert.equal(stats[0].unread, 0);
  assert.equal(stats[0].disappearing, 86400);
  assert.match(stats[0].lastText, /1 kun/);
  const list = [JSON.parse(JSON.stringify(sys))];
  assert.deepEqual(chatApplyDelete(list, ['s1'], 'p1', 'c1', true).deleted, []);
  assert.equal(list.length, 1);
  assert.equal(chatApplyEdit(list, 's1', 'p1', 'c1', 'x').error, 'not_found');
});

test('disappearing: muddati o\'tgan o\'qishda ko\'rinmaydi va purge qilinadi', () => {
  const expired = { ...base, id: 'e1', expiresAt: '2026-12-30T09:00:00.000Z' };
  const alive = { ...base, id: 'e2', expiresAt: '2999-01-01T00:00:00.000Z' };
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const out = chatMessagesOf(centerWith([expired, alive, base]), now);
  assert.deepEqual(out.map(m => m.id), ['e2', 'm1']);
  const list = [JSON.parse(JSON.stringify(expired)), JSON.parse(JSON.stringify(alive))];
  assert.equal(chatPurgeExpired(list, now), 1);
  assert.deepEqual(list.map(m => m.id), ['e2']);
});

test('50 MB: chegara aniq, xato matni aniq', () => {
  assert.equal(CHAT_MAX_FILE_SIZE, 50 * 1024 * 1024);
  assert.equal(CHAT_FILE_TOO_BIG, 'Fayl hajmi 50 MB dan oshmasligi kerak!');
  assert.ok(chatValidateFile({ ...audioFile, size: CHAT_MAX_FILE_SIZE }));
  assert.equal(chatValidateFile({ ...audioFile, size: CHAT_MAX_FILE_SIZE + 1 }), undefined);
});

test('chunk: tartibsiz bo\'laklar yig\'iladi, dublikat almashadi', () => {
  const sessions = new Map();
  const meta = { total: 3, name: 'katta.zip', type: 'application/zip', asDocument: false };
  let r = chatChunkAdd(sessions, 'p1:u1', meta, 2, Buffer.from('CCC'));
  assert.deepEqual([r.complete, r.received], [false, 1]);
  r = chatChunkAdd(sessions, 'p1:u1', meta, 0, Buffer.from('AAA'));
  r = chatChunkAdd(sessions, 'p1:u1', meta, 0, Buffer.from('aaa')); // qayta yuborilgan bo'lak
  assert.equal(r.received, 2);
  r = chatChunkAdd(sessions, 'p1:u1', meta, 1, Buffer.from('BBB'));
  assert.equal(r.complete, true);
  assert.equal(r.buffer.toString(), 'aaaBBBCCC');
  assert.equal(r.name, 'katta.zip');
  assert.equal(sessions.size, 0);
});

test('chunk: jami 50 MB dan oshsa rad etiladi va sessiya tozalanadi', () => {
  const sessions = new Map();
  const meta = { total: 2, name: 'x.bin', type: 'application/octet-stream' };
  const big = Buffer.alloc(CHAT_MAX_FILE_SIZE);
  let r = chatChunkAdd(sessions, 'p1:u2', meta, 0, big);
  assert.equal(r.complete, false);
  r = chatChunkAdd(sessions, 'p1:u2', meta, 1, Buffer.from('x'));
  assert.equal(r.error, 'too_big');
  assert.equal(sessions.size, 0);
  // total mos kelmasa xato
  chatChunkAdd(sessions, 'p1:u3', meta, 0, Buffer.from('a'));
  assert.equal(chatChunkAdd(sessions, 'p1:u3', { ...meta, total: 5 }, 1, Buffer.from('b')).error, 'mismatch');
});

test('yangi route lar mavjud (404 emas; envsiz 503)', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    for (const path of ['/api/chat/edit', '/api/chat/messages/edit',
      '/api/chat/disappearing', '/api/chat/upload-chunk']) {
      const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      assert.notEqual(r.status, 404, path);
    }
  } finally { srv.close(); }
});
