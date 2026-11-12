import { describe, expect, it } from 'vitest';
import { canStartNow, computeExpiry } from '../src/modules/exam-sessions/session-time';

const t = (iso: string) => new Date(iso);

describe('computeExpiry', () => {
  it('bắt đầu + thời lượng khi còn nằm trong khung giờ', () => {
    const e = computeExpiry(t('2026-06-01T08:00:00Z'), 60, t('2026-06-01T12:00:00Z'));
    expect(e.toISOString()).toBe('2026-06-01T09:00:00.000Z');
  });

  it('không vượt quá giờ kết thúc kỳ thi khi vào muộn', () => {
    const e = computeExpiry(t('2026-06-01T11:30:00Z'), 60, t('2026-06-01T12:00:00Z'));
    expect(e.toISOString()).toBe('2026-06-01T12:00:00.000Z');
  });
});

describe('canStartNow', () => {
  const exam = { status: 'published', startTime: t('2026-06-01T08:00:00Z'), endTime: t('2026-06-01T10:00:00Z') };

  it('trước giờ bắt đầu: không', () => expect(canStartNow(exam, t('2026-06-01T07:59:59Z'))).toBe(false));
  it('đúng giờ bắt đầu: được, kể cả khi job chưa chuyển sang open', () => expect(canStartNow(exam, t('2026-06-01T08:00:00Z'))).toBe(true));
  it('trạng thái open: được', () => expect(canStartNow({ ...exam, status: 'open' }, t('2026-06-01T09:00:00Z'))).toBe(true));
  it('đúng giờ kết thúc: không', () => expect(canStartNow(exam, t('2026-06-01T10:00:00Z'))).toBe(false));
  it('đã khóa hoặc đóng: không', () => {
    expect(canStartNow({ ...exam, status: 'locked' }, t('2026-06-01T09:00:00Z'))).toBe(false);
    expect(canStartNow({ ...exam, status: 'closed' }, t('2026-06-01T09:00:00Z'))).toBe(false);
  });
  it('nháp: không', () => expect(canStartNow({ ...exam, status: 'draft' }, t('2026-06-01T09:00:00Z'))).toBe(false));
});
