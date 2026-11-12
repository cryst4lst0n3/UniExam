import { describe, expect, it } from 'vitest';
import { GraderRegistry, multipleChoiceGrader } from '../src/graders';
import { gradeSubmission } from '../src/scoring/barem';

const q = (id: string, correct: string[], points = 1, type = 'multiple_choice') => ({ id, type, points, correctOptionIds: correct });

describe('multipleChoiceGrader', () => {
  const question = q('q', ['A'], 2);

  it('đúng khi chọn đúng đáp án duy nhất', () => {
    expect(multipleChoiceGrader.grade(question, ['A'])).toEqual({ correct: true, earned: 2 });
  });

  it('sai khi chọn khác, không bị trừ điểm', () => {
    expect(multipleChoiceGrader.grade(question, ['B'])).toEqual({ correct: false, earned: 0 });
  });

  it('bỏ trống được 0 điểm', () => {
    expect(multipleChoiceGrader.grade(question, [])).toEqual({ correct: false, earned: 0 });
  });

  it('nhiều đáp án đúng: phải chọn đủ và không chọn thừa', () => {
    const multi = q('m', ['A', 'C'], 3);
    expect(multipleChoiceGrader.grade(multi, ['C', 'A']).earned).toBe(3);
    expect(multipleChoiceGrader.grade(multi, ['A']).earned).toBe(0);
    expect(multipleChoiceGrader.grade(multi, ['A', 'B', 'C']).earned).toBe(0);
  });

  it('câu không có đáp án đúng không bao giờ được điểm', () => {
    expect(multipleChoiceGrader.grade(q('x', []), []).correct).toBe(false);
  });
});

describe('gradeSubmission (barem)', () => {
  const registry = new GraderRegistry();
  const questions = [q('q1', ['A'], 1), q('q2', ['B'], 2), q('q3', ['A', 'B'], 1.5)];

  it('cộng điểm theo barem từng câu', () => {
    const r = gradeSubmission(
      {
        questions,
        answers: [
          { questionId: 'q1', selectedOptionIds: ['A'] },
          { questionId: 'q2', selectedOptionIds: ['A'] },
          { questionId: 'q3', selectedOptionIds: ['A', 'B'] }
        ]
      },
      registry
    );
    expect(r.score).toBe(2.5);
    expect(r.maxScore).toBe(4.5);
    expect(r.details.map((d) => d.earned)).toEqual([1, 0, 1.5]);
    expect(r.details[1]).toMatchObject({ correct: false, selectedOptionIds: ['A'], correctOptionIds: ['B'], max: 2 });
  });

  it('câu không trả lời tính 0 nhưng vẫn nằm trong điểm tối đa', () => {
    const r = gradeSubmission({ questions, answers: [] }, registry);
    expect(r.score).toBe(0);
    expect(r.maxScore).toBe(4.5);
    expect(r.details).toHaveLength(3);
  });

  it('bỏ qua đáp án của câu không thuộc đề', () => {
    const r = gradeSubmission({ questions: [q('q1', ['A'])], answers: [{ questionId: 'ghost', selectedOptionIds: ['A'] }] }, registry);
    expect(r.score).toBe(0);
    expect(r.details).toHaveLength(1);
  });

  it('làm tròn 2 chữ số, tránh lỗi số thực', () => {
    const r = gradeSubmission(
      {
        questions: [q('a', ['A'], 0.1), q('b', ['A'], 0.2)],
        answers: [
          { questionId: 'a', selectedOptionIds: ['A'] },
          { questionId: 'b', selectedOptionIds: ['A'] }
        ]
      },
      registry
    );
    expect(r.score).toBe(0.3);
  });

  it('báo lỗi rõ ràng khi gặp loại câu hỏi chưa có grader', () => {
    expect(() => gradeSubmission({ questions: [q('z', ['A'], 1, 'essay')], answers: [] }, registry)).toThrow(/essay/);
  });
});
