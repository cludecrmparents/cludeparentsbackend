const test = require('node:test');
const assert = require('node:assert');
const H = require('../utils/homework');

const assignment = (over) => ({
  id: 'a1', groupId: 'g1', teacherId: 't1', title: '5-mashq',
  description: 'Bajarib keling', deadline: '2026-12-31', allowEdit: true,
  questions: [
    { id: 'q1', type: 'test', text: '2+2?', options: ['3', '4', '5'], correctIndex: 1, points: 2 },
    { id: 'q2', type: 'short', text: 'Poytaxt?', options: [], correctText: 'Toshkent', points: 3 },
    { id: 'q3', type: 'written', text: 'Insho', options: [], points: 5 }
  ],
  createdAt: '2026-12-30T09:00:00Z', updatedAt: '2026-12-30T09:00:00Z',
  ...(over || {})
});
const centerWith = (store) => ({ telegramsettings: { homework: store } });

test('homeworkOf: buzilgan shakl bo‘sh do‘kon, yaroqsiz yozuvlar tashlanadi', () => {
  assert.deepEqual(H.homeworkOf(null), { assignments: [], submissions: [] });
  assert.deepEqual(H.homeworkOf({ telegramsettings: 'buzilgan' }), { assignments: [], submissions: [] });
  const store = H.homeworkOf(centerWith({
    assignments: [assignment(), { title: 'idsiz' }, null],
    submissions: [{ id: 's1', assignmentId: 'a1', studentId: 'st1' }, { id: 's2' }]
  }));
  assert.equal(store.assignments.length, 1);
  assert.equal(store.submissions.length, 1);
  // JSON string shakli ham o‘qiladi
  const asString = H.homeworkOf({ telegramsettings: JSON.stringify({ homework: { assignments: [assignment()], submissions: [] } }) });
  assert.equal(asString.assignments.length, 1);
});

test('autoCheck: test + short avto, written tekshirishga qoladi', () => {
  const r = H.autoCheck(assignment(), {
    q1: { choice: 1, text: '' },
    q2: { choice: null, text: '  toshkent  ' },
    q3: { choice: null, text: 'Mening inshom' }
  });
  assert.equal(r.autoScore, 5);
  assert.equal(r.maxScore, 10);
  assert.equal(r.pendingCount, 1);
  assert.equal(r.perQuestion.q1.correct, true);
  assert.equal(r.perQuestion.q2.correct, true);
  assert.equal(r.perQuestion.q3.earned, null);
});

test('autoCheck: noto‘g‘ri/bo‘sh javob 0 ball, variant chegarasi tekshiriladi', () => {
  const r = H.autoCheck(assignment(), { q1: { choice: 0 }, q2: { text: 'Samarqand' }, q3: { text: '' } });
  assert.equal(r.autoScore, 0);
  assert.equal(r.perQuestion.q1.correct, false);
  assert.equal(r.perQuestion.q2.correct, false);
  assert.ok(H.autoCheck(assignment(), { q1: { choice: 9 } }).error);
  assert.ok(H.autoCheck(assignment(), { q1: { choice: 1.5 } }).error);
  // Javob umuman berilmasa ham yiqilmaydi
  const empty = H.autoCheck(assignment(), null);
  assert.equal(empty.autoScore, 0);
  assert.equal(empty.answers.q1.choice, null);
});

test('autoCheck: short correctText bo‘lmasa o‘qituvchi tekshiradi', () => {
  const a = assignment({
    questions: [
      { id: 'q1', type: 'short', text: 'Fikringiz?', correctText: '   ', points: 4 },
      { id: 'q2', type: 'short', text: 'So‘z?', correctText: 'Kitob', points: 1 }
    ]
  });
  const r = H.autoCheck(a, { q1: { text: 'erkin javob' }, q2: { text: 'KITOB' } });
  assert.equal(r.pendingCount, 1);
  assert.equal(r.autoScore, 1);
  assert.equal(H.needsManual(a.questions[0]), true);
  assert.equal(H.needsManual(a.questions[1]), false);
});

test('autoCheck: massiv shaklidagi javoblar ham qabul qilinadi', () => {
  const r = H.autoCheck(assignment(), [
    { questionId: 'q1', choice: 1 },
    { questionId: 'q2', text: 'Toshkent' },
    { questionId: 'q3', text: 'insho' }
  ]);
  assert.equal(r.autoScore, 5);
});

test('baho chegaralari: 85/70/50', () => {
  assert.equal(H.gradeFromPercent(100), 5);
  assert.equal(H.gradeFromPercent(85), 5);
  assert.equal(H.gradeFromPercent(84.9), 4);
  assert.equal(H.gradeFromPercent(70), 4);
  assert.equal(H.gradeFromPercent(69.9), 3);
  assert.equal(H.gradeFromPercent(50), 3);
  assert.equal(H.gradeFromPercent(49.9), 2);
  assert.equal(H.gradeFromPercent(0), 2);
  assert.equal(H.gradeFromPercent(null), null);
});

