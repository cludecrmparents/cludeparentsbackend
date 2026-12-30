// Xavfsizlik auditi regressiyalari (2026-12-31)
const test = require('node:test');
const assert = require('node:assert');
const { subscriptionBlock, chatChunkAdd } = require('../server');
const journal = require('../utils/journal');

test('ban qilingan markaz ota-onasi kira olmaydi (endDate kelajakda bo‘lsa ham)', () => {
  const now = new Date('2026-12-31T00:00:00Z');
  const banned = { role: 'admin_customer', status: 'blocked',
    subscription: { type: 'monthly', status: 'inactive', endDate: '2027-06-01T00:00:00Z' } };
  assert.ok(subscriptionBlock(banned, now));
  const inactiveSub = { role: 'admin_customer', status: 'inactive',
    subscription: { type: 'monthly', status: 'inactive', endDate: '2027-06-01T00:00:00Z' } };
  assert.ok(subscriptionBlock(inactiveSub, now));
  const active = { role: 'admin_customer', status: 'active',
    subscription: { type: 'monthly', status: 'active', endDate: '2027-06-01T00:00:00Z' } };
  assert.equal(subscriptionBlock(active, now), null);
});

test('chunk: bitta ota-ona 3 tadan ortiq sessiya ocha olmaydi', () => {
  const sessions = new Map();
  const meta = { total: 2, name: 'f.bin', type: 'application/octet-stream' };
  for (let i = 0; i < 3; i++) {
    assert.equal(chatChunkAdd(sessions, 'p1:u' + i, meta, 0, Buffer.from('a')).complete, false);
  }
  assert.equal(chatChunkAdd(sessions, 'p1:u3', meta, 0, Buffer.from('a')).error, 'busy');
  // boshqa ota-ona bloklanmaydi
  assert.equal(chatChunkAdd(sessions, 'p2:u0', meta, 0, Buffer.from('a')).complete, false);
});

test('jurnal linki javascript: bo‘lsa ota-onaga chiqmaydi', () => {
  const entries = [{ id: 'e1', groupId: 'g1', date: '2026-12-30',
    homework: { text: 'vazifa', link: 'javascript:alert(1)' }, marks: {} }];
  const view = journal.studentJournalView(entries, 's1', new Set(['g1']), new Map(), '2026-12-31');
  assert.equal(view.homework[0].link, '');
  const ok = [{ id: 'e2', groupId: 'g1', date: '2026-12-30',
    homework: { text: 'v', link: 'https://example.com/hw' }, marks: {} }];
  assert.equal(journal.studentJournalView(ok, 's1', new Set(['g1']), new Map(), '2026-12-31').homework[0].link,
    'https://example.com/hw');
});
