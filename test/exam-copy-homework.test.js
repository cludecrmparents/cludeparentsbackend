// Regression: imtihon nusxasi bo'lgan uy vazifasi ota-ona Uy
// vazifasi ro'yxatida/sanoqlarida chiqmaydi (Students panelidagi
// utils/exam-list mantiqi bilan bir xil). Haqiqiy uy vazifasi qoladi.
const test = require('node:test');
const assert = require('node:assert');
const { childHomework } = require('../server.js');

const hwQuestions = [
  { id: 'a', type: 'test', text: 'T1', options: ['x', 'y'], correctIndex: 0, points: 50 },
  { id: 'b', type: 'written', text: 'W1', points: 50 }
];
const copyHw = {
  id: 'h1', groupId: 'g1', teacherId: 't1', title: 'Imtihonlar',
  deadline: '2027-01-04', allowEdit: false, questions: hwQuestions,
  createdAt: '2027-01-01T10:00:00Z', updatedAt: '2027-01-01T10:00:00Z'
};
const realHw = {
  id: 'h2', groupId: 'g1', teacherId: 't1', title: 'Mashq',
  deadline: '2027-01-05', allowEdit: true,
  questions: [{ id: 'z', type: 'test', text: 'Uyda yech', options: ['1', '2'], correctIndex: 0, points: 1 }],
  createdAt: '2027-01-01T11:00:00Z', updatedAt: '2027-01-01T11:00:00Z'
};
const examOf = (over) => ({
  id: 'e9', groupId: 'g1', name: 'Imtihonlar', date: '2027-01-03',
  deadline: '2027-01-03T18:59:59.000Z', maxScore: 100,
  questions: [
    { id: 'a', type: 'choice', text: 'T1', options: ['x', 'y'], correctIndex: 0, points: 50 },
    { id: 'b', type: 'essay', text: 'W1', sampleAnswer: '', points: 50 }
  ],
  ...(over || {})
});
const centerWith = (exams, submissions) => ({
  telegramsettings: {
    homework: { assignments: [copyHw, realHw], submissions: submissions || [] },
    exams
  }
});
const groups = [{ id: 'g1', name: 'Guruh', subject: '' }];
const view = (center) => childHomework(center, 's1', groups, groups);

test('convertedFromHomework bog‘langan nusxa ro‘yxat va sanoqlardan chiqadi', () => {
  const out = view(centerWith([examOf({ convertedFromHomework: 'h1' })]));
  assert.deepEqual(out.assignments.map(a => a.id), ['h2']);
  assert.equal(out.pendingCount, 1);
  assert.equal(out.overdueCount, 0);
  assert.equal(out.checkingCount, 0);
});

test('bog‘lanishsiz eski nusxa guruh+sarlavha+savol matni bilan yashiriladi', () => {
  const out = view(centerWith([examOf()]));
  assert.deepEqual(out.assignments.map(a => a.id), ['h2']);
  assert.equal(out.pendingCount, 1);
});

test('imtihonsiz markazda ikkala vazifa ham qoladi', () => {
  const out = view(centerWith([]));
  assert.deepEqual(out.assignments.map(a => a.id).sort(), ['h1', 'h2']);
  assert.equal(out.pendingCount, 2);
});

test('nusxaga topshirilgan javob sanoqni buzmaydi, haqiqiy vazifa holati qoladi', () => {
  const out = view(centerWith([examOf({ convertedFromHomework: 'h1' })], [
    { id: 'sub1', assignmentId: 'h1', studentId: 's1', status: 'submitted',
      answers: {}, autoScore: 50, maxScore: 100, totalScore: null,
      percent: null, grade: null, submittedAt: '2027-01-02T10:00:00Z' },
    { id: 'sub2', assignmentId: 'h2', studentId: 's1', status: 'checked',
      answers: {}, autoScore: 1, maxScore: 1, totalScore: 1,
      percent: 100, grade: 5, submittedAt: '2027-01-02T11:00:00Z' }
  ]));
  assert.deepEqual(out.assignments.map(a => a.id), ['h2']);
  assert.equal(out.assignments[0].status, 'checked');
  assert.equal(out.pendingCount, 0);
  assert.equal(out.checkingCount, 0);
});
