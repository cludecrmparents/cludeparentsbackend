// Chat poll write-navbatni band qilmaydi: contacts/messages GET
// faqat o'qiydi (o'qilgan belgilash kerak bo'lgandagina navbat),
// aks holda 3s poll yuborishni orqada qoldirib soatni qotiradi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { chatThreadNeedsReadMark } = require('../server');

const me = { role: 'parent', id: 'p1' };
const other = { role: 'teacher', id: 't1' };
const msg = (over) => ({
  id: 'm1',
  from: { role: 'teacher', id: 't1' },
  to: { role: 'parent', id: 'p1' },
  readBy: [],
  ...(over || {})
});

test('needsReadMark: kelgan o‘qilmagan bo‘lsa true', () => {
  assert.strictEqual(chatThreadNeedsReadMark([msg()], me, other), true);
  assert.strictEqual(chatThreadNeedsReadMark(
    [msg({ readBy: ['parent:p1'] })], me, other), true);
});

test('needsReadMark: o‘qilgan/o‘zimniki/boshqa suhbat bo‘lsa false', () => {
  assert.strictEqual(chatThreadNeedsReadMark(
    [msg({ readBy: ['parent:p1', 'p1'] })], me, other), false);
  assert.strictEqual(chatThreadNeedsReadMark([msg({
    from: { role: 'parent', id: 'p1' },
    to: { role: 'teacher', id: 't1' }
  })], me, other), false);
  assert.strictEqual(chatThreadNeedsReadMark([msg({
    from: { role: 'teacher', id: 'boshqa' }
  })], me, other), false);
  assert.strictEqual(chatThreadNeedsReadMark([], me, other), false);
  assert.strictEqual(chatThreadNeedsReadMark(
    [msg({ deletedFor: ['parent:p1'] })], me, other), false);
});

test('route: contacts poll saveChatMessages chaqirmaydi, messages tez yo‘l bor', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const contacts = src.slice(src.indexOf("app.get('/api/chat/contacts'"),
    src.indexOf("app.get('/api/chat/messages'"));
  assert.ok(!contacts.includes('saveChatMessages'),
    'contacts poll write-navbatga kirmaydi');
  assert.ok(contacts.includes('chatMessagesOf(data.center)'));
  const messages = src.slice(src.indexOf("app.get('/api/chat/messages'"),
    src.indexOf('async function notifyAdminChat'));
  assert.ok(messages.includes('chatThreadNeedsReadMark(snapshot, me, { role, id })'),
    'messages tez yo‘l sharti bor');
  assert.ok(messages.indexOf('chatThreadNeedsReadMark') <
    messages.indexOf('saveChatMessages'),
    'tez yo‘l navbatdan oldin tekshiriladi');
});
