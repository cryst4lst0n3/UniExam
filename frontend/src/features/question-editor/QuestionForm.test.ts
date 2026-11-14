import { describe, expect, it } from 'vitest';
import { validateQuestionForm } from './QuestionForm';

const ok = {
  subject: 'Toán',
  content: '1 + 1 = ?',
  points: 1,
  options: [
    { text: '1', correct: false },
    { text: '2', correct: true }
  ]
};

describe('validateQuestionForm', () => {
  it('hợp lệ', () => expect(validateQuestionForm(ok)).toEqual({}));

  it('thiếu nội dung và môn học', () => {
    const e = validateQuestionForm({ ...ok, content: '  ', subject: '' });
    expect(Object.keys(e).sort()).toEqual(['content', 'subject']);
  });

  it('cần đáp án đúng', () => {
    const e = validateQuestionForm({ ...ok, options: ok.options.map((o) => ({ ...o, correct: false })) });
    expect(e.options).toMatch(/đáp án đúng/);
  });

  it('lựa chọn để trống hoặc quá ít', () => {
    expect(validateQuestionForm({ ...ok, options: [{ text: 'a', correct: true }] }).options).toMatch(/2 lựa chọn/);
    expect(validateQuestionForm({ ...ok, options: [{ text: 'a', correct: true }, { text: ' ', correct: false }] }).options).toMatch(/để trống/);
  });

  it('điểm phải lớn hơn 0', () => {
    expect(validateQuestionForm({ ...ok, points: 0 }).points).toBeDefined();
    expect(validateQuestionForm({ ...ok, points: Number.NaN }).points).toBeDefined();
  });

  it('điền khuyết dùng đáp án văn bản thay cho lựa chọn', () => {
    expect(validateQuestionForm({ ...ok, type: 'fill_blank', options: [], acceptedAnswers: ['Hà Nội'] })).toEqual({});
    expect(validateQuestionForm({ ...ok, type: 'fill_blank', acceptedAnswers: [] }).acceptedAnswers).toBeDefined();
    expect(validateQuestionForm({ ...ok, type: 'fill_blank', acceptedAnswers: [' '] }).acceptedAnswers).toBeDefined();
  });

  it('kiểm tra giới hạn và trùng lặp đáp án được chấp nhận', () => {
    const blank = { ...ok, type: 'fill_blank' as const };
    for (const acceptedAnswers of [['a'.repeat(501)], Array.from({ length: 9 }, (_, i) => String(i)), ['Hà Nội', 'HÀ   NỘI']]) {
      expect(validateQuestionForm({ ...blank, acceptedAnswers }).acceptedAnswers).toBeDefined();
    }
  });
});
