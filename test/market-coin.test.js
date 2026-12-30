// Market xaridlari + Tanga tarixi: faqat shu farzandniki chiqadi,
// boshqa o'quvchi yozuvlari javobga umuman kirmaydi.
const test = require('node:test');
const assert = require('node:assert');
const { studentMarketPurchases, studentCoinHistory } = require('../server');

const center = { telegramsettings: {
  marketPurchases: [
    { id: 'p1', productId: 'x1', productName: 'Daftar', image: 'https://cdn.example/daftar.jpg',
      price: 10, quantity: 8, total: 80, studentId: 's1', studentName: 'Farzand Bir',
      balanceAfter: 120, createdAt: '2026-12-29T10:00:00.000Z' },
    { id: 'p2', productId: 'x2', productName: 'Begona mahsulot', image: 'javascript:alert(1)',
      price: 5, quantity: 1, total: 5, studentId: 's2', studentName: 'Begona Bola',
      balanceAfter: 0, createdAt: '2026-12-30T10:00:00.000Z' },
    { id: 'p3', productId: 'x3', productName: 'Ruchka', image: '',
      price: 15, quantity: 1, studentId: 's1', studentName: 'Farzand Bir',
      createdAt: '2026-12-30T09:00:00.000Z' }
  ],
  coinHistory: [
    { id: 'h1', teacherId: 't1', teacherName: 'Ustoz A', studentId: 's1', studentName: 'Farzand Bir',
      amount: 50, balance: 200, reason: 'Uy vazifasi', createdAt: '2026-12-28T10:00:00.000Z' },
    { id: 'h2', teacherId: '', teacherName: '', studentId: 's1', studentName: 'Farzand Bir',
      amount: -80, balance: 120, reason: 'Market: Daftar', source: 'market', purchaseId: 'p1',
      createdAt: '2026-12-29T10:00:00.000Z' },
    { id: 'h3', teacherId: 't1', teacherName: 'Ustoz A', studentId: 's2', studentName: 'Begona Bola',
      amount: 999, balance: 999, reason: 'Begona sabab', createdAt: '2026-12-30T10:00:00.000Z' }
  ]
} };

test('studentMarketPurchases faqat shu o‘quvchi xaridini beradi, yangisi birinchi', () => {
  const out = studentMarketPurchases(center, 's1');
  assert.deepEqual(out.map(p => p.id), ['p3', 'p1']);
  assert.equal(JSON.stringify(out).includes('Begona'), false);
  assert.equal(JSON.stringify(out).includes('studentName'), false);
  assert.equal(out[1].quantity, 8);
  assert.equal(out[1].total, 80);
  assert.equal(out[1].balanceAfter, 120);
  // total yo'q bo'lsa narx × miqdor; balanceAfter yo'q bo'lsa null
  assert.equal(out[0].total, 15);
  assert.equal(out[0].balanceAfter, null);
  assert.equal(out[0].image, null);
});

test('studentCoinHistory faqat shu o‘quvchi tarixini beradi, ishorali summa', () => {
  const out = studentCoinHistory(center, 's1');
  assert.deepEqual(out.map(h => h.id), ['h2', 'h1']);
  assert.equal(out[0].amount, -80);
  assert.equal(out[0].source, 'market');
  assert.equal(out[1].amount, 50);
  assert.equal(out[1].teacherName, 'Ustoz A');
  assert.equal(JSON.stringify(out).includes('Begona'), false);
  assert.equal(JSON.stringify(out).includes('999'), false);
});

test('buzilgan/bo‘sh markazda bo‘sh ro‘yxat, string JSON ham o‘qiladi', () => {
  assert.deepEqual(studentMarketPurchases(null, 's1'), []);
  assert.deepEqual(studentCoinHistory(null, 's1'), []);
  assert.deepEqual(studentMarketPurchases({ telegramsettings: 'buzilgan' }, 's1'), []);
  const asString = { telegramsettings: JSON.stringify(center.telegramsettings) };
  assert.equal(studentMarketPurchases(asString, 's1').length, 2);
  assert.equal(studentCoinHistory(asString, 's2').length, 1);
});

test('ro‘yxatlar 200 tadan oshmaydi', () => {
  const many = { telegramsettings: {
    marketPurchases: Array.from({ length: 250 }, (_, i) => ({
      id: 'p' + i, productName: 'M' + i, price: 1, quantity: 1, total: 1,
      studentId: 's1', balanceAfter: 0,
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()
    })),
    coinHistory: Array.from({ length: 250 }, (_, i) => ({
      id: 'h' + i, amount: 1, balance: i, reason: 'r', studentId: 's1',
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()
    }))
  } };
  const purchases = studentMarketPurchases(many, 's1');
  const history = studentCoinHistory(many, 's1');
  assert.equal(purchases.length, 200);
  assert.equal(history.length, 200);
  assert.equal(purchases[0].id, 'p249'); // eng yangisi birinchi
  assert.equal(history[0].id, 'h249');
});
