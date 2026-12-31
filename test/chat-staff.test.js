// Staff (xodim) chat roli parents panelda (kontaktlar cheklanmagan:
// admin + teacher/student/parent/staff — hammasi o‘z markazi).
// Ishga tushirish: node --test test/chat-staff.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const { CHAT_ROLES, chatSanitizePendingFor, chatForwardedFromMeta,
  chatKeysMap, presenceMapFromRows, applyPresenceToContacts,
  chatContactStats, chatKeysForTargets, chatRegisterKey } = app;
const PUB = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) };

test('staff roli: CHAT_ROLES, pendingFor, forwardedFrom', () => {
  assert.ok(CHAT_ROLES.includes('staff'));
  assert.equal(chatSanitizePendingFor('staff:st1'), 'staff:st1');
  assert.equal(chatSanitizePendingFor('begona:st1'), undefined);
  assert.equal(chatForwardedFromMeta({ role: 'staff', id: 'st1', name: 'Xodim' }).role, 'staff');
});

test('staff kalitlar xaritasida qoladi, begona rol tushadi', () => {
  const keys = chatKeysMap({ keys: {
    'staff:st1': { devices: { deviceStaff1: { publicKey: PUB, updatedAt: '2026-12-31T10:00:00.000Z' } } },
    'begona:x': { devices: { deviceStaff1: { publicKey: PUB } } } } });
  assert.ok(keys['staff:st1']);
  assert.equal(keys['begona:x'], undefined);
  const reg = chatRegisterKey({}, 'staff', 'st1', 'deviceStaff1', PUB);
  const allowed = chatKeysForTargets(reg, [{ role: 'staff', id: 'st1' }], new Set(['staff:st1']));
  assert.equal(allowed['staff:st1'].length, 1);
  const denied = chatKeysForTargets(reg, [{ role: 'staff', id: 'st1' }], new Set());
  assert.deepEqual(denied['staff:st1'], []);
});

test('staff presence va unread statistikasi', () => {
  const now = Date.now();
  const map = presenceMapFromRows([
    { sentby: 'st1', sentbyrole: 'staff', message: 'staff:st1', type: 'presence',
      updatedat: new Date(now - 5000).toISOString() }], now);
  const contacts = applyPresenceToContacts(
    [{ role: 'staff', id: 'st1', name: 'Xodim', avatar: null }], map);
  assert.equal(contacts[0].online, true);
  const stats = chatContactStats(contacts, [
    { id: 'm1', from: { role: 'staff', id: 'st1' }, to: { role: 'parent', id: 'p1' },
      text: 'salom', createdAt: '2026-12-31T10:00:00.000Z', readBy: [] }
  ], { role: 'parent', id: 'p1' }, {});
  assert.equal(stats[0].unread, 1);
});
