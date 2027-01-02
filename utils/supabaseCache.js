'use strict';
// Supabase egress keshi: PostgREST GET javoblari xotirada qisqa TTL bilan
// saqlanadi, yozuv (POST/PATCH/DELETE) shu jadval keshini bekor qiladi.
// Maqsad: butun jadvalni qayta-qayta o'qish (students/teachers/groups/
// payments select *) Supabase egress kvotasini yemasin.
//
// Xavfsizlik qoidalari:
//  - admincustomers.telegramsettings (chat/imtihon/ota-ona JSON) KESHLANMAYDI:
//    faqat bir vaqtda kelgan bir xil so'rovlar birlashtiriladi (coalescing),
//    shuning uchun chat realtime kechikmaydi va read-modify-write buzilmaydi.
//  - sessions/pushsubscriptions/aichats keshlanmaydi (revocation/Luna).
//  - Yozuv boshlanganda generation oshadi: yozuv paytida boshlangan GET
//    eski ma'lumotni keshga yozib qo'ya olmaydi.
//  - SUPABASE_CACHE=off bilan butunlay o'chiriladi.

const TTL_MS = {
  students: 8000,
  teachers: 8000,
  staff: 8000,
  groups: 15000,
  subjects: 60000,
  payments: 8000,
  staffpayments: 8000,
  debts: 8000,
  attendances: 5000,
  studentlessons: 15000,
  notifications: 3000,
  admincustomers: 10000, // faqat telegramsettings siz select uchun
};
const NO_CACHE = new Set(['sessions', 'pushsubscriptions', 'aichats', 'aimessages']);
// Yozuvdan keyin bog'liq jadvallar ham bekor qilinadi.
const INVALIDATES = {
  payments: ['debts', 'students'],
  debts: ['payments'],
  attendances: ['studentlessons'],
  groups: ['studentlessons'],
  staffpayments: ['staff'],
  students: ['debts'],
};
const DEFAULT_TTL_MS = 3000;
const MAX_ENTRIES = 500;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

const enabled = () => !['off', '0', 'false', 'no'].includes(
  String(process.env.SUPABASE_CACHE || '').trim().toLowerCase());