test('buildSubmission: yozma bo‘lsa totalScore null, bo‘lmasa checked + baho', () => {
  const a = assignment();
  const checked = H.autoCheck(a, { q1: { choice: 1 }, q2: { text: 'Toshkent' }, q3: { text: 'x' } });
  const sub = H.buildSubmission({
    assignment: a, studentId: 'st1', checked, existing: null,
    nowIso: '2026-12-31T10:00:00Z', id: 'sub1'
  });
  assert.equal(sub.status, 'submitted');
  assert.equal(sub.totalScore, null);
  assert.equal(sub.percent, null);
  assert.equal(sub.grade, null);
  assert.equal(sub.autoScore, 5);
  assert.equal(sub.checkedAt, null);

  const autoOnly = assignment({ questions: a.questions.slice(0, 2) });
  const c2 = H.autoCheck(autoOnly, { q1: { choice: 1 }, q2: { text: 'xato' } });
  const sub2 = H.buildSubmission({
    assignment: autoOnly, studentId: 'st1', checked: c2, existing: null,
    nowIso: '2026-12-31T10:00:00Z', id: 'sub2'
  });
  assert.equal(sub2.status, 'checked');
  assert.equal(sub2.totalScore, 2);
  assert.equal(sub2.percent, 40);
  assert.equal(sub2.grade, 2);
  assert.equal(sub2.checkedBy, 'auto');
});

test('buildSubmission: tahrirda o‘qituvchi bahosi bekor bo‘ladi, id saqlanadi', () => {
  const a = assignment();
  const existing = {
    id: 'sub1', status: 'checked', writtenGrades: { q3: { points: 5, comment: 'Zo‘r' } },
    feedback: 'Yaxshi', totalScore: 10, grade: 5
  };
  const checked = H.autoCheck(a, { q1: { choice: 0 }, q2: { text: 'Toshkent' }, q3: { text: 'yangi' } });
  const sub = H.buildSubmission({
    assignment: a, studentId: 'st1', checked, existing,
    nowIso: '2026-12-31T11:00:00Z', id: 'boshqa'
  });
  assert.equal(sub.id, 'sub1');
  assert.deepEqual(sub.writtenGrades, {});
  assert.equal(sub.feedback, '');
  assert.equal(sub.status, 'submitted');
});

test('sanitize: to‘g‘ri javoblar chiqmaydi, reveal faqat tekshirilgach', () => {
  const a = assignment();
  const clean = H.sanitizeAssignment(a, false);
  const json = JSON.stringify(clean);
  assert.ok(!json.includes('correctIndex'));
  assert.ok(!json.includes('correctText'));
  assert.ok(!json.includes('Toshkent'));
  assert.deepEqual(clean.questions[0].options, ['3', '4', '5']);

  // Yuborilmagan va tekshirilayotgan holatda ham ochilmaydi
  const pending = { id: 's1', assignmentId: 'a1', studentId: 'st1', status: 'submitted', answers: { q1: { choice: 0, text: '' } } };
  assert.ok(!JSON.stringify(H.assignmentDetail(a, pending, null, '2026-12-31')).includes('correctIndex'));
  assert.ok(!JSON.stringify(H.assignmentDetail(a, null, null, '2026-12-31')).includes('correctText'));

  const done = { ...pending, status: 'checked', totalScore: 5, percent: 50, grade: 3, writtenGrades: { q3: { points: 3, comment: 'Yaxshi' } } };
  const detail = H.assignmentDetail(a, done, null, '2026-12-31');
  assert.equal(detail.questions[0].correctIndex, 1);
  assert.equal(detail.questions[1].correctText, 'Toshkent');
  assert.equal(detail.questions[0].result.correct, false);
  assert.equal(detail.questions[2].result.teacherPoints, 3);
  assert.equal(detail.questions[2].result.teacherComment, 'Yaxshi');
  assert.equal(detail.questions[2].result.pending, false);
});

