import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { HttpError } from '@uniexam/observability';
import { authorize, createAuthenticate, hashPassword, requireInternalKey, signToken, verifyPassword, verifyToken } from '../src';

const SECRET = 'a-test-secret-with-enough-length';
const payload = { sub: 'u1', role: 'student' as const, username: 'sv001', name: 'Sinh Viên' };

function run(mw: ReturnType<typeof createAuthenticate>, headers: Record<string, string>) {
  const req = { headers } as unknown as Request;
  return new Promise<{ err?: unknown; req: Request }>((resolve) => {
    void mw(req, {} as Response, (err?: unknown) => resolve({ err, req }));
  });
}

describe('jwt', () => {
  it('ký rồi xác thực lại được', () => {
    const token = signToken(payload, SECRET, '1h');
    expect(verifyToken(token, SECRET)).toMatchObject(payload);
  });

  it('từ chối sai khóa', () => {
    const token = signToken(payload, SECRET, '1h');
    expect(() => verifyToken(token, 'another-secret-another-secret')).toThrow();
  });

  it('từ chối token hết hạn', () => {
    const token = signToken(payload, SECRET, '-10s');
    expect(() => verifyToken(token, SECRET)).toThrow();
  });
});

describe('password', () => {
  it('băm và kiểm tra mật khẩu', async () => {
    const hash = await hashPassword('mat-khau-1');
    expect(hash).not.toContain('mat-khau-1');
    expect(await verifyPassword('mat-khau-1', hash)).toBe(true);
    expect(await verifyPassword('sai', hash)).toBe(false);
  });
});

describe('authenticate', () => {
  it('gắn req.user khi token hợp lệ', async () => {
    const mw = createAuthenticate({ secret: SECRET });
    const token = signToken(payload, SECRET, '1h');
    const { err, req } = await run(mw, { authorization: `Bearer ${token}` });
    expect(err).toBeUndefined();
    expect(req.user).toMatchObject({ id: 'u1', role: 'student' });
  });

  it('401 khi thiếu token', async () => {
    const { err } = await run(createAuthenticate({ secret: SECRET }), {});
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(401);
  });

  it('401 khi tài khoản đã bị khóa dù token còn hạn', async () => {
    const mw = createAuthenticate({ secret: SECRET, isActive: async () => false });
    const token = signToken(payload, SECRET, '1h');
    const { err } = await run(mw, { authorization: `Bearer ${token}` });
    expect((err as HttpError).status).toBe(401);
  });

  it('nhớ kết quả kiểm tra tài khoản trong thời gian ngắn', async () => {
    const isActive = vi.fn(async () => true);
    const mw = createAuthenticate({ secret: SECRET, isActive, activeCacheMs: 60_000 });
    const headers = { authorization: `Bearer ${signToken(payload, SECRET, '1h')}` };
    await run(mw, headers);
    await run(mw, headers);
    expect(isActive).toHaveBeenCalledTimes(1);
  });
});

describe('authorize', () => {
  const call = (role: 'student' | 'teacher' | 'admin' | undefined, ...allowed: Array<'student' | 'teacher' | 'admin'>) => {
    const next = vi.fn();
    const req = { user: role ? { id: '1', role, username: 'x', name: 'x' } : undefined } as unknown as Request;
    authorize(...allowed)(req, {} as Response, next);
    return next.mock.calls[0]?.[0] as HttpError | undefined;
  };

  it('cho phép đúng vai trò', () => expect(call('teacher', 'teacher', 'admin')).toBeUndefined());
  it('403 khi sai vai trò', () => expect(call('student', 'teacher')?.status).toBe(403));
  it('401 khi chưa xác thực', () => expect(call(undefined, 'teacher')?.status).toBe(401));
});

describe('requireInternalKey', () => {
  const call = (key: string | undefined) => {
    const next = vi.fn();
    requireInternalKey('secret-key-123')({ headers: key ? { 'x-internal-key': key } : {} } as unknown as Request, {} as Response, next);
    return next.mock.calls[0]?.[0] as HttpError | undefined;
  };

  it('chấp nhận đúng khóa', () => expect(call('secret-key-123')).toBeUndefined());
  it('từ chối sai khóa hoặc thiếu khóa', () => {
    expect(call('wrong-key-12345')?.status).toBe(401);
    expect(call(undefined)?.status).toBe(401);
  });
});