const ttlScale = () => {
  const n = Number(process.env.SUPABASE_CACHE_TTL_SCALE);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

const cache = new Map();       // key -> {at, ttl, status, headers, body, bytes, table}
const inflight = new Map();    // key -> Promise<entry|null>
const generation = new Map();  // table -> int
let totalBytes = 0;
const stats = { hits: 0, misses: 0, coalesced: 0, fetchedBytes: 0, savedBytes: 0, invalidations: 0 };

const genOf = (table) => generation.get(table) || 0;

function invalidateTable(table) {
  generation.set(table, genOf(table) + 1);
  for (const [key, entry] of cache) {
    if (entry.table === table) { totalBytes -= entry.bytes; cache.delete(key); }
  }
  stats.invalidations++;
}
function invalidateForWrite(table) {
  invalidateTable(table);
  for (const rel of INVALIDATES[table] || []) invalidateTable(rel);
}
function clearAll() {
  cache.clear(); totalBytes = 0;
  for (const t of [...generation.keys()]) generation.set(t, genOf(t) + 1);
  stats.invalidations++;
}

function tableOf(url) {
  const m = /\/rest\/v1\/([A-Za-z0-9_]+)/.exec(url.pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

// admincustomers keng select (telegramsettings bilan yoki *) keshlanmaydi.
function ttlFor(table, url) {
  if (!table || NO_CACHE.has(table)) return 0;
  // Presence (online/offline) realtime: kesh 3s kechiktirmasin.
  if (table === 'notifications' &&
      String(url.searchParams.get('type') || '').includes('presence')) return 0;
  if (table === 'admincustomers') {
    const select = url.searchParams.get('select') || '*';
    if (select.includes('*') || select.includes('telegramsettings')) return 0;
    return TTL_MS.admincustomers;
  }
  return TTL_MS[table] != null ? TTL_MS[table] : DEFAULT_TTL_MS;
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === name) return String(headers[k] || '');
  }
  return '';
}

function cacheKey(method, url, headers) {
  return method + ' ' + url.href +
    '|range=' + headerValue(headers, 'range') +
    '|prefer=' + headerValue(headers, 'prefer') +
    '|accept=' + headerValue(headers, 'accept');
}

function storeEntry(key, entry) {
  if (entry.bytes > MAX_ENTRY_BYTES) return;
  const old = cache.get(key);
  if (old) totalBytes -= old.bytes;
  cache.set(key, entry);
  totalBytes += entry.bytes;
  // LRU: Map tartibi kirish tartibi; eng eskilarini chiqarib tashlaymiz.
  while (cache.size > MAX_ENTRIES || totalBytes > MAX_TOTAL_BYTES) {
    const firstKey = cache.keys().next().value;
    if (firstKey === undefined) break;
    totalBytes -= cache.get(firstKey).bytes;
    cache.delete(firstKey);
  }
}

function toResponse(entry, method) {
  const body = (method === 'HEAD' || entry.status === 204 || entry.status === 304)
    ? null : entry.body;
  return new Response(body, { status: entry.status, headers: entry.headers });
}

function makeCachedFetch(realFetch) {
  const baseFetch = realFetch || globalThis.fetch;
  return async function cachedFetch(input, init) {
    if (!enabled()) return baseFetch(input, init);
    let urlStr, method = 'GET', headers;
    try {
      if (typeof input === 'string' || input instanceof URL) {
        urlStr = String(input);
        method = String((init && init.method) || 'GET').toUpperCase();
        headers = init && init.headers;
      } else { // Request obyekti
        urlStr = input.url;
        method = String(input.method || 'GET').toUpperCase();
        headers = input.headers;
      }
      const url = new URL(urlStr);
      if (!url.pathname.includes('/rest/v1/')) return baseFetch(input, init);
      const table = tableOf(url);

      if (method !== 'GET' && method !== 'HEAD') {
        // Yozuv: avval bekor qilamiz (generation oshadi), keyin yuboramiz.
        if (table === 'rpc' || !table) clearAll(); else invalidateForWrite(table);
        return baseFetch(input, init);
      }

      const ttl = Math.round(ttlFor(table, url) * ttlScale());
      const key = cacheKey(method, url, headers);

      if (ttl > 0) {
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < hit.ttl) {
          // LRU yangilash
          cache.delete(key); cache.set(key, hit);
          stats.hits++; stats.savedBytes += hit.bytes;
          return toResponse(hit, method);
        }
        if (hit) { totalBytes -= hit.bytes; cache.delete(key); }
      }

      // Bir vaqtdagi bir xil GET lar bitta so'rovga birlashadi
      // (telegramsettings uchun ham — keshsiz, faqat coalescing).
      const pending = inflight.get(key);
      if (pending) {
        const entry = await pending;
        if (entry) {
          stats.coalesced++; stats.savedBytes += entry.bytes;
          return toResponse(entry, method);
        }
        return baseFetch(input, init);
      }

      stats.misses++;
      const genAtStart = genOf(table);
      const promise = (async () => {
        const res = await baseFetch(input, init);
        const body = await res.text();
        const bytes = Buffer.byteLength(body);
        stats.fetchedBytes += bytes;
        const respHeaders = {};
        res.headers.forEach((v, k) => {
          // content-encoding/length qayta yig'ilgan javobga mos kelmaydi
          if (k !== 'content-encoding' && k !== 'content-length') respHeaders[k] = v;
        });
        const entry = { at: Date.now(), ttl, status: res.status, headers: respHeaders, body, bytes, table };
        if (ttl > 0 && res.status === 200 && genOf(table) === genAtStart) {
          storeEntry(key, entry);
        }
        return entry;
      })();
      inflight.set(key, promise);
      try {
        const entry = await promise;
        return toResponse(entry, method);
      } finally {
        inflight.delete(key);
      }
    } catch (e) {
      // Kesh qatlami hech qachon so'rovni buzmasligi kerak. Lekin so'rov
      // allaqachon yuborilgan bo'lsa (body o'qilgan) qayta yubormaymiz.
      // Yozuvni qayta yubormaymiz (dublikat xavfi); GET ni bir marta qayta urinamiz.
      if (method !== 'GET' && method !== 'HEAD') throw e;
      return baseFetch(input, init);
    }
  };
}

function getCacheStats() {
  const total = stats.hits + stats.coalesced + stats.misses;
  return {
    enabled: enabled(),
    hits: stats.hits,
    coalesced: stats.coalesced,
    misses: stats.misses,
    hitRate: total ? Math.round(((stats.hits + stats.coalesced) / total) * 1000) / 10 : 0,
    fetchedMB: Math.round((stats.fetchedBytes / 1048576) * 100) / 100,
    savedMB: Math.round((stats.savedBytes / 1048576) * 100) / 100,
    entries: cache.size,
    cacheMB: Math.round((totalBytes / 1048576) * 100) / 100,
  };
}

module.exports = { makeCachedFetch, getCacheStats, _internals: { ttlFor, tableOf, clearAll, cache, stats } };
