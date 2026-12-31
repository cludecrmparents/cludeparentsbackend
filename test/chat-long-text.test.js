// Uzun chat matni: 5k/20k belgi (lotin, kirill, emoji) E2EE
// base64 hajmi limitlarga sig'ishi, sanitize/edit qabul qilishi,
// JSON body limiti (1mb) 20k xabarni 413 qilmasligi, haddan
// uzunida aniq 413 xabar. Real foydalanuvchi ma'lumoti yo'q.
// Ishga tushirish: node --test test/chat-long-text.test.js
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'test-key';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');
const {
  chatSanitizeEnc, chatEncTooLong, chatApplyEdit,
  CHAT_ENC_CT_MAX, CHAT_TEXT_MAX, CHAT_TOO_LONG
} = app;

const PUB = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) };
const encWithCt = (ct) => ({
  v: 1, alg: 'ECDH-P256+HKDF-SHA256+AES-GCM-256', eph: { ...PUB },
  iv: 'aXYxMjM0NTY3ODkw', ct,
  wrap: { device1234: { iv: 'aXYxMjM0NTY3ODkw', ct: 'd3JhcHBlZA==' } },
  senderDevice: 'device1234'
});
// Frontend payloadi {text,file:null} shifrlanadi: ct = base64(
// utf8(payload) + GCM tag 16). Shu hajmni simulyatsiya qilamiz.
function simulatedCt(text) {
  const payload = Buffer.from(JSON.stringify({ text, file: null }), 'utf8');
  return Buffer.alloc(payload.length + 16, 7).toString('base64');
}

for (const [label, ch] of [['lotin', 'a'], ['kirill', 'ж'], ['emoji', '😀']]) {
  for (const n of [5000, 20000]) {
    test(`uzun matn ${label} ${n} belgi: enc sig'adi va qabul qilinadi`, () => {
      const ct = simulatedCt(ch.repeat(n));
      assert.ok(ct.length <= CHAT_ENC_CT_MAX,
        `ct ${ct.length} > ${CHAT_ENC_CT_MAX}`);
      assert.strictEqual(chatEncTooLong(encWithCt(ct)), false);
      const out = chatSanitizeEnc(encWithCt(ct));
      assert.ok(out, 'sanitize rad etdi');
      assert.strictEqual(out.ct.length, ct.length);
      // JSON body (wrap bilan) 1mb limitdan kichik
      const body = JSON.stringify({ toRole: 'teacher', toId: 't1', text: '',
        enc: encWithCt(ct), clientId: 'c:test:1' });
      assert.ok(Buffer.byteLength(body) < 1024 * 1024);
    });
  }
}

test('haddan uzun enc: sanitize null, chatEncTooLong true', () => {
  const ct = 'A'.repeat(CHAT_ENC_CT_MAX + 4);
  assert.strictEqual(chatSanitizeEnc(encWithCt(ct)), null);
  assert.strictEqual(chatEncTooLong(encWithCt(ct)), true);
  assert.strictEqual(chatEncTooLong(null), false);
});

test('edit: 20k enc qabul, haddan uzun too_long, plaintext 20k kesilmaydi', () => {
  const base = () => ({
    id: 'm1', centerId: 'c1', text: 'eski', file: null,
    from: { role: 'parent', id: 'p1' }, to: { role: 'teacher', id: 't1' }
  });
  let list = [base()];
  let r = chatApplyEdit(list, 'm1', 'p1', 'c1', null, null,
    encWithCt(simulatedCt('ж'.repeat(20000))));
  assert.ok(!r.error, JSON.stringify(r));
  list = [base()];
  r = chatApplyEdit(list, 'm1', 'p1', 'c1', null, null,
    encWithCt('A'.repeat(CHAT_ENC_CT_MAX + 4)));
  assert.strictEqual(r.error, 'too_long');
  list = [base()];
  r = chatApplyEdit(list, 'm1', 'p1', 'c1', 'a'.repeat(20000), null, null);
  assert.ok(!r.error);
  assert.strictEqual(r.message.text.length, CHAT_TEXT_MAX);
});

test('integration: 20k enc body 413 emas (401), >1mb aniq 413 JSON', async (t) => {
  const srv = app.listen(0);
  t.after(() => srv.close());
  await new Promise(r => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/chat/messages`;
  const body20k = JSON.stringify({ toRole: 'teacher', toId: 't1', text: '',
    enc: encWithCt(simulatedCt('😀'.repeat(20000))), clientId: 'c:test:2' });
  let res = await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: body20k });
  assert.strictEqual(res.status, 401, 'authsiz 401 kutilgan, 413 emas');
  const big = JSON.stringify({ toRole: 'teacher', toId: 't1',
    text: 'a'.repeat(1100 * 1024) });
  res = await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: big });
  assert.strictEqual(res.status, 413);
  const j = await res.json();
  assert.strictEqual(j.success, false);
  assert.strictEqual(j.message, CHAT_TOO_LONG);
});
