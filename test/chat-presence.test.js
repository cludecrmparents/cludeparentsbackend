// Presence (online/oxirgi marta) + send-file/clientId idempotentlik.
// Umumiy protokol: notifications qatori, deterministik UUID,
// 150 soniya online oynasi. HTTP: tokensiz heartbeat/send-file 401.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'test-secret';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const app = require('../server');
const {
  presenceId, presenceRow, presenceMapFromRows, applyPresenceToContacts,
  PRESENCE_ONLINE_MS, chatClientId, chatFindByClientId
} = app;

test('presence id: sha256 deterministik UUID 8-4-4-4-12', () => {
  const hex = crypto.createHash('sha256')
    .update('presence|center1|parent|p1').digest('hex');
  const expected = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20, 32)].join('-');
  assert.equal(presenceId('center1', 'parent', 'p1'), expected);
  assert.match(presenceId('center1', 'parent', 'p1'),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  // Markaz/rol/odam o'zgarsa id ham o'zgaradi (begona markaz aralashmaydi)
  assert.notEqual(presenceId('center2', 'parent', 'p1'), expected);
  assert.notEqual(presenceId('center1', 'teacher', 'p1'), expected);
  assert.notEqual(presenceId('center1', 'parent', 'p2'), expected);
});

test('presence qatori: protokol maydonlari aniq', () => {
  const now = new Date('2026-12-30T10:00:00.000Z');
  const row = presenceRow('center1', 'parent', 'p1', now);
  assert.deepEqual(row, {
    id: presenceId('center1', 'parent', 'p1'),
    recipientid: 'center1',
    recipientrole: 'presence',
    sentby: 'p1',
    sentbyrole: 'parent',
    title: 'presence',
    message: 'parent:p1',
    type: 'presence',
    isread: true,
    isactive: false,
    createdat: '2026-12-30T10:00:00.000Z',
    updatedat: '2026-12-30T10:00:00.000Z',
    expiresat: '2027-12-30T10:00:00.000Z'
  });
});

test('presence xarita: 30 soniya oynasi, lastSeen, yaroqsiz qatorlar', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const row = (role, id, agoMs) => ({
    type: 'presence', sentbyrole: role, sentby: id,
    message: role + ':' + id,
    updatedat: new Date(now - agoMs).toISOString()
  });
  const map = presenceMapFromRows([
    row('admin', 'center1', 5000),
    row('teacher', 't1', PRESENCE_ONLINE_MS), // aniq chegara — online
    row('student', 's1', PRESENCE_ONLINE_MS + 1), // chegaradan o'tdi — offline
    row('parent', 'p2', 3600 * 1000),
    { type: 'chat_message', sentbyrole: 'parent', sentby: 'p9',
      updatedat: new Date(now).toISOString() }, // presence emas
    { type: 'presence', sentbyrole: 'begona', sentby: 'x',
      message: 'begona:x', updatedat: new Date(now).toISOString() },
    { type: 'presence', sentbyrole: 'parent', sentby: 'p3',
      message: 'parent:p3', updatedat: 'buzilgan' },
    // Bir odamga ikki qator: yangisi olinadi
    row('parent', 'p4', 600 * 1000),
    row('parent', 'p4', 1000)
  ], now);
  assert.equal(map['admin:center1'].online, true);
  assert.equal(map['teacher:t1'].online, true);
  assert.equal(map['student:s1'].online, false);
  assert.equal(map['student:s1'].lastSeen,
    new Date(now - PRESENCE_ONLINE_MS - 1).toISOString());
  assert.equal(map['parent:p2'].online, false);
  assert.equal(map['parent:p4'].online, true);
  assert.equal(map['parent:p9'], undefined);
  assert.equal(map['parent:p3'], undefined);
});

test('kontaktlarga presence: boriga online/lastSeen, yo‘g‘iga false/null', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const map = presenceMapFromRows([{
    type: 'presence', sentbyrole: 'teacher', sentby: 't1',
    message: 'teacher:t1', updatedat: new Date(now - 3000).toISOString()
  }], now);
  const contacts = applyPresenceToContacts([
    { role: 'admin', id: 'center1', name: 'Admin' },
    { role: 'teacher', id: 't1', name: 'Ustoz' },
    { role: 'student', id: 's1', name: 'O‘quvchi' },
    { role: 'parent', id: 'p2', name: 'Ota-ona' }
  ], map);
  assert.deepEqual(contacts.map(c => [c.online, c.lastSeen]), [
    [false, null],
    [true, new Date(now - 3000).toISOString()],
    [false, null],
    [false, null]
  ]);
});

test('clientId: sanitizatsiya va takror topish faqat o‘z xabaridan', () => {
  assert.equal(chatClientId('c:abc12345'), 'c:abc12345');
  assert.equal(chatClientId('  c:abc12345  '), 'c:abc12345');
  assert.equal(chatClientId('qisqa'), null);
  assert.equal(chatClientId('bo‘sh joy bor client'), null);
  assert.equal(chatClientId(12345678), null);
  assert.equal(chatClientId(null), null);
  const list = [
    { id: 'm1', clientId: 'c:aaa11111', from: { role: 'parent', id: 'p1' } },
    { id: 'm2', clientId: 'c:bbb22222', from: { role: 'teacher', id: 't1' } },
    { id: 'm3', from: { role: 'parent', id: 'p1' } }
  ];
  assert.equal(chatFindByClientId(list, 'c:aaa11111', 'parent', 'p1').id, 'm1');
  // Begona yuboruvchining clientId si qaytarilmaydi
  assert.equal(chatFindByClientId(list, 'c:bbb22222', 'parent', 'p1'), null);
  assert.equal(chatFindByClientId(list, 'c:yoq00000', 'parent', 'p1'), null);
  assert.equal(chatFindByClientId(list, null, 'parent', 'p1'), null);
});

test('HTTP: tokensiz heartbeat va send-file 401', async () => {
  const srv = app.listen(0);
  try {
    const base = 'http://127.0.0.1:' + srv.address().port;
    const hb = await fetch(base + '/api/presence/heartbeat', { method: 'POST' });
    assert.equal(hb.status, 401);
    const sf = await fetch(base + '/api/chat/send-file', { method: 'POST' });
    assert.equal(sf.status, 401);
    const msg = await fetch(base + '/api/chat/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toRole: 'admin', toId: 'c1', text: 'salom' })
    });
    assert.equal(msg.status, 401);
  } finally {
    await new Promise(r => srv.close(r));
  }
});

test('presence offline: beacon qatori darhol offline, lastSeen aniq', () => {
  const now = Date.parse('2027-01-02T10:00:00.000Z');
  const row = presenceRow('center1', 'teacher', 't1', new Date(now), true);
  assert.equal(row.message, 'teacher:t1|off:' + now);
  assert.equal(row.updatedat, new Date(now - 151000).toISOString());
  const map = presenceMapFromRows([row], now + 1000);
  assert.equal(map['teacher:t1'].online, false);
  assert.equal(map['teacher:t1'].lastSeen, new Date(now).toISOString());
  assert.equal(PRESENCE_ONLINE_MS, 30000);
});
