// Reyting: formula barcha panellarda bir xil (utils/ranking).
const test = require('node:test');
const assert = require('node:assert');
const R = require('../utils/ranking');

const student = (over) => ({
  id: 's1', fullname: 'Aliyev Vali', admincustomerid: 'c1',
  status: 'active', totalxp: 0, groupids: ['g1'], ...(over || {})
});
const group = (over) => ({
  id: 'g1', name: 'Ingliz A', admincustomerid: 'c1', students: [], ...(over || {})
});
const centerWith = (settings) => ({ id: 'c1', telegramsettings: settings });
const build = (over) => R.buildRanking({
  center: centerWith({}), centerId: 'c1',
  students: [student()], groups: [group()], attendances: [],
  ...(over || {})
});

test('cheksiz yig\'indi: imtihon + davomat + tanga', () => {
  const out = build({
    center: centerWith({
      exams: [{ id: 'e1', maxScore: 100, scores: { s1: 80 } }],
      coinHistory: [{ studentId: 's1', amount: 100 }]
    }),
    attendances: [
      { studentid: 's1', status: 'keldi', admincustomerid: 'c1' },
      { studentid: 's1', status: 'sababli', admincustomerid: 'c1' }
    ]
  });
  const row = out.center[0];
  // imtihon 80 + davomat 1x10 + tanga 100 = 190 (sababli 0)
  assert.equal(row.score, 190);
  assert.deepEqual(
    [row.breakdown.examPoints, row.breakdown.homeworkPoints,
     row.breakdown.journalPoints, row.breakdown.attendancePoints,
     row.breakdown.coinPoints],
    [80, 0, 0, 10, 100]);
  assert.equal(row.rank, 1);
  assert.deepEqual(row.groupNames, ['Ingliz A']);
  assert.equal(row.breakdown.examPercent, 80);
  assert.equal(row.breakdown.homeworkPercent, null);
  assert.equal(row.breakdown.journalAvg, null);
  assert.equal(row.breakdown.attendancePercent, 100);
  assert.equal(row.breakdown.attendanceCount, 2);
  assert.equal(row.breakdown.presentCount, 1);
  assert.equal(out.groups[0].rows[0].studentId, 's1');
});

test('to‘liq formula: imtihon/uy vazifasi/jurnal/davomat/tanga', () => {
  const out = build({
    center: centerWith({
      exams: [
        { id: 'e1', maxScore: 50, scores: { s1: 40 } },   // 80
        { id: 'e2', maxScore: 10, scores: { s1: 10 } },   // 100
        { id: 'e3', maxScore: 0, scores: { s1: 5 } }      // hisobga olinmaydi
      ],
      homework: { submissions: [
        { studentId: 's1', percent: 60 },
        { studentId: 's1', percent: null },               // tekshirilmagan
        { studentId: 's1', percent: 100 },
        { studentId: 'boshqa', percent: 0 }
      ] },
      journal: [
        { id: 'j1', groupId: 'g1', marks: { s1: { grade: 5 } } },
        { id: 'j2', groupId: 'g1', marks: { s1: { grade: 4 } } },
        { id: 'j3', groupId: 'g1', marks: { s1: { grade: 9 } } } // yaroqsiz
      ],
      coinHistory: [{ studentId: 's1', amount: 250 }]
    }),
    attendances: [
      { studentid: 's1', status: 'present', admincustomerid: 'c1' },
      { studentid: 's1', status: 'kechikdi', admincustomerid: 'c1' },
      { studentid: 's1', status: 'kelmadi', admincustomerid: 'c1' },
      { studentid: 's1', status: 'excused', admincustomerid: 'c1' },
      { studentid: 's1', status: 'absent_reason', admincustomerid: 'c1' }
    ]
  });
  const b = out.center[0].breakdown;
  assert.equal(b.examPercent, 90);
  assert.equal(b.examCount, 2);
  assert.equal(b.homeworkPercent, 80);
  assert.equal(b.homeworkCount, 2);
  assert.equal(b.journalAvg, 4.5);
  assert.equal(b.journalCount, 2);
  assert.equal(b.attendancePercent, 66.7);
  assert.equal(b.attendanceCount, 5);
  assert.equal(b.presentCount, 2);
  assert.equal(b.coinEarned, 250);
  // imtihon 80+100 + uy vazifasi 60+100 + jurnal (5+4)x10
  // + davomat 2x10 + tanga 250 = 700
  assert.deepEqual(
    [b.examPoints, b.homeworkPoints, b.journalPoints,
     b.attendancePoints, b.coinPoints],
    [180, 160, 90, 20, 250]);
  assert.equal(out.center[0].score, 700);
});

