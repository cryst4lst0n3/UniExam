import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '@uniexam/observability';
import { PrivateApiClient, type ClaimedSubmission } from '../src/clients/private-api';
import { Poller } from '../src/consumer/poller';
import { GraderRegistry } from '../src/graders';

const claimed: ClaimedSubmission = {
  submissionId: 's1',
  examId: 'e1',
  studentId: 'u1',
  attempt: 1,
  answers: [{ questionId: 'q1', selectedOptionIds: ['A'] }],
  questions: [{ id: 'q1', type: 'multiple_choice', points: 2, correctOptionIds: ['A'] }]
};

function makePoller(client: Partial<Record<keyof PrivateApiClient, unknown>>) {
  return new Poller({
    client: client as unknown as PrivateApiClient,
    registry: new GraderRegistry(),
    logger: createLogger('test', 'error'),
    workerId: 'w1',
    pollMs: 10
  });
}

describe('Poller.processOne', () => {
  it('trả false khi hàng đợi trống', async () => {
    const p = makePoller({ claim: vi.fn().mockResolvedValue(null) });
    expect(await p.processOne()).toBe(false);
    expect(p.lastContactAt).not.toBeNull();
  });

  it('chấm bài và gửi kết quả', async () => {
    const submitResult = vi.fn().mockResolvedValue(undefined);
    const p = makePoller({ claim: vi.fn().mockResolvedValue(claimed), submitResult });
    expect(await p.processOne()).toBe(true);
    expect(submitResult).toHaveBeenCalledWith('s1', 'w1', expect.objectContaining({ score: 2, maxScore: 2 }));
    expect(p.graded).toBe(1);
  });

  it('báo lỗi về private-api khi chấm thất bại (loại câu hỏi lạ)', async () => {
    const reportFailure = vi.fn().mockResolvedValue(undefined);
    const bad = { ...claimed, questions: [{ ...claimed.questions[0], type: 'essay' }] };
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const p = makePoller({ claim: vi.fn().mockResolvedValue(bad), submitResult: vi.fn(), reportFailure });
    expect(await p.processOne()).toBe(true);
    spy.mockRestore();
    expect(reportFailure).toHaveBeenCalledWith('s1', expect.stringContaining('essay'));
    expect(p.failed).toBe(1);
  });

  it('không văng lỗi khi cả việc báo lỗi cũng hỏng', async () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const p = makePoller({
      claim: vi.fn().mockResolvedValue(claimed),
      submitResult: vi.fn().mockRejectedValue(new Error('mất mạng')),
      reportFailure: vi.fn().mockRejectedValue(new Error('mất mạng'))
    });
    await expect(p.processOne()).resolves.toBe(true);
    spy.mockRestore();
  });

  it('lan lỗi khi không claim được để vòng lặp lùi và thử lại', async () => {
    const p = makePoller({ claim: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) });
    await expect(p.processOne()).rejects.toThrow('ECONNREFUSED');
  });
});

describe('PrivateApiClient', () => {
  it('claim trả null khi 204 và gửi khóa nội bộ', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const client = new PrivateApiClient('http://x', 'key-123', fetchFn as unknown as typeof fetch);
    expect(await client.claim()).toBeNull();
    expect(fetchFn.mock.calls[0][1].headers['X-Internal-Key']).toBe('key-123');
  });

  it('ném lỗi kèm mã trạng thái khi private-api từ chối', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('nope', { status: 401 }));
    const client = new PrivateApiClient('http://x', 'bad', fetchFn as unknown as typeof fetch);
    await expect(client.claim()).rejects.toThrow(/401/);
  });
});