test('canSubmit: muddat kuni mumkin, keyin yo‘q; allowEdit=false tahrir yo‘q', () => {
  const a = assignment(); // deadline 2026-12-31, allowEdit true
  assert.equal(H.canSubmit(a, null, '2026-12-31').ok, true);
  assert.equal(H.canSubmit(a, { id: 's1' }, '2026-12-31').ok, true);
  const late = H.canSubmit(a, null, '2027-01-01');
  assert.equal(late.ok, false);
  assert.ok(late.error.includes('muddati tugagan'));
  assert.equal(H.canSubmit(a, { id: 's1' }, '2027-01-01').ok, false);

  const noEdit = assignment({ allowEdit: false });
  assert.equal(H.canSubmit(noEdit, null, '2026-12-30').ok, true);
  const edit = H.canSubmit(noEdit, { id: 's1' }, '2026-12-30');
  assert.equal(edit.ok, false);
  assert.equal(edit.status, 409);

  const noDeadline = assignment({ deadline: null });
  assert.equal(H.canSubmit(noDeadline, null, '2030-01-01').ok, true);
});

test('homeworkListView: faqat o‘z guruhi va o‘z natijasi', () => {
  const center = centerWith({
    assignments: [assignment(), assignment({ id: 'a2', groupId: 'g2', title: 'Begona' })],
    submissions: [
      { id: 's1', assignmentId: 'a1', studentId: 'boshqa', status: 'checked', totalScore: 10, percent: 100, grade: 5 },
      { id: 's2', assignmentId: 'a2', studentId: 'st1', status: 'checked', totalScore: 10, percent: 100, grade: 5 }
    ]
  });
  const view = H.homeworkListView(center, 'st1', new Set(['g1']),
    new Map([['g1', { name: 'A guruh', subject: 'Matematika' }]]), '2026-12-30');
  assert.equal(view.assignments.length, 1);
  assert.equal(view.assignments[0].groupName, 'A guruh');
  assert.equal(view.assignments[0].status, 'not_submitted');
  assert.equal(view.assignments[0].submission, null);
  assert.equal(view.pendingCount, 1);
  // Ro‘yxatda savollar/to‘g‘ri javoblar umuman yo‘q
  assert.ok(!JSON.stringify(view).includes('correctIndex'));
});

test('applyToJournal: yozuv yaratiladi, baho yoziladi, boshqalar tegilmaydi', () => {
  const a = assignment();
  const sub = {
    id: 's1', assignmentId: 'a1', studentId: 'st1', status: 'checked',
    totalScore: 8.5, percent: 85, grade: 5, submittedAt: '2026-12-31T10:00:00Z'
  };
  const entries = H.applyToJournal([], a, sub, '2026-12-31', '2026-12-31T10:00:00Z', 'j1');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].homeworkAssignmentId, 'a1');
  assert.equal(entries[0].date, '2026-12-31'); // deadline
  assert.equal(entries[0].homework.text, '5-mashq');
  assert.deepEqual(entries[0].marks.st1, {
    grade: 5, comment: 'Uy vazifasi: 5-mashq (85%)', hwDone: true,
    submitNote: '', submittedAt: '2026-12-31T10:00:00Z'
  });

  // Ikkinchi o‘quvchi xuddi shu yozuvga qo‘shiladi, birinchisi qoladi
  const sub2 = { ...sub, id: 's2', studentId: 'st2', percent: 40, grade: 2 };
  const entries2 = H.applyToJournal(entries, a, sub2, '2026-12-31', '2026-12-31T11:00:00Z', 'j2');
  assert.equal(entries2.length, 1);
  assert.equal(entries2[0].id, 'j1');
  assert.equal(entries2[0].marks.st1.grade, 5);
  assert.equal(entries2[0].marks.st2.grade, 2);
});

test('applyToJournal: tekshirilayotgan bo‘lsa hwDone=true, eski baho qoladi', () => {
  const a = assignment({ deadline: null });
  const existing = [{
    id: 'j1', teacherId: 't1', groupId: 'g1', date: '2026-12-29',
    homework: { text: 'eski', link: '', deadline: null },
    homeworkAssignmentId: 'a1',
    marks: {
      st1: { grade: 4, comment: 'oldin', hwDone: null, submitNote: 'izoh', submittedAt: null },
      st9: { grade: 3, comment: '', hwDone: false, submitNote: '', submittedAt: null }
    },
    createdAt: '2026-12-29T09:00:00Z', updatedAt: '2026-12-29T09:00:00Z'
  }];
  const sub = {
    id: 's1', assignmentId: 'a1', studentId: 'st1', status: 'submitted',
    totalScore: null, percent: null, grade: null, submittedAt: '2026-12-31T10:00:00Z'
  };
  const entries = H.applyToJournal(existing, a, sub, '2026-12-31', '2026-12-31T10:00:00Z', 'jX');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].date, '2026-12-29'); // mavjud sana qoladi
  assert.equal(entries[0].marks.st1.hwDone, true);
  assert.equal(entries[0].marks.st1.grade, 4);
  assert.equal(entries[0].marks.st1.comment, 'oldin');
  assert.equal(entries[0].marks.st1.submitNote, 'izoh');
  assert.equal(entries[0].marks.st9.grade, 3);
  // Asl massiv o‘zgarmaydi
  assert.equal(existing[0].marks.st1.hwDone, null);
});

