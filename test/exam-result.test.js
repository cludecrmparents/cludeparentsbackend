// Regression: savolli imtihon yakuniy balli ota-onaga chiqadi,
// boshqa o'quvchi bahosi chiqmaydi, yozma pendingda natija yoq.
const test = require('node:test');
const assert = require('node:assert');
const { studentExams } = require('../server.js');

const center = scores => ({ telegramsettings: { exams: [{
  id: 'e1', groupId: 'g1', teacherId: 't1', name: 'Test imtihon',
  date: '2027-01-01', deadline: '2027-01-03T18:59:00.000Z', maxScore: 6,
  questions: [{ id: 'q1', type: 'choice' }],
  answers: { s1: { q1: { answer: 1, score: 1 } } }, scores
}] } });
const groups = [{ id: 'g1', name: 'TEST Guruh Davomat', subject: '' }];

test('yakuniy ball (6/6) ota-onaga chiqadi', () => {
  const out = studentExams(center({ s1: 6, s2: 3 }), 's1', groups);
  assert.equal(out.length, 1);
  assert.equal(out[0].score, 6);
  assert.equal(out[0].maxScore, 6);
  assert.equal(out[0].percent, 100);
  assert.equal(out[0].groupName, 'TEST Guruh Davomat');
  assert.ok(!JSON.stringify(out).includes('"score":3'));
});

test('yozma tekshirilmagan (ball yoq): natija hali chiqmaydi', () => {
  assert.deepEqual(studentExams(center({}), 's1', groups), []);
});
