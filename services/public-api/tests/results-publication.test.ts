import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resultsPublication, type ResultsPublicationState } from '@uniexam/contracts';
import { publishResults } from '../src/modules/exam-results/exam-results.service';
import * as repo from '../src/modules/exam-results/exam-results.repository';

vi.mock('../src/modules/exam-results/exam-results.repository', () => ({
  findExam: vi.fn(), publicationState: vi.fn(), markResultsPublished: vi.fn()
}));

const complete: ResultsPublicationState = { audience: 3, submitted: 3, openSessions: 0, ungraded: 0 };
const open = { status: 'open', resultsPublished: false };

describe('điều kiện công bố kết quả', () => {
  it('cho phép công bố trước giờ kết thúc khi mọi thí sinh đã nộp và chấm xong', () => {
    expect(resultsPublication(open, complete)).toEqual({ canPublish: true, early: true });
    expect(resultsPublication({ ...open, status: 'published' }, complete).canPublish).toBe(true);
  });
  it('chặn khi có thí sinh chưa vào thi hoặc chưa nộp', () => {
    expect(resultsPublication(open, { ...complete, submitted: 2 })).toMatchObject({ canPublish: false, code: 'EXAM_NOT_CLOSED' });
  });
  it('chặn nếu còn phiên đang làm bài, kể cả khi trạng thái kỳ thi đã đóng', () => {
    for (const status of ['open', 'closed']) {
      expect(resultsPublication({ ...open, status }, { ...complete, openSessions: 1 })).toMatchObject({ canPublish: false, code: 'EXAM_IN_PROGRESS' });
    }
  });
  it('chờ chấm xong trước khi công bố', () => {
    expect(resultsPublication(open, { ...complete, ungraded: 1 })).toMatchObject({ canPublish: false, code: 'GRADING_PENDING' });
  });
  it('sau khi đóng vẫn công bố được dù có thí sinh vắng', () => {
    expect(resultsPublication({ ...open, status: 'closed' }, { ...complete, submitted: 2 })).toEqual({ canPublish: true, early: false });
  });
  it('không cho công bố sớm khi danh sách dự thi rỗng', () => {
    expect(resultsPublication(open, { ...complete, audience: 0, submitted: 0 }).canPublish).toBe(false);
  });
  it('chặn kỳ thi nháp và kết quả đã công bố', () => {
    expect(resultsPublication({ ...open, status: 'draft' }, complete)).toMatchObject({ code: 'EXAM_NOT_PUBLISHED' });
    expect(resultsPublication({ ...open, resultsPublished: true }, complete)).toMatchObject({ code: 'ALREADY_PUBLISHED' });
  });
});

describe('API công bố kết quả', () => {
  const teacher = { id: 'teacher', role: 'teacher' as const, username: 'gv', name: 'Giáo viên' };
  const exam = {
    id: 'exam', ownerId: teacher.id, title: 'Thi thử', subject: 'Toán', status: 'open', paperId: 'paper',
    resultsPublished: false, resultsPublishedAt: null, startTime: new Date(0), endTime: new Date('2099-01-01'), durationMinutes: 60, questionCount: 1
  };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(repo.findExam).mockResolvedValue(exam);
    vi.mocked(repo.publicationState).mockResolvedValue(complete);
    vi.mocked(repo.markResultsPublished).mockResolvedValue(true);
  });
  it('giáo viên chủ kỳ thi có thể công bố sớm', async () => {
    await expect(publishResults(teacher, exam.id)).resolves.toMatchObject({ published: true });
    expect(repo.markResultsPublished).toHaveBeenCalledWith(exam.id);
  });
  it('không công bố nếu còn bài chưa chấm hoặc người chưa nộp', async () => {
    vi.mocked(repo.publicationState).mockResolvedValue({ ...complete, ungraded: 1 });
    await expect(publishResults(teacher, exam.id)).rejects.toMatchObject({ status: 409, code: 'GRADING_PENDING' });
    vi.mocked(repo.publicationState).mockResolvedValue({ ...complete, submitted: 2 });
    await expect(publishResults(teacher, exam.id)).rejects.toMatchObject({ status: 409, code: 'EXAM_NOT_CLOSED' });
    expect(repo.markResultsPublished).not.toHaveBeenCalled();
  });
  it('giáo viên khác không được công bố', async () => {
    await expect(publishResults({ ...teacher, id: 'other' }, exam.id)).rejects.toMatchObject({ status: 403 });
    expect(repo.markResultsPublished).not.toHaveBeenCalled();
  });
  it('báo kết quả đã công bố khi có yêu cầu đồng thời thắng trước', async () => {
    vi.mocked(repo.markResultsPublished).mockResolvedValue(false);
    vi.mocked(repo.findExam).mockResolvedValueOnce(exam).mockResolvedValueOnce({ ...exam, resultsPublished: true });
    await expect(publishResults(teacher, exam.id)).rejects.toMatchObject({ status: 409, code: 'ALREADY_PUBLISHED' });
  });
});
