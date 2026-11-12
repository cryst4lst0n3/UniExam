import { describe, expect, it } from 'vitest';
import { formatCountdown, formatDuration, formatScore, fromLocalInput, optionLetter, toLocalInput } from './format';

describe('formatCountdown', () => {
  it('dưới 1 giờ: mm:ss', () => {
    expect(formatCountdown(125_000)).toBe('02:05');
    expect(formatCountdown(59_000)).toBe('00:59');
  });
  it('từ 1 giờ: h:mm:ss', () => expect(formatCountdown(3_725_000)).toBe('1:02:05'));
  it('làm tròn lên và không bao giờ âm', () => {
    expect(formatCountdown(1)).toBe('00:01');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-5000)).toBe('00:00');
  });
});

describe('formatDuration', () => {
  it('phút và giờ', () => {
    expect(formatDuration(45)).toBe('45 phút');
    expect(formatDuration(60)).toBe('1 giờ');
    expect(formatDuration(90)).toBe('1 giờ 30 phút');
  });
});

describe('datetime-local', () => {
  it('chuyển qua lại giữ nguyên thời điểm (tới phút)', () => {
    const iso = '2026-06-01T08:30:00.000Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });
  it('giá trị rỗng/không hợp lệ cho chuỗi rỗng', () => {
    expect(toLocalInput(null)).toBe('');
    expect(toLocalInput('abc')).toBe('');
    expect(fromLocalInput('')).toBe('');
  });
});

describe('formatScore / optionLetter', () => {
  it('điểm gọn', () => {
    expect(formatScore(10)).toBe('10');
    expect(formatScore(8.5)).toBe('8.5');
    expect(formatScore(5.25)).toBe('5.25');
    expect(formatScore(null)).toBe('—');
  });
  it('nhãn lựa chọn', () => expect([0, 1, 3].map(optionLetter)).toEqual(['A', 'B', 'D']));
});
