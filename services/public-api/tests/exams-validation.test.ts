import { describe, expect, it } from 'vitest';
import { validateExam, type ExamValidationInput } from '../src/modules/exams/exams.validation';

const NOW = new Date('2026-06-01T08:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function input(overrides: Partial<ExamValidationInput['exam']> = {}, rest: Partial<ExamValidationInput> = {}): ExamValidationInput {
  return {
    exam: {
      title: 'Giữa kỳ',
      subject: 'Toán',
      paperId: 'p1',
      publishAt: null,
      startTime: at(60),
      endTime: at(180),
      durationMinutes: 60,
      questionCount: 10,
      ...overrides
    },
    paper: { questionCount: 10, incompleteCount: 0 },
    audienceCount: 25,
    now: NOW,
    ...rest
  };
}

const fields = (i: ExamValidationInput) => validateExam(i).map((x) => x.field);

describe('validateExam', () => {
  it('hợp lệ khi đủ điều kiện', () => {
    expect(validateExam(input())).toEqual([]);
  });

  it('thiếu đề thi', () => {
    expect(fields(input({ paperId: null }, { paper: null }))).toContain('paperId');
  });

  it('số câu kỳ thi khác số câu trong đề', () => {
    expect(fields(input({ questionCount: 12 }))).toEqual(['questionCount']);
  });

  it('đề có câu thiếu đáp án hoặc điểm', () => {
    const issues = validateExam(input({}, { paper: { questionCount: 10, incompleteCount: 2 } }));
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('2 câu');
  });

  it('đề rỗng', () => {
    expect(fields(input({}, { paper: { questionCount: 0, incompleteCount: 0 } }))).toEqual(['paperId']);
  });

  it('bắt đầu ở quá khứ hoặc đúng thời điểm hiện tại', () => {
    expect(fields(input({ startTime: at(-5), endTime: at(100) }))).toContain('startTime');
    expect(fields(input({ startTime: at(0), endTime: at(100) }))).toContain('startTime');
  });

  it('kết thúc không sau bắt đầu', () => {
    expect(fields(input({ endTime: at(60) }))).toContain('endTime');
    expect(fields(input({ endTime: at(30) }))).toContain('endTime');
  });

  it('khung giờ ngắn hơn thời lượng làm bài', () => {
    expect(fields(input({ startTime: at(60), endTime: at(100), durationMinutes: 60 }))).toContain('durationMinutes');
  });

  it('khung giờ bằng đúng thời lượng thì hợp lệ', () => {
    expect(validateExam(input({ startTime: at(60), endTime: at(120), durationMinutes: 60 }))).toEqual([]);
  });

  it('chưa có đối tượng dự thi', () => {
    expect(fields(input({}, { audienceCount: 0 }))).toEqual(['audience']);
  });

  it('gom nhiều lỗi cùng lúc', () => {
    const f = fields(input({ title: ' ', subject: '' }, { audienceCount: 0 }));
    expect(f).toEqual(expect.arrayContaining(['title', 'subject', 'audience']));
  });

  it('công bố trước hoặc đúng giờ bắt đầu thì hợp lệ', () => {
    expect(validateExam(input({ publishAt: at(30) }))).toEqual([]);
    expect(validateExam(input({ publishAt: at(60) }))).toEqual([]);
  });

  it('từ chối giờ công bố đã qua hoặc sau giờ bắt đầu', () => {
    expect(fields(input({ publishAt: at(-1) }))).toContain('publishAt');
    expect(fields(input({ publishAt: at(0) }))).toContain('publishAt');
    expect(fields(input({ publishAt: at(61) }))).toContain('publishAt');
  });
});
