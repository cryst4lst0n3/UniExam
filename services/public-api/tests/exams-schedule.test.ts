import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExamRow } from '@uniexam/db';
import { createExamBody, updateExamBody } from '../src/modules/exams/exams.dto';
import { update } from '../src/modules/exams/exams.service';
import * as repo from '../src/modules/exams/exams.repository';

vi.mock('../src/modules/exams/exams.repository', () => ({
  findById: vi.fn(), paperBelongsTo: vi.fn(), update: vi.fn()
}));

const body = {
  title: 'Kỳ thi hẹn giờ', subject: 'Toán', startTime: '2026-12-01T08:00:00+07:00',
  endTime: '2026-12-01T09:00:00+07:00', durationMinutes: 60, questionCount: 1
};

describe('lịch công bố: dữ liệu đầu vào', () => {
  it('mặc định công bố ngay để tương thích các kỳ thi cũ', () => {
    expect(createExamBody.parse(body).publishAt).toBeNull();
  });
  it('lưu đúng thời điểm có múi giờ và cho công bố đúng giờ bắt đầu', () => {
    const result = createExamBody.parse({ ...body, publishAt: body.startTime });
    expect(result.publishAt?.toISOString()).toBe('2026-12-01T01:00:00.000Z');
  });
  it('từ chối giờ sai định dạng hoặc sau giờ bắt đầu', () => {
    expect(createExamBody.safeParse({ ...body, publishAt: 'khong-hop-le' }).success).toBe(false);
    expect(createExamBody.safeParse({ ...body, publishAt: '2026-12-01T08:01:00+07:00' }).success).toBe(false);
  });
  it('cập nhật riêng trường khác giữ lịch, gửi null để hủy lịch', () => {
    expect(updateExamBody.parse({ title: 'Tên mới' })).not.toHaveProperty('publishAt');
    expect(updateExamBody.parse({ publishAt: null })).toEqual({ publishAt: null });
  });
});

describe('lịch công bố: cập nhật nháp', () => {
  const teacher = { id: 'teacher', role: 'teacher' as const, username: 'gv', name: 'Giáo viên' };
  const exam: ExamRow = {
    id: 'exam', ownerId: teacher.id, title: body.title, subject: body.subject, description: '', format: 'Trắc nghiệm trực tuyến',
    paperId: null, publishAt: new Date('2026-12-01T00:30:00Z'), startTime: new Date(body.startTime), endTime: new Date(body.endTime),
    durationMinutes: 60, questionCount: 1, status: 'draft', resultsPublished: false, resultsPublishedAt: null,
    createdAt: new Date(), updatedAt: new Date()
  };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(repo.findById).mockResolvedValue(exam);
    vi.mocked(repo.update).mockResolvedValue(exam);
  });
  it('không cho đổi giờ bắt đầu thành trước giờ công bố đang lưu', async () => {
    await expect(update(teacher, exam.id, { startTime: new Date('2026-12-01T00:00:00Z') })).rejects.toThrow('Giờ công bố');
    expect(repo.update).not.toHaveBeenCalled();
  });
  it('không cho đổi giờ công bố thành sau giờ bắt đầu đang lưu', async () => {
    await expect(update(teacher, exam.id, { publishAt: new Date('2026-12-01T02:00:00Z') })).rejects.toThrow('Giờ công bố');
    expect(repo.update).not.toHaveBeenCalled();
  });
  it('cho phép bỏ lịch và chuyển sang công bố ngay', async () => {
    await update(teacher, exam.id, { publishAt: null });
    expect(repo.update).toHaveBeenCalledWith(exam.id, { publishAt: null }, 'draft');
  });
  it('kỳ thi đã kích hoạt lịch thì không được sửa', async () => {
    vi.mocked(repo.findById).mockResolvedValue({ ...exam, status: 'published' });
    await expect(update(teacher, exam.id, { publishAt: null })).rejects.toThrow('Kỳ thi đã phát hành');
    expect(repo.update).not.toHaveBeenCalled();
  });
});
