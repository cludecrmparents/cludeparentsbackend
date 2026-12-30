const test = require('node:test');
const assert = require('node:assert');
const J = require('../utils/journal');

const entry = (over) => ({
  id: 'e1', teacherId: 't1', groupId: 'g1', date: '2026-12-30',
  homework: { text: '5-mashq', link: '', deadline: '2026-12-31' },
  marks: {
    s1: { grade: 5, comment: 'Yaxshi', hwDone: true, submitNote: 'Tayyor', submittedAt: '2026-12-30T10:00:00Z' },
    s2: { grade: 3, comment: '', hwDone: false, submitNote: '', submittedAt: null }
  },
  createdAt: '2026-12-30T09:00:00Z', updatedAt: '2026-12-30T09:00:00Z',
  ...(over || {})
});

test('validateJournalInput: sana, havola, muddat', () => {
  assert.ok(J.validateJournalInput({ date: '30.12.2026' }).error);
  assert.ok(J.validateJournalInput({ date: '2026-02-30' }).error);
  assert.ok(J.validateJournalInput({ date: '2026-12-30', homework: { text: 'x', deadline: 'ertaga' } }).error);
  assert.ok(J.validateJournalInput({ date: '2026-12-30', homework: { link: 'javascript:alert(1)' } }).error);
  const ok = J.validateJournalInput({ date: '2026-12-30', homework: { text: ' 5-mashq ', link: 'example.com/a', deadline: '2027-01-02' } });
  assert.deepEqual(ok, { date: '2026-12-30', homework: { text: '5-mashq', link: 'https://example.com/a', deadline: '2027-01-02' } });
  assert.equal(J.validateJournalInput({ date: '2026-12-30', homework: { text: '', link: '' } }).homework, null);
});

test('normalizeMarks: faqat a\'zolar, baho 2..5, bo\'sh yozuv o\'chadi', () => {
  const members = new Set(['s1', 's2']);
  const ok = J.normalizeMarks(
    [{ studentId: 's1', grade: 4, hwDone: true }, { studentId: 'begona', grade: 5 }],
    members, { s2: { grade: 2, comment: '', hwDone: null }, eski: { grade: 5 } });
  assert.equal(ok.marks.s1.grade, 4);
  assert.equal(ok.marks.s2.grade, 2);
  assert.equal(ok.marks.begona, undefined);
  assert.equal(ok.marks.eski, undefined);
  assert.equal(J.normalizeMarks([{ studentId: 's1', grade: 6 }], members, {}).errors.length, 1);
  assert.equal(J.normalizeMarks([{ studentId: 's1', grade: 1 }], members, {}).errors.length, 1);
  assert.equal(J.normalizeMarks([{ studentId: 's1', grade: 4.5 }], members, {}).errors.length, 1);
  const cleared = J.normalizeMarks([{ studentId: 's1', grade: '', comment: '', hwDone: null }], members,
    { s1: { grade: 5, comment: 'x', hwDone: true } });
  assert.deepEqual(cleared.marks, {});
  // O'quvchining topshirish izohi o'qituvchi saqlaganda qoladi
  const kept = J.normalizeMarks([{ studentId: 's1', grade: 5 }], members,
    { s1: { grade: null, comment: '', hwDone: true, submitNote: 'Tayyor', submittedAt: '2026-12-30T10:00:00Z' } });
  assert.equal(kept.marks.s1.submitNote, 'Tayyor');
  assert.equal(kept.marks.s1.hwDone, true);
});

test('entryStats va journalSummary', () => {
  const st = J.entryStats(entry(), 4);
  assert.equal(st.graded, 2);
  assert.equal(st.average, 4);
  assert.equal(st.hwDone, 1);
  assert.equal(st.hwTotal, 4);
  assert.equal(st.hwPercent, 25);
  const sum = J.journalSummary([entry()], new Map([['g1', 4]]));
  assert.equal(sum.totalEntries, 1);
  assert.equal(sum.homeworkCount, 1);
  assert.equal(sum.averageGrade, 4);
  assert.equal(sum.hwPercent, 25);
});

test('doira: o\'qituvchi faqat o\'z guruhi yozuvini ko\'radi', () => {
  const own = new Set(['g1']);
  assert.equal(J.entryInGroups(entry(), own), true);
  assert.equal(J.entryInGroups(entry({ groupId: 'g2' }), own), false);
  assert.equal(J.entryInGroups(null, own), false);
});

test('studentJournalView: faqat o\'z guruhi va o\'z bahosi', () => {
  const other = entry({ id: 'e2', groupId: 'g2', marks: { s9: { grade: 5 } } });
  const groupById = new Map([['g1', { id: 'g1', name: 'CEFR', subject: 'Ingliz' }]]);
  const view = J.studentJournalView([entry(), other], 's1', new Set(['g1']), groupById, '2027-01-05');
  assert.equal(view.homework.length, 1);
  assert.equal(view.homework[0].done, true);
  assert.equal(view.homework[0].overdue, false);
  assert.equal(view.grades.length, 1);
  assert.equal(view.grades[0].grade, 5);
  assert.equal(view.average, 5);
  // Boshqa o'quvchi bahosi chiqmaydi
  assert.ok(!JSON.stringify(view).includes('"grade":3'));
  const view2 = J.studentJournalView([entry()], 's2', new Set(['g1']), groupById, '2027-01-05');
  assert.equal(view2.homework[0].done, false);
  assert.equal(view2.homework[0].notDone, true);
  assert.equal(view2.homework[0].overdue, true);
  assert.equal(view2.pendingCount, 1);
  assert.equal(view2.overdueCount, 1);
  // Begona guruh o'quvchisi hech narsa ko'rmaydi
  const view3 = J.studentJournalView([entry()], 's1', new Set(['g9']), groupById, '2027-01-05');
  assert.equal(view3.homework.length, 0);
  assert.equal(view3.grades.length, 0);
});

test('applyStudentDone: faqat o\'z belgisi, baho tegilmaydi', () => {
  const upd = J.applyStudentDone(entry(), 's2', true, 'Bajardim', '2026-12-31T08:00:00Z');
  assert.equal(upd.marks.s2.hwDone, true);
  assert.equal(upd.marks.s2.grade, 3);
  assert.equal(upd.marks.s2.submitNote, 'Bajardim');
  assert.equal(upd.marks.s1.grade, 5);
  const undone = J.applyStudentDone(upd, 's2', false, undefined, '2026-12-31T09:00:00Z');
  assert.equal(undone.marks.s2.hwDone, null);
  assert.equal(undone.marks.s2.grade, 3);
});

test('journalOf: buzilgan ma\'lumotda bo\'sh ro\'yxat', () => {
  assert.deepEqual(J.journalOf(null), []);
  assert.deepEqual(J.journalOf({ telegramsettings: { journal: [{ id: 'a' }, null, {}] } }), [{ id: 'a' }]);
  assert.deepEqual(J.journalOf({ telegramsettings: '{"journal":[{"id":"b"}]}' }), [{ id: 'b' }]);
});
