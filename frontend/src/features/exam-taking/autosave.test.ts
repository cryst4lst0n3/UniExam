import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../shared/api';
import { Autosaver, type SaveStatus } from './autosave';

// ApiError import kéo theo token store (localStorage); môi trường node không có nên không dùng tới.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function make(save: (q: string, p: unknown) => Promise<unknown>) {
  const statuses: SaveStatus[] = [];
  const onLocked = vi.fn();
  const saver = new Autosaver({ save, onStatus: (s) => statuses.push(s), onLocked, debounceMs: 100, retryBaseMs: 1000 });
  return { saver, statuses, onLocked };
}

describe('Autosaver', () => {
  it('gộp các thay đổi liên tiếp của cùng một câu thành một lần lưu', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { saver, statuses } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    saver.enqueue('q1', { selectedOptionIds: ['B'] });
    saver.enqueue('q1', { flagged: true });
    await vi.advanceTimersByTimeAsync(150);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('q1', { selectedOptionIds: ['B'], flagged: true });
    expect(statuses.at(-1)).toBe('saved');
  });

  it('lưu lần lượt từng câu', async () => {
    const order: string[] = [];
    const save = vi.fn(async (q: string) => void order.push(q));
    const { saver } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    saver.enqueue('q2', { selectedOptionIds: ['B'] });
    await vi.advanceTimersByTimeAsync(150);
    expect(order).toEqual(['q1', 'q2']);
  });

  it('mất mạng: giữ lại thay đổi và thử lại với thời gian chờ tăng dần', async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, 'mất mạng', 'NETWORK'))
      .mockRejectedValueOnce(new ApiError(503, 'bận'))
      .mockResolvedValue(undefined);
    const { saver, statuses } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    await vi.advanceTimersByTimeAsync(150);
    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toBe('error');
    expect(saver.hasPending).toBe(true);

    await vi.advanceTimersByTimeAsync(1000); // lần thử lại thứ nhất sau 1s, lại lỗi
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1500); // chưa tới 2s nên chưa thử
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(3);
    expect(statuses.at(-1)).toBe('saved');
    expect(saver.hasPending).toBe(false);
  });

  it('thay đổi mới hơn trong lúc chờ thử lại không bị ghi đè bởi bản cũ', async () => {
    const save = vi.fn().mockRejectedValueOnce(new ApiError(0, 'mất mạng')).mockResolvedValue(undefined);
    const { saver } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    await vi.advanceTimersByTimeAsync(150);
    saver.enqueue('q1', { selectedOptionIds: ['C'] });
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenLastCalledWith('q1', { selectedOptionIds: ['C'] });
  });

  it('server báo phiên đã khóa: dừng hẳn và báo giao diện', async () => {
    const save = vi.fn().mockRejectedValue(new ApiError(409, 'đã nộp', 'SESSION_LOCKED'));
    const { saver, onLocked } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    await vi.advanceTimersByTimeAsync(150);
    expect(onLocked).toHaveBeenCalledTimes(1);
    saver.enqueue('q1', { selectedOptionIds: ['B'] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('lỗi 4xx giữ trạng thái chưa lưu và chặn nộp, không thử lại mãi', async () => {
    const save = vi.fn().mockRejectedValue(new ApiError(422, 'lựa chọn không hợp lệ'));
    const { saver, statuses } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['Z'] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.hasPending).toBe(true);
    expect(statuses.at(-1)).toBe('error');
    expect(await saver.flush()).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('sửa đáp án bị từ chối rồi lưu thành công mới cho phép nộp', async () => {
    const save = vi.fn().mockRejectedValueOnce(new ApiError(422, 'lựa chọn không hợp lệ')).mockResolvedValue(undefined);
    const { saver, statuses } = make(save);
    saver.enqueue('q1', { selectedOptionIds: ['Z'], flagged: true });
    await vi.advanceTimersByTimeAsync(150);
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    expect(await saver.flush()).toBe(true);
    expect(save).toHaveBeenLastCalledWith('q1', { selectedOptionIds: ['A'], flagged: true });
    expect(statuses.at(-1)).toBe('saved');
  });

  it('bộ lưu đã dispose không phát trạng thái sau khi yêu cầu cũ hoàn thành', async () => {
    let finish!: () => void;
    const { saver, statuses } = make(() => new Promise<void>((resolve) => { finish = resolve; }));
    saver.enqueue('q1', { selectedOptionIds: ['A'] });
    const saving = saver.flush();
    saver.dispose();
    const before = statuses.slice();
    finish();
    await saving;
    expect(statuses).toEqual(before);
  });

  it('flush lưu ngay và cho biết đã lưu hết hay chưa', async () => {
    const ok = make(vi.fn().mockResolvedValue(undefined));
    ok.saver.enqueue('q1', { selectedOptionIds: ['A'] });
    expect(await ok.saver.flush()).toBe(true);

    const bad = make(vi.fn().mockRejectedValue(new ApiError(0, 'mất mạng')));
    bad.saver.enqueue('q1', { selectedOptionIds: ['A'] });
    expect(await bad.saver.flush()).toBe(false);
  });
});
