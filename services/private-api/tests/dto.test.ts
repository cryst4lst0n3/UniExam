import { describe, expect, it } from 'vitest';
import { saveAnswerBody } from '../src/modules/answers/answers.dto';
import { resultBody } from '../src/modules/grading-gateway/grading-gateway.dto';
import { startSessionBody } from '../src/modules/exam-sessions/exam-sessions.dto';

describe('saveAnswerBody', () => {
  it('cho phép gửi chỉ lựa chọn hoặc chỉ cờ xem lại', () => {
    expect(saveAnswerBody.safeParse({ selectedOptionIds: ['A'] }).success).toBe(true);
    expect(saveAnswerBody.safeParse({ flagged: true }).success).toBe(true);
    expect(saveAnswerBody.safeParse({ selectedOptionIds: [] }).success).toBe(true); // bỏ chọn
  });

  it('từ chối body rỗng hoặc sai kiểu', () => {
    expect(saveAnswerBody.safeParse({}).success).toBe(false);
    expect(saveAnswerBody.safeParse({ selectedOptionIds: 'A' }).success).toBe(false);
  });

  it('cho phép đáp án văn bản tối đa 500 ký tự', () => {
    expect(saveAnswerBody.safeParse({ selectedOptionIds: ['Một câu trả lời điền vào chỗ trống'] }).success).toBe(true);
    expect(saveAnswerBody.safeParse({ selectedOptionIds: ['a'.repeat(500)] }).success).toBe(true);
    expect(saveAnswerBody.safeParse({ selectedOptionIds: ['a'.repeat(501)] }).success).toBe(false);
  });
});

describe('resultBody', () => {
  const detail = { questionId: '11111111-1111-1111-1111-111111111111', selectedOptionIds: ['A'], correctOptionIds: ['A'], correct: true, earned: 1, max: 1 };
  it('hợp lệ', () => expect(resultBody.safeParse({ score: 1, maxScore: 1, details: [detail] }).success).toBe(true));
  it('điểm lớn hơn điểm tối đa bị từ chối', () => {
    expect(resultBody.safeParse({ score: 2, maxScore: 1, details: [] }).success).toBe(false);
  });
  it('điểm âm bị từ chối', () => expect(resultBody.safeParse({ score: -1, maxScore: 1, details: [] }).success).toBe(false));
});

describe('startSessionBody', () => {
  it('cần examId là uuid', () => {
    expect(startSessionBody.safeParse({ examId: 'x' }).success).toBe(false);
    expect(startSessionBody.safeParse({ examId: '11111111-1111-1111-1111-111111111111' }).success).toBe(true);
  });
});
