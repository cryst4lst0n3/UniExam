import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

/**
 * Kiểm thử cấp ứng dụng cho các luồng bị chặn TRƯỚC khi chạm DB (xác thực, validate),
 * nên không cần PostgreSQL. Phân quyền theo vai trò cần DB (kiểm tra tài khoản còn hoạt động)
 * nên được kiểm tra trong tests/e2e.
 */
interface ErrorBody {
  error: { code: string; message: string; details?: Array<{ field: string; message: string }> };
}

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

describe('public-api (không cần DB)', () => {
  it('đường dẫn không tồn tại trả JSON 404', async () => {
    const res = await fetch(`${base}/khong-co`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('đăng nhập sai định dạng trả 400 kèm chi tiết', async () => {
    const res = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '' })
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details?.map((d) => d.field)).toEqual(expect.arrayContaining(['username', 'password']));
  });

  it('JSON hỏng trả 400', async () => {
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    expect(res.status).toBe(400);
  });

  it('API cần đăng nhập trả 401 khi thiếu token', async () => {
    for (const path of ['/student/exams', '/teacher/questions', '/admin/users', '/auth/me']) {
      expect((await fetch(`${base}${path}`)).status).toBe(401);
    }
  });

  it('token sai trả 401', async () => {
    const res = await fetch(`${base}/student/exams`, { headers: { Authorization: 'Bearer abc.def.ghi' } });
    expect(res.status).toBe(401);
  });
});