test('applyToJournal: deadline bo‘lmasa sana bugun', () => {
  const a = assignment({ deadline: null });
  const sub = { id: 's1', assignmentId: 'a1', studentId: 'st1', status: 'checked', percent: 70, grade: 4, submittedAt: '2026-12-31T10:00:00Z' };
  const entries = H.applyToJournal([], a, sub, '2026-12-31', '2026-12-31T10:00:00Z', 'j1');
  assert.equal(entries[0].date, '2026-12-31');
  assert.equal(entries[0].homework.deadline, null);
});

test('childHomework: faqat shu farzand guruhi va natijasi (ota-ona)', () => {
  const { childHomework } = require('../server');
  const center = centerWith({
    assignments: [assignment(), assignment({ id: 'a2', groupId: 'g2', title: 'Begona guruh' })],
    submissions: [
      { id: 's1', assignmentId: 'a1', studentId: 'st1', status: 'checked',
        totalScore: 8.5, maxScore: 10, percent: 85, grade: 5, feedback: 'Yaxshi' },
      { id: 's2', assignmentId: 'a1', studentId: 'boshqa-bola', status: 'checked',
        totalScore: 10, maxScore: 10, percent: 100, grade: 5, feedback: 'begona' }
    ]
  });
  const groups = [{ id: 'g1', name: 'A guruh', subject: 'Matematika' }];
  const view = childHomework(center, 'st1', groups, groups);
  assert.equal(view.assignments.length, 1);
  assert.equal(view.assignments[0].status, 'checked');
  assert.equal(view.assignments[0].submission.grade, 5);
  assert.equal(view.assignments[0].submission.feedback, 'Yaxshi');
  assert.ok(!JSON.stringify(view).includes('begona'));
  assert.ok(!JSON.stringify(view).includes('correctIndex'));
  // Boshqa farzand so'ralsa uning guruhi bo'lmasa hech narsa chiqmaydi
  const other = childHomework(center, 'boshqa-bola', [], groups);
  assert.equal(other.assignments.length, 0);
});

test('qisqa javob: muhim so‘zlar, tartib muhim emas, qisman ball, typo', () => {
  assert.equal(H.shortAnswerRatio(['ai si'], 'si ai'), 1);
  assert.equal(H.shortAnswerRatio(['ai si'], 'ai'), 0.5);
  assert.equal(H.shortAnswerRatio(['ai si'], 'si si'), 0.5);
  assert.equal(H.shortAnswerRatio(['Toshkent'], '  TOSHKENT! '), 1);
  assert.equal(H.shortAnswerRatio(["O'zbekiston"], 'O‘zbekiston'), 1);
  assert.equal(H.shortAnswerRatio(['Toshkent'], 'Toshknt'), 1); // typo
  assert.equal(H.shortAnswerRatio(['suniy intellekt'], 'intellekt, suniy texnologiya'), 1);
  assert.equal(H.shortAnswerRatio(['Toshkent'], 'Samarqand'), 0);
  assert.equal(H.shortAnswerRatio(['2026'], '2025'), 0); // son aniq bo'lishi kerak
  assert.equal(H.shortAnswerRatio(['a b'], 'a c'), 0.5);
  assert.equal(H.shortAnswerRatio(['ai si'], ''), 0);
});

test('qisqa javob qisman ball + tekshirilgach tahrir yopiladi', () => {
  const a = assignment({ questions: [
    { id: 'q1', type: 'short', text: 'AI?', correctText: 'ai si', points: 2 }] });
  const half = H.autoCheck(a, { q1: { text: 'si' } });
  assert.equal(half.autoScore, 1);
  assert.equal(half.perQuestion.q1.correct, false);
  assert.equal(half.perQuestion.q1.partial, true);
  const full = H.autoCheck(a, { q1: { text: 'si ai' } });
  assert.equal(full.autoScore, 2);
  assert.equal(full.perQuestion.q1.correct, true);
  // checked + allowEdit + muddat ichida ham 409
  const gate = H.canSubmit(a, { id: 's1', status: 'checked' }, '2026-12-30');
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 409);
  assert.match(gate.error, /tekshirilgan/);
  // pending (submitted) + allowEdit: tahrir mumkin
  assert.equal(H.canSubmit(a, { id: 's1', status: 'submitted' }, '2026-12-30').ok, true);
  const sum = H.assignmentSummary(a, { id: 's1', status: 'checked', answers: {} }, null, '2026-12-30');
  assert.equal(sum.checked, true);
  assert.equal(sum.locked, true);
  assert.equal(sum.canSubmit, false);
  assert.equal(sum.canEdit, false);
});
