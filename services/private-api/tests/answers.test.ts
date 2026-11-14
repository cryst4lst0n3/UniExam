import { beforeEach, describe, expect, it, vi } from 'vitest';
import { save } from '../src/modules/answers/answers.service';
import * as repo from '../src/modules/answers/answers.repository';

vi.mock('@uniexam/db', () => ({
  withTransaction: (fn: (tx: object) => Promise<unknown>) => fn({})
}));
vi.mock('../src/modules/submissions/submissions.service', () => ({ finalizeSession: vi.fn() }));
vi.mock('../src/modules/answers/answers.repository', () => ({
  lockSessionShared: vi.fn(), questionForAnswer: vi.fn(), upsertAnswer: vi.fn()
}));

const student = { id: 'student', username: 'sv', role: 'student' as const, name: 'Sinh viên' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(repo.lockSessionShared).mockResolvedValue({ studentId: student.id, examId: 'exam', status: 'in_progress', expired: false });
  vi.mocked(repo.questionForAnswer).mockResolvedValue({ type: 'fill_blank', options: [] });
  vi.mocked(repo.upsertAnswer).mockResolvedValue({ selectedOptionIds: ['Hà Nội'], flagged: false, updatedAt: new Date() });
});

describe('lưu câu trả lời điền khuyết', () => {
  it('lưu văn bản mà không yêu cầu mã lựa chọn', async () => {
    await save(student, 'session', 'question', { selectedOptionIds: ['Hà Nội'] });
    expect(repo.upsertAnswer).toHaveBeenCalledWith('session', 'question', ['Hà Nội'], null, expect.anything());
  });

  it('xóa câu trả lời bằng mảng rỗng hoặc văn bản chỉ có khoảng trắng', async () => {
    for (const selectedOptionIds of [[], ['   ']]) {
      await save(student, 'session', 'question', { selectedOptionIds });
      expect(repo.upsertAnswer).toHaveBeenLastCalledWith('session', 'question', [], null, expect.anything());
    }
  });

  it('chỉ cho phép một câu trả lời', async () => {
    await expect(save(student, 'session', 'question', { selectedOptionIds: ['Hà Nội', 'Huế'] })).rejects.toThrow('Chỉ nhập một câu trả lời');
    expect(repo.upsertAnswer).not.toHaveBeenCalled();
  });

  it('đánh dấu xem lại không làm mất câu trả lời đã lưu', async () => {
    await save(student, 'session', 'question', { flagged: true });
    expect(repo.upsertAnswer).toHaveBeenCalledWith('session', 'question', null, true, expect.anything());
  });

  it('trắc nghiệm vẫn từ chối đáp án không thuộc lựa chọn', async () => {
    vi.mocked(repo.questionForAnswer).mockResolvedValue({ type: 'multiple_choice', options: [{ id: 'A' }, { id: 'B' }] });
    await expect(save(student, 'session', 'question', { selectedOptionIds: ['Văn bản'] })).rejects.toThrow('Lựa chọn không hợp lệ');
    expect(repo.upsertAnswer).not.toHaveBeenCalled();
    await save(student, 'session', 'question', { selectedOptionIds: ['A'] });
    expect(repo.upsertAnswer).toHaveBeenCalledWith('session', 'question', ['A'], null, expect.anything());
  });

  it('không lưu câu trả lời khi đã nộp bài', async () => {
    vi.mocked(repo.lockSessionShared).mockResolvedValue({ studentId: student.id, examId: 'exam', status: 'submitted', expired: false });
    await expect(save(student, 'session', 'question', { selectedOptionIds: ['Hà Nội'] })).rejects.toThrow('Bài đã được nộp');
    expect(repo.upsertAnswer).not.toHaveBeenCalled();
  });
});
