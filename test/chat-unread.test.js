// Sidebar/menyu Chat badge'i: yengil GET /api/chat/unread —
// faqat o'qilmagan soni, kontaktlar/presence tortilmaydi.
// HTTP: tokensiz 401. Hisob qoidasi chatContactStats bilan bir xil.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'test-secret';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const app = require('../server');
const { chatUnreadCount, chatContactStats } = app;

const me = { role: 'parent', id: 'p1' };
const msg = (id, from, to, extra) => ({
  id, from, to, text: 'salom', createdAt: '2027-01-02T10:00:00.000Z',
  readBy: [], ...(extra || {})
});

test('unread hisobi: faqat menga kelgan o\'qilmaganlar', () => {
  const messages = [
    msg('1', { role: 'teacher', id: 't1' }, me),
    msg('2', { role: 'admin', id: 'c1' }, me),
    // O'qilgan (ikkala readBy shakli ham)
    msg('3', { role: 'teacher', id: 't1' }, me, { readBy: ['parent:p1'] }),
    msg('4', { role: 'teacher', id: 't1' }, me, { readBy: ['p1'] }),
    // O'zim yuborgan va boshqaga ketgan kirmaydi
    msg('5', me, { role: 'teacher', id: 't1' }),
    msg('6', { role: 'teacher', id: 't1' }, { role: 'parent', id: 'p2' }),
    // Tizim xabari va o'zi uchun o'chirilgan kirmaydi
    msg('7', { role: 'teacher', id: 't1' }, me,
      { type: 'system', system: { kind: 'disappearing', seconds: 60 } }),
    msg('8', { role: 'teacher', id: 't1' }, me, { deletedFor: ['parent:p1'] }),
    // Buzilgan yozuvlar hisobni buzmaydi
    null, {}, { id: '9' }
  ];
  assert.equal(chatUnreadCount(messages, me), 2);
  assert.equal(chatUnreadCount([], me), 0);
  assert.equal(chatUnreadCount(null, me), 0);
});

test('unread hisobi kontaktlar unreadTotal i bilan mos', () => {
  const contacts = [
    { role: 'admin', id: 'c1', name: 'Admin' },
    { role: 'teacher', id: 't1', name: 'Ustoz' },
    { role: 'parent', id: 'p2', name: 'Ota-ona' }
  ];
  const messages = [
    msg('1', { role: 'teacher', id: 't1' }, me),
    msg('2', { role: 'teacher', id: 't1' }, me),
    msg('3', { role: 'admin', id: 'c1' }, me, { readBy: ['parent:p1'] }),
    msg('4', me, { role: 'parent', id: 'p2' }),
    msg('5', { role: 'parent', id: 'p2' }, me,
      { type: 'system', system: { kind: 'disappearing', seconds: 0 } })
  ];
  const stats = chatContactStats(contacts, messages, me, {});
  const total = stats.reduce((s, c) => s + c.unread, 0);
  assert.equal(chatUnreadCount(messages, me), total);
  assert.equal(total, 2);
});

test('o\'chirilgan yuboruvchi badge ni qotirmaydi (kontaktlar ro\'yxatida yo\'q)', () => {
  const messages = [
    msg('1', { role: 'teacher', id: 'gone' }, me),
    msg('2', { role: 'teacher', id: 't1' }, me)
  ];
  const keys = new Set(['teacher:t1', 'admin:c1']);
  assert.equal(chatUnreadCount(messages, me, keys), 1);
  // Kalitlar berilmasa eski xatti-harakat (hammasi sanaladi)
  assert.equal(chatUnreadCount(messages, me), 2);
});

test('route: auth + obuna guard, yengil (presence/preview yo\'q), no-store', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const route = src.slice(src.indexOf("app.get('/api/chat/unread'"),
    src.indexOf("app.get('/api/chat/contacts'"));
  assert.match(route, /requireConfig, auth, subscriptionGuard/);
  assert.match(route, /currentParent\(req, res\)/);
  assert.match(route, /chatUnreadCount\(chatMessagesOf\(data\.center\), chatMe\(parent\), contactKeys\)/);
  assert.doesNotMatch(route, /fetchPresenceMap|chatContactStats/);
  assert.match(route, /Cache-Control', 'no-store'/);
});

test('HTTP: tokensiz /api/chat/unread 401', async () => {
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}/api/chat/unread`);
    assert.equal(r.status, 401);
    const j = await r.json();
    assert.equal(j.success, false);
  } finally {
    server.close();
  }
});
