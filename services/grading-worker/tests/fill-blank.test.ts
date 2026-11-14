import { describe, expect, it } from 'vitest';
import { fillBlankGrader, GraderRegistry } from '../src/graders';
import { gradeSubmission } from '../src/scoring/barem';

const question = { id: 'blank', type: 'fill_blank', points: 2, correctOptionIds: ['Hà Nội', 'Thủ đô Hà Nội'] };

describe('fillBlankGrader', () => {
  it('chấp nhận một trong các đáp án và bỏ qua chữ hoa, khoảng trắng thừa', () => {
    for (const answer of ['Hà Nội', '  HÀ   NỘI ', 'thủ đô hà nội', 'Ha\u0300 No\u0323\u0302i']) {
      expect(fillBlankGrader.grade(question, [answer])).toEqual({ correct: true, earned: 2 });
    }
  });

  it('giữ phân biệt dấu tiếng Việt và không chấp nhận khớp một phần', () => {
    for (const answer of ['Ha Noi', 'Hà', 'Thành phố Hồ Chí Minh']) {
      expect(fillBlankGrader.grade(question, [answer])).toEqual({ correct: false, earned: 0 });
    }
  });

  it('bỏ trống hoặc gửi nhiều câu trả lời đều được 0 điểm', () => {
    for (const answers of [[], ['  '], ['Hà Nội', 'Thủ đô Hà Nội']]) {
      expect(fillBlankGrader.grade(question, answers)).toEqual({ correct: false, earned: 0 });
    }
  });

  it('không chấp nhận câu hỏi thiếu đáp án', () => {
    expect(fillBlankGrader.grade({ ...question, correctOptionIds: [] }, ['Hà Nội']).earned).toBe(0);
  });

  it('chấm được đề kết hợp câu điền khuyết và trắc nghiệm', () => {
    const result = gradeSubmission({
      questions: [question, { id: 'choice', type: 'multiple_choice', points: 1, correctOptionIds: ['B'] }],
      answers: [{ questionId: 'blank', selectedOptionIds: ['HÀ NỘI'] }, { questionId: 'choice', selectedOptionIds: ['B'] }]
    }, new GraderRegistry());
    expect(result.score).toBe(3);
    expect(result.maxScore).toBe(3);
    expect(result.details[0]).toMatchObject({ correct: true, earned: 2, selectedOptionIds: ['HÀ NỘI'] });
  });
});
