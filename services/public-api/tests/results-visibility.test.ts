import { describe, expect, it } from 'vitest';
import type { PaperQuestionRow } from '@uniexam/db';
import { buildReview } from '../src/modules/exam-results/review';
import type { SubmissionHeader } from '../src/modules/exam-results/exam-results.repository';
import { displayStatus, toItem } from '../src/modules/student-results/student-results.service';
import type { StudentResultRow } from '../src/modules/student-results/student-results.repository';

const base: StudentResultRow = {
  examId: 'e1',
  title: 'Giữa kỳ',
  subject: 'Toán',
  resultsPublished: false,
  startedAt: new Date('2026-06-01T08:00:00Z'),
  sessionStatus: 'submitted',
  submittedAt: new Date('2026-06-01T08:30:00Z'),
  submissionStatus: 'graded',
  score: 8.5,
  maxScore: 10
};

describe('trạng thái kết quả cho sinh viên (UC01D)', () => {
  it('đang làm bài', () => {
    expect(displayStatus({ ...base, sessionStatus: 'in_progress', submissionStatus: null })).toBe('in_progress');
  });

  it('chờ chấm khi chưa chấm xong, kể cả đang chấm hoặc lỗi', () => {
    for (const s of ['pending_grading', 'grading', 'failed', null]) {
      expect(displayStatus({ ...base, submissionStatus: s })).toBe('pending_grading');
    }
  });

  it('đã chấm nhưng chưa công bố', () => {
    expect(displayStatus(base)).toBe('graded');
  });

  it('đã công bố', () => {
    expect(displayStatus({ ...base, resultsPublished: true })).toBe('published');
  });

  it('KHÔNG lộ điểm khi chưa công bố', () => {
    const item = toItem(base);
    expect(item.status).toBe('graded');
    expect(item.score).toBeNull();
    expect(item.maxScore).toBeNull();
  });

  it('lộ điểm sau khi công bố', () => {
    const item = toItem({ ...base, resultsPublished: true });
    expect(item.score).toBe(8.5);
    expect(item.maxScore).toBe(10);
  });
});

describe('buildReview', () => {
  const questions: PaperQuestionRow[] = [
    { id: 'q1', paperId: 'p', position: 1, questionId: null, type: 'multiple_choice', content: 'Câu 1', options: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }], correctOptionIds: ['A'], points: 1, chapter: '', topic: '', difficulty: 'easy' },
    { id: 'q2', paperId: 'p', position: 2, questionId: null, type: 'multiple_choice', content: 'Câu 2', options: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }], correctOptionIds: ['B'], points: 2, chapter: '', topic: '', difficulty: 'easy' }
  ];
  const header: SubmissionHeader = {
    id: 's1',
    studentId: 'u1',
    status: 'graded',
    submittedAt: new Date(),
    submitReason: 'student',
    answersSnapshot: [{ questionId: 'q1', selectedOptionIds: ['A'] }],
    score: 1,
    maxScore: 3,
    details: [
      { questionId: 'q1', selectedOptionIds: ['A'], correctOptionIds: ['A'], correct: true, earned: 1, max: 1 },
      { questionId: 'q2', selectedOptionIds: [], correctOptionIds: ['B'], correct: false, earned: 0, max: 2 }
    ]
  };

  it('không đưa đáp án đúng ra ngoài khi revealAnswerKey=false', () => {
    const r = buildReview(header, questions, false);
    expect(r.result).toBeNull();
    expect(JSON.stringify(r)).not.toContain('correctOptionIds');
    expect(r.questions[0].selectedOptionIds).toEqual(['A']);
  });

  it('đưa đáp án và điểm từng câu khi được phép', () => {
    const r = buildReview(header, questions, true);
    expect(r.result).toEqual({ score: 1, maxScore: 3 });
    expect(r.questions[0]).toMatchObject({ correct: true, earned: 1, correctOptionIds: ['A'] });
    expect(r.questions[1]).toMatchObject({ correct: false, earned: 0, selectedOptionIds: [] });
  });

  it('chưa chấm thì không có điểm', () => {
    const r = buildReview({ ...header, status: 'pending_grading', score: null, maxScore: null, details: null }, questions, true);
    expect(r.result).toBeNull();
    expect(r.questions[0].correct).toBeNull();
  });

  it('ẩn đáp án điền khuyết khi chưa công bố và trả lại đúng loại câu hỏi', () => {
    const blank: PaperQuestionRow = { ...questions[0], type: 'fill_blank', options: [], correctOptionIds: ['Hà Nội', 'Thủ đô Hà Nội'] };
    const submission = { ...header, answersSnapshot: [{ questionId: blank.id, selectedOptionIds: ['Một đáp án sai'] }] };
    const hidden = buildReview(submission, [blank], false);
    expect(hidden.questions[0]).toMatchObject({ type: 'fill_blank', options: [], selectedOptionIds: ['Một đáp án sai'] });
    expect(JSON.stringify(hidden)).not.toContain('Hà Nội');
    expect(hidden.questions[0]).not.toHaveProperty('correctOptionIds');
    expect(buildReview(submission, [blank], true).questions[0].correctOptionIds).toEqual(blank.correctOptionIds);
  });
});