test('tanga: sarflash reytingni pasaytirmaydi, tarixsiz balans olinadi', () => {
  const spent = build({
    students: [student({ totalxp: 30 })],
    center: centerWith({ coinHistory: [
      { studentId: 's1', amount: 200 },
      { studentId: 's1', amount: -170 } // Market xaridi
    ] })
  }).center[0];
  assert.equal(spent.breakdown.coinEarned, 200);
  assert.equal(spent.breakdown.coinBalance, 30);
  assert.equal(spent.score, 200); // faqat topilgan tanga

  const noHistory = build({ students: [student({ totalxp: 125 })] }).center[0];
  assert.equal(noHistory.breakdown.coinEarned, 125);
  assert.equal(noHistory.score, 125);

  const big = build({ students: [student({ totalxp: 5000 })] }).center[0];
  assert.equal(big.score, 5000); // chegara yo'q

  const fresh = build({}).center[0];
  assert.equal(fresh.score, 0);
  assert.equal(fresh.breakdown.coinEarned, 0);
});

test('boshqa markaz va faol bo‘lmagan o‘quvchi kirmaydi, maxfiy maydon yo‘q', () => {
  const out = build({
    students: [
      student({ phone: '+998901234567', email: 'a@b.c', password: 'x' }),
      student({ id: 's2', fullname: 'Begona', admincustomerid: 'c2' }),
      student({ id: 's3', fullname: 'Faol emas', status: 'inactive' }),
      student({ id: 's4', fullname: 'O‘chirilgan', status: 'deleted' }),
      student({ id: 's5', fullname: 'Holatsiz', status: undefined })
    ],
    groups: [group(), group({ id: 'g2', name: 'Begona guruh', admincustomerid: 'c2' })],
    attendances: [
      { studentid: 's1', status: 'kelmadi', admincustomerid: 'c2' } // begona yozuv
    ]
  });
  assert.deepEqual(out.center.map(r => r.studentId).sort(), ['s1', 's5']);
  assert.deepEqual(out.groups.map(g => g.id), ['g1']);
  assert.equal(out.center.find(r => r.studentId === 's1').breakdown.attendancePercent, null);
  const json = JSON.stringify(out);
  assert.ok(!json.includes('+998901234567'));
  assert.ok(!json.includes('a@b.c'));
  assert.ok(!json.includes('password'));
});

test('teng ballda tartib: imtihon, davomat, ism; guruh o‘rni alohida', () => {
  const mk = (id, name, groups) => student({ id, fullname: name, groupids: groups });
  const out = build({
    students: [mk('s1', 'Zafar', ['g1']), mk('s2', 'Anvar', ['g1']), mk('s3', 'Bek', [])],
    center: centerWith({
      exams: [{ id: 'e1', maxScore: 100, scores: { s1: 50, s2: 100, s3: 100 } }],
      coinHistory: [
        { studentId: 's1', amount: 50 }, { studentId: 's2', amount: 0 },
        { studentId: 's3', amount: 0 }
      ]
    })
  });
  // Hammasi 100 ball; imtihon balli yuqori (100) oldinda,
  // tengda ism bo'yicha Anvar oldin.
  assert.deepEqual(out.center.map(r => [r.rank, r.studentId, r.score]),
    [[1, 's2', 100], [2, 's3', 100], [3, 's1', 100]]);
  assert.deepEqual(out.groups[0].rows.map(r => [r.rank, r.studentId]),
    [[1, 's2'], [2, 's1']]);
  assert.deepEqual(out.center[1].groupNames, []);
});

test('guruh a’zoligi group.students orqali ham topiladi', () => {
  const out = build({
    students: [student({ groupids: [] })],
    groups: [group({ students: ['s1'] })]
  });
  assert.equal(out.groups[0].rows.length, 1);
  assert.deepEqual(out.center[0].groupNames, ['Ingliz A']);
  assert.equal(R.isGroupMember({ id: 'x', groupIds: ['g9'] }, { id: 'g9' }), true);
  assert.equal(R.attStatusOf({ status: 'Kechikdi' }), 'present');
  assert.equal(R.attStatusOf({ status: 'noma’lum' }), null);
});

test('endpoint: tokensiz 401 (ikkala yo‘l ham)', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'test-key';
  delete require.cache[require.resolve('../server')];
  const app = require('../server');
  const srv = app.listen(0);
  try {
    for (const path of ['/api/parent/ranking', '/api/parents/ranking?childId=s1']) {
      const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`);
      assert.equal(r.status, 401, path);
      const j = await r.json();
      assert.equal(j.success, false);
    }
  } finally { srv.close(); }
});
