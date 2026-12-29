// ============================================================
// BUILD INFO — /health uchun versiya va ishga tushish vaqti
// Versiya kod fayllarining sha256 hashidan hisoblanadi: qo'lda
// bump qilish shart emas, har bir push avtomatik yangi versiya
// beradi, eski deploy esa eski versiyani ko'rsatib turadi.
// Render va Abasthan bir xil kodda bir xil versiya chiqaradi
// (commit env ishlatilmaydi — u faqat bitta platformada bor,
// ikkinchisida bo'lmasa soxta "farq" chiqib qolardi).
// Hech qanday env/maxfiy qiymat bu yerdan chiqmaydi.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'test', '.git']);

// Jarayon ishga tushgan vaqt (modul yuklangan paytga yaqin, uptime bilan aniqroq)
const STARTED_AT = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();

function collectFiles(dir, base, out) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) collectFiles(path.join(dir, entry.name), base, out);
        } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name === 'package.json')) {
            out.push(path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/'));
        }
    }
    return out;
}

function computeVersion(root) {
    const base = root || ROOT;
    const files = collectFiles(base, base, []).sort();
    const hash = crypto.createHash('sha256');
    for (const rel of files) {
        hash.update(rel);
        hash.update('\0');
        try { hash.update(fs.readFileSync(path.join(base, rel))); } catch (e) { /* o'qib bo'lmasa o'tkazib yuboriladi */ }
        hash.update('\0');
    }
    return 'v-' + hash.digest('hex').slice(0, 12);
}

// Bir marta, startupda hisoblanadi — har /health so'rovida emas.
let cachedVersion = null;
try { cachedVersion = computeVersion(); } catch (e) { cachedVersion = 'v-unknown'; }

function getBuildInfo() {
    return { version: cachedVersion, startedAt: STARTED_AT };
}

module.exports = { getBuildInfo, computeVersion };
