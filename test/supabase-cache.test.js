'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeCachedFetch, getCacheStats, _internals } = require('../utils/supabaseCache');

function fakeBackend() {
  let calls = 0;
  const fetchFn = async (url, init) => {
    calls++;
    const method = (init && init.method) || 'GET';
    return new Response(JSON.stringify([{ id: calls, method }]), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-range': '0-0/1' },
    });
  };
  return { fetchFn, calls: () => calls };
}

test('GET keshlanadi, yozuv invalidatsiya qiladi', async () => {
  _internals.clearAll();
  const b = fakeBackend();
  const f = makeCachedFetch(b.fetchFn);
  const u = 'https://x.supabase.co/rest/v1/students?select=*';
  const a = await (await f(u)).json();
  const c = await (await f(u)).json();
  assert.deepStrictEqual(a, c);
  assert.strictEqual(b.calls(), 1);
  await f(u, { method: 'PATCH', body: '{}' });
  const d = await (await f(u)).json();
  assert.notStrictEqual(d[0].id, a[0].id);
  assert.strictEqual(b.calls(), 3);
});

test('telegramsettings keshlanmaydi, faqat coalescing', async () => {
  _internals.clearAll();
  const b = fakeBackend();
  const f = makeCachedFetch(b.fetchFn);
  const u = 'https://x.supabase.co/rest/v1/admincustomers?select=telegramsettings&id=eq.1';
  await Promise.all([f(u), f(u), f(u)]);
  assert.strictEqual(b.calls(), 1); // bir vaqtdagi 3 so'rov = 1 ta
  await f(u);
  assert.strictEqual(b.calls(), 2); // keyingisi yangi — chat kechikmaydi
});

test('admincustomers tor select keshlanadi, sessions keshlanmaydi', async () => {
  _internals.clearAll();
  const b = fakeBackend();
  const f = makeCachedFetch(b.fetchFn);
  const narrow = 'https://x.supabase.co/rest/v1/admincustomers?select=id,email';
  await f(narrow); await f(narrow);
  assert.strictEqual(b.calls(), 1);
  const sess = 'https://x.supabase.co/rest/v1/sessions?select=*';
  await f(sess); await f(sess);
  assert.strictEqual(b.calls(), 3);
  const stats = getCacheStats();
  assert.ok(stats.hits >= 1);
});
