import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { HttpError, errorHandler } from '../src/http';
import { createHealthHandler } from '../src/health';
import { createLogger } from '../src/logger';

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    }
  };
}

describe('errorHandler', () => {
  const handler = errorHandler(createLogger('test', 'error'));
  const req = { method: 'GET', path: '/x' } as Request;

  it('trả đúng mã cho HttpError', () => {
    const res = fakeRes();
    handler(new HttpError(409, 'trùng', 'DUP'), req, res as unknown as Response, vi.fn());
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'DUP', message: 'trùng' } });
  });

  it('trả 400 cho lỗi zod', () => {
    const res = fakeRes();
    const zodLike = Object.assign(new Error('x'), { name: 'ZodError', issues: [{ path: ['a', 0], message: 'sai' }] });
    handler(zodLike, req, res as unknown as Response, vi.fn());
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ error: { details: [{ field: 'a.0', message: 'sai' }] } });
  });

  it('không lộ chi tiết lỗi không xác định', () => {
    const res = fakeRes();
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    handler(new Error('mật khẩu db'), req, res as unknown as Response, vi.fn());
    spy.mockRestore();
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('mật khẩu db');
  });
});

describe('createHealthHandler', () => {
  it('200 khi mọi phụ thuộc hoạt động', async () => {
    const res = fakeRes();
    await createHealthHandler('svc', [{ name: 'db', check: async () => undefined }])({} as Request, res as unknown as Response, vi.fn());
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'svc', checks: { db: 'ok' } });
  });

  it('503 và nêu rõ phụ thuộc nào lỗi', async () => {
    const res = fakeRes();
    const failing = { name: 'db', check: async () => Promise.reject(new Error('refused')) };
    await createHealthHandler('svc', [failing])({} as Request, res as unknown as Response, vi.fn());
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', checks: { db: { status: 'down', error: 'refused' } } });
  });
});
