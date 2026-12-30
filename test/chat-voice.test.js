const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const {
  chatVoiceMeta, chatVoicePreview, chatVoiceDurationLabel,
  chatMessagesOf, chatContactStats, chatApplyDelete, poolDecryptKey
} = require('../server');

const peaks = Array.from({ length: 48 }, (_, i) => (i * 7) % 101);
const audioFile = { url: 'https://r2.example/chat/' + 'a'.repeat(64) + '.webm', name: 'ovozli-xabar.webm', type: 'audio/webm', size: 12345 };

test('voice meta: duration/peaks sanitizatsiyasi, transcript mijozdan olinmaydi', () => {
  const v = chatVoiceMeta({ duration: 4.26, peaks, transcript: 'soxta' }, audioFile, false);
  assert.equal(v.duration, 4.3);
  assert.equal(v.peaks.length, 48);
  assert.equal(v.transcript, undefined);
  const stored = chatVoiceMeta({ duration: 4, peaks, transcript: '  Salom  ' }, audioFile, true);
  assert.equal(stored.transcript, 'Salom');
});

test('voice meta: noto‘g‘ri qiymatlar rad etiladi', () => {
  assert.equal(chatVoiceMeta({ duration: 0.1, peaks }, audioFile), null);
  assert.equal(chatVoiceMeta({ duration: 301, peaks }, audioFile), null);
  assert.equal(chatVoiceMeta({ duration: 'x', peaks }, audioFile), null);
  assert.equal(chatVoiceMeta({ duration: 4, peaks: [1, 2] }, audioFile), null);
  assert.equal(chatVoiceMeta({ duration: 4, peaks }, { ...audioFile, type: 'image/png' }), null);
  assert.equal(chatVoiceMeta(null, audioFile), null);
  // peaks chegaradan chiqsa clamp bo'ladi
  const v = chatVoiceMeta({ duration: 4, peaks: peaks.map(() => 999) }, audioFile);
  assert.ok(v.peaks.every(x => x === 100));
});

test('voice preview: 🎤 Ovozli xabar (0:04)', () => {
  assert.equal(chatVoiceDurationLabel(4), '0:04');
  assert.equal(chatVoiceDurationLabel(65), '1:05');
  assert.equal(chatVoiceDurationLabel(300), '5:00');
  assert.equal(
    chatVoicePreview({ file: audioFile, voice: { duration: 4, peaks } }),
    '🎤 Ovozli xabar (0:04)');
  assert.equal(chatVoicePreview({ file: audioFile }), null);
});

function centerWith(messages) {
  return { id: 'c1', telegramsettings: { chat: { messages } } };
}
const voiceMsg = {
  id: 'v1', centerId: 'c1',
  from: { role: 'parent', id: 'p1', name: 'Ona' },
  to: { role: 'admin', id: 'c1', name: 'Admin' },
  text: '', file: audioFile, voice: { duration: 4, peaks },
  createdAt: '2026-12-30T10:00:00.000Z', readBy: []
};

test('voice: chatMessagesOf normalizatsiya qiladi, buzilgan voice tushadi', () => {
  const out = chatMessagesOf(centerWith([
    voiceMsg,
    { ...voiceMsg, id: 'v2', voice: { duration: 9999, peaks } }
  ]));
  assert.equal(out[0].voice.duration, 4);
  assert.equal(out[0].albumId, null);
  assert.equal(out[1].voice, undefined);
});

test('voice: kontakt preview va lastMessage.voice', () => {
  const contacts = [{ role: 'admin', id: 'c1', name: 'Admin' }];
  const stats = chatContactStats(contacts, [voiceMsg], { role: 'parent', id: 'p1' });
  assert.equal(stats[0].lastText, '🎤 Ovozli xabar (0:04)');
  assert.equal(stats[0].lastMessage.voice.duration, 4);
});

test('voice: select-delete ikkala rejimda ham ishlaydi', () => {
  const list1 = [JSON.parse(JSON.stringify(voiceMsg))];
  const r1 = chatApplyDelete(list1, ['v1'], 'p1', 'c1', false);
  assert.deepEqual(r1.deleted, ['v1']);
  assert.equal(list1.length, 1); // suhbatdoshda qoladi
  assert.ok(list1[0].deletedFor.includes('parent:p1'));

  const list2 = [JSON.parse(JSON.stringify(voiceMsg))];
  const r2 = chatApplyDelete(list2, ['v1'], 'p1', 'c1', true);
  assert.deepEqual(r2.deleted, ['v1']);
  assert.equal(list2.length, 0);
  assert.equal(r2.removed[0].voice.duration, 4);
});

test('pool decrypt: Luna pool sxemasi (SUPABASE_SECRET_KEY hosilasi) roundtrip', () => {
  const secret = 'test-supabase-secret';
  const key = crypto.createHash('sha256').update('clude-luna-pool-v1:' + secret).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = cipher.update('gsk_test_key', 'utf8', 'hex') + cipher.final('hex');
  const packed = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc}`;
  assert.equal(poolDecryptKey(packed, secret), 'gsk_test_key');
  assert.equal(poolDecryptKey(packed, 'boshqa-secret'), null);
  assert.equal(poolDecryptKey('buzilgan', secret), null);
  assert.equal(poolDecryptKey(packed, ''), null);
});

test('transcribe route mavjud (404 emas; envsiz 503)', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/chat/messages/transcribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'v1' })
    });
    assert.notEqual(r.status, 404);
  } finally { srv.close(); }
});
