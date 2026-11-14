import { describe, expect, it } from 'vitest';
import { toDto } from '../src/modules/student-exams/student-exams.service';
import type { StudentExamRow } from '../src/modules/student-exams/student-exams.repository';

const row: StudentExamRow = {
  id: 'e1',
  title: 'Giữa kỳ',
  subject: 'Toán',
  description: 'mô tả',
  format: 'Trắc nghiệm trực tuyến',
  publishAt: null,
  startTime: new Date('2026-06-01T08:00:00Z'),
  endTime: new Date('2026-06-01T10:00:00Z'),
  durationMinutes: 60,
  questionCount: 20,
  status: 'published',
  sessionId: null,
  sessionStatus: null
};
const at = (iso: string) => new Date(iso);

describe('StudentExamDto', () => {
  it('chưa đến giờ: không cho bắt đầu', () => {
    const d = toDto(row, at('2026-06-01T07:00:00Z'), false);
    expect(d.availability).toBe('upcoming');
    expect(d.canStart).toBe(false);
  });

  it('trong khung giờ: cho bắt đầu, kể cả khi job chưa chuyển trạng thái sang open', () => {
    const d = toDto(row, at('2026-06-01T08:30:00Z'), false);
    expect(d.availability).toBe('open');
    expect(d.canStart).toBe(true);
  });

  it('hết khung giờ', () => {
    const d = toDto({ ...row, status: 'locked' }, at('2026-06-01T10:00:00Z'), false);
    expect(d.availability).toBe('ended');
    expect(d.canStart).toBe(false);
  });

  it('đã nộp bài thì không được làm lại', () => {
    const d = toDto({ ...row, sessionId: 's1', sessionStatus: 'submitted' }, at('2026-06-01T08:30:00Z'), false);
    expect(d.canStart).toBe(false);
  });

  it('đang làm dở thì vẫn được vào tiếp', () => {
    const d = toDto({ ...row, sessionId: 's1', sessionStatus: 'in_progress' }, at('2026-06-01T08:30:00Z'), false);
    expect(d.canStart).toBe(true);
  });

  it('không có đề thi, câu hỏi hay đáp án trong DTO', () => {
    const json = JSON.stringify(toDto(row, at('2026-06-01T08:30:00Z'), true));
    for (const leaked of ['paperId', 'questions', 'correct', 'answer']) {
      expect(json.toLowerCase()).not.toContain(leaked.toLowerCase());
    }
  });

  it('chỉ trả mô tả ở trang chi tiết', () => {
    expect(toDto(row, new Date(), false)).not.toHaveProperty('description');
    expect(toDto(row, new Date(), true).description).toBe('mô tả');
  });
});
