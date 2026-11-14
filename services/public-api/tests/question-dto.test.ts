import { describe, expect, it } from 'vitest';
import { questionBody } from '../src/modules/question-bank/question-bank.dto';
import { isQuestionComplete } from '../src/modules/exam-papers/exam-papers.service';

const valid = {
  subject: 'Toán',
  chapter: 'C1',
  topic: 'Đại số',
  difficulty: 'easy',
  content: '1 + 1 = ?',
  options: [
    { id: 'A', text: '1' },
    { id: 'B', text: '2' }
  ],
  correctOptionIds: ['B'],
  points: 1
};

const issues = (input: unknown) => {
  const r = questionBody.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('questionBody (UC02A)', () => {
  it('chấp nhận câu hỏi hợp lệ và điền giá trị mặc định', () => {
    const r = questionBody.parse(valid);
    expect(r.type).toBe('multiple_choice');
  });

  it('bắt buộc có nội dung', () => {
    expect(issues({ ...valid, content: '   ' }).length).toBeGreaterThan(0);
  });

  it('bắt buộc có đáp án đúng', () => {
    expect(issues({ ...valid, correctOptionIds: [] })).toContain('Chọn ít nhất một đáp án đúng');
  });

  it('điểm phải lớn hơn 0', () => {
    expect(issues({ ...valid, points: 0 })).toContain('Điểm phải lớn hơn 0');
    expect(issues({ ...valid, points: -1 }).length).toBeGreaterThan(0);
  });

  it('đáp án đúng phải nằm trong lựa chọn', () => {
    expect(issues({ ...valid, correctOptionIds: ['Z'] })).toContain('Đáp án đúng không nằm trong các lựa chọn');
  });

  it('cần ít nhất 2 lựa chọn, không để trống nội dung lựa chọn', () => {
    expect(issues({ ...valid, options: [{ id: 'A', text: 'x' }], correctOptionIds: ['A'] })).toContain('Cần ít nhất 2 lựa chọn');
    expect(issues({ ...valid, options: [{ id: 'A', text: ' ' }, { id: 'B', text: 'y' }] }).length).toBeGreaterThan(0);
  });

  it('mã lựa chọn không được trùng', () => {
    expect(issues({ ...valid, options: [{ id: 'A', text: 'x' }, { id: 'A', text: 'y' }], correctOptionIds: ['A'] })).toContain(
      'Mã các lựa chọn bị trùng nhau'
    );
  });

  it('cho phép nhiều đáp án đúng', () => {
    expect(issues({ ...valid, correctOptionIds: ['A', 'B'] })).toEqual([]);
  });
});

describe('isQuestionComplete', () => {
  const q = { type: 'multiple_choice' as const, content: 'x', options: [{ id: 'A', text: 'a' }], correctOptionIds: ['A'], points: 1 };
  it('đủ đáp án và điểm', () => expect(isQuestionComplete(q)).toBe(true));
  it('thiếu đáp án', () => expect(isQuestionComplete({ ...q, correctOptionIds: [] })).toBe(false));
  it('đáp án ngoài lựa chọn', () => expect(isQuestionComplete({ ...q, correctOptionIds: ['Z'] })).toBe(false));
  it('điểm bằng 0', () => expect(isQuestionComplete({ ...q, points: 0 })).toBe(false));
  it('câu điền khuyết không cần lựa chọn nhưng phải có đáp án văn bản', () => {
    const blank = { ...q, type: 'fill_blank' as const, options: [], correctOptionIds: ['Hà Nội'] };
    expect(isQuestionComplete(blank)).toBe(true);
    expect(isQuestionComplete({ ...blank, correctOptionIds: [' '] })).toBe(false);
    expect(isQuestionComplete({ ...blank, correctOptionIds: [] })).toBe(false);
  });
});

describe('questionBody: điền vào chỗ trống', () => {
  const blank = { ...valid, type: 'fill_blank', options: [], correctOptionIds: ['Hà Nội', 'Thành phố Hà Nội'] };

  it('cho phép đáp án văn bản và không có lựa chọn', () => {
    expect(issues(blank)).toEqual([]);
    expect(questionBody.parse({ ...blank, options: undefined }).options).toEqual([]);
  });

  it('từ chối đáp án rỗng, quá dài hoặc quá nhiều', () => {
    for (const answers of [[], ['  '], ['a'.repeat(501)], Array.from({ length: 9 }, (_, i) => String(i))]) {
      expect(issues({ ...blank, correctOptionIds: answers }).length).toBeGreaterThan(0);
    }
  });

  it('từ chối đáp án trùng sau khi chuẩn hóa', () => {
    expect(issues({ ...blank, correctOptionIds: ['Hà Nội', ' HÀ   NỘI '] })).toContain('Đáp án được chấp nhận bị lặp');
  });

  it('không cho gửi lựa chọn kèm theo câu điền khuyết', () => {
    expect(issues({ ...blank, options: valid.options })).toContain('Câu điền vào chỗ trống không có lựa chọn');
  });
});
