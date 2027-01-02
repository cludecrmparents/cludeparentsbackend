const test = require('node:test');
const assert = require('node:assert');
const {
  chatVideoNoteMeta, chatVideoNotePreview, chatVideoNoteOf,
  chatNormalizeVideoNote, chatMessagesOf, chatContactStats,
  chatNotifyBody, chatBuildForward, chatValidateFile,
  parentChatNotifications
} = require('../server');

const videoFile = { url: 'https://r2.example/chat/' + 'b'.repeat(64) + '.webm', name: 'video-xabar.webm', type: 'video/webm', size: 54321 };
const centerWith = messages => ({ id: 'c1', telegramsettings: { chat: { messages } } });
const vnMsg = {
  id: 'vn1', centerId: 'c1',
  from: { role: 'parent', id: 'p1', name: 'Ona' },
  to: { role: 'admin', id: 'c1', name: 'Admin' },
  text: '', file: { ...videoFile },
  videoNote: { duration: 12.34, shape: 'rect' },
  createdAt: '2027-01-02T10:00:00.000Z', readBy: []
};

test('videoNote meta: whitelist shape, duration 0..31 clamp, ortiqcha maydon tashlanadi', () => {
  assert.deepEqual(chatVideoNoteMeta({ duration: 12.34, shape: 'square', x: 1 }, videoFile),
    { duration: 12.3, shape: 'square' });
  assert.deepEqual(chatVideoNoteMeta({ duration: 99, shape: 'rect' }, videoFile),
    { duration: 31, shape: 'rect' });
  assert.deepEqual(chatVideoNoteMeta({ duration: 5, shape: 'heart' }, videoFile),
    { duration: 5, shape: 'heart' });
  assert.deepEqual(chatVideoNoteMeta({ duration: 5, shape: 'hexagon' }, videoFile),
    { duration: 5, shape: 'hexagon' });
  assert.deepEqual(chatVideoNoteMeta({ duration: 5, shape: 'triangle' }, videoFile),
    { duration: 5, shape: 'circle' });
  assert.deepEqual(chatVideoNoteMeta({ duration: 5 }, videoFile),
    { duration: 5, shape: 'circle' });
});

test('videoNote meta: noto‘g‘ri qiymatlar rad etiladi', () => {
  assert.equal(chatVideoNoteMeta({ duration: 0, shape: 'circle' }, videoFile), null);
  assert.equal(chatVideoNoteMeta({ duration: -3, shape: 'circle' }, videoFile), null);
  assert.equal(chatVideoNoteMeta({ duration: 'x', shape: 'circle' }, videoFile), null);
  assert.equal(chatVideoNoteMeta({ duration: 5, shape: 'circle' },
    { ...videoFile, type: 'audio/webm' }), null);
  assert.equal(chatVideoNoteMeta({ duration: 5, shape: 'circle' }, null), null);
  assert.equal(chatVideoNoteMeta(null, videoFile), null);
  assert.equal(chatVideoNoteMeta([5], videoFile), null);
});

test('videoNote: normalize ikkala joyga yozadi, buzilgani tushadi', () => {
  const m = chatNormalizeVideoNote(JSON.parse(JSON.stringify(vnMsg)));
  assert.deepEqual(m.videoNote, { duration: 12.3, shape: 'rect' });
  assert.deepEqual(m.file.videoNote, m.videoNote);
  // Faqat file.videoNote (boshqa panel shakli) ham o'qiladi
  const onlyFile = { file: { ...videoFile, videoNote: { duration: 3, shape: 'square' } } };
  assert.deepEqual(chatVideoNoteOf(onlyFile), { duration: 3, shape: 'square' });
  const bad = chatNormalizeVideoNote({ file: { ...videoFile, videoNote: { duration: 0 } },
    videoNote: { duration: 0, shape: 'circle' } });
  assert.equal(bad.videoNote, undefined);
  assert.equal(bad.file.videoNote, undefined);
});

test('videoNote: ro‘yxatda (chatMessagesOf) saqlanadi, enc MIME video/* qoladi', () => {
  const encMsg = { ...vnMsg, id: 'vn2',
    file: { ...videoFile, name: 'e2ee.bin' },
    enc: { v: 1, eph: { x: 'a', y: 'b' }, iv: 'aXY=', ct: 'Y3Q=', wrap: {} } };
  const out = chatMessagesOf(centerWith([vnMsg, encMsg]));
  assert.deepEqual(out[0].videoNote, { duration: 12.3, shape: 'rect' });
  assert.deepEqual(out[0].file.videoNote, out[0].videoNote);
  assert.equal(out[1].file.type, 'video/webm');
  assert.deepEqual(out[1].videoNote, { duration: 12.3, shape: 'rect' });
  assert.deepEqual(out[1].file.videoNote, out[1].videoNote);
});

test('videoNote preview: aynan Video xabar (kontakt + FCM + Bildirishnomalar)', () => {
  assert.equal(chatVideoNotePreview(vnMsg), 'Video xabar');
  assert.equal(chatVideoNotePreview({ file: videoFile }), null);
  const encMsg = { ...vnMsg, enc: { v: 1 } };
  assert.equal(chatNotifyBody(encMsg), 'Video xabar');
  const contacts = [{ role: 'admin', id: 'c1', name: 'Admin' }];
  const stats = chatContactStats(contacts, [vnMsg], { role: 'parent', id: 'p1' });
  assert.equal(stats[0].lastText, 'Video xabar');
  assert.deepEqual(stats[0].lastMessage.videoNote, { duration: 12.3, shape: 'rect' });
  assert.deepEqual(stats[0].lastMessage.file.videoNote, stats[0].lastMessage.videoNote);
  // Kelgan (o'qilmagan) video xabar Bildirishnomalarda ham shu preview
  const incoming = { ...vnMsg, id: 'vn3',
    from: { role: 'teacher', id: 't1', name: 'Ustoz' },
    to: { role: 'parent', id: 'p1', name: 'Ona' } };
  // Enc kontakt preview ham aynan 'Video xabar' (meta ochiq)
  const encStats = chatContactStats(contacts,
    [{ ...vnMsg, enc: { v: 1 }, text: '' }], { role: 'parent', id: 'p1' });
  assert.equal(encStats[0].lastText, 'Video xabar');
  assert.equal(encStats[0].lastMessage.file.type, 'video/webm');
  assert.deepEqual(encStats[0].lastMessage.videoNote,
    { duration: 12.3, shape: 'rect' });
  const notifs = parentChatNotifications(centerWith([incoming]),
    { id: 'p1', fullName: 'Ona' });
  assert.equal(notifs.length, 1);
  assert.equal(notifs[0].message, 'Video xabar');
});

test('videoNote: validateFile va server forward meta ni saqlaydi', () => {
  const f = chatValidateFile({ ...videoFile,
    videoNote: { duration: 7, shape: 'square' } });
  assert.deepEqual(f.videoNote, { duration: 7, shape: 'square' });
  const list = [JSON.parse(JSON.stringify(vnMsg))];
  const r = chatBuildForward(list, ['vn1'],
    { role: 'parent', id: 'p1', name: 'Ona' },
    { role: 'teacher', id: 't1', name: 'Ustoz' }, 'c1', {});
  assert.equal(r.error, undefined);
  assert.deepEqual(r.messages[0].videoNote, { duration: 12.3, shape: 'rect' });
  assert.deepEqual(r.messages[0].file.videoNote, r.messages[0].videoNote);
  assert.equal(r.messages[0].asDocument, false);
  assert.equal(r.messages[0].albumId, null);
});

test('poster: plaintext poster serverda saqlanmaydi/qaytmaydi (faqat E2EE payload)', () => {
  const poster = 'data:image/jpeg;base64,Zmlyc3QtZnJhbWU=';
  // videoNote meta ortiqcha poster maydonini tashlaydi.
  assert.deepEqual(
    chatVideoNoteMeta({ duration: 5, shape: 'circle', poster }, videoFile),
    { duration: 5, shape: 'circle' });
  // Normalize: message.poster va file.poster chiqib ketadi.
  const m = chatNormalizeVideoNote({
    ...JSON.parse(JSON.stringify(vnMsg)), poster, videoNote: undefined,
    file: { ...videoFile, poster,
      videoNote: { duration: 5, shape: 'circle', poster } }
  });
  assert.equal(m.poster, undefined);
  assert.equal(m.file.poster, undefined);
  assert.deepEqual(m.videoNote, { duration: 5, shape: 'circle' });
  assert.deepEqual(m.file.videoNote, m.videoNote);
  // validateFile poster ni qabul qilmaydi.
  const f = chatValidateFile({ ...videoFile, poster,
    videoNote: { duration: 5, shape: 'circle' } });
  assert.equal(f.poster, undefined);
  // Ro'yxat (chatMessagesOf) ham poster siz qaytadi.
  const out = chatMessagesOf(centerWith([{
    ...JSON.parse(JSON.stringify(vnMsg)), poster,
    file: { ...videoFile, poster }
  }]));
  assert.equal(out[0].poster, undefined);
  assert.equal(out[0].file.poster, undefined);
  assert.ok(!JSON.stringify(out).includes('first-frame'));
});
