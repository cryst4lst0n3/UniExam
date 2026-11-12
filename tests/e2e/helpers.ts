export const PUBLIC_URL = process.env.E2E_PUBLIC_URL ?? 'http://localhost:4000';
export const PRIVATE_URL = process.env.E2E_PRIVATE_URL ?? 'http://localhost:4001';

export interface Res<T = any> {
  status: number;
  body: T;
  raw: string;
}

async function call<T>(
  base: string,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {}
): Promise<Res<T>> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const raw = await res.text();
  let body: any;
  try {
    body = raw ? JSON.parse(raw) : undefined;
  } catch {
    body = undefined;
  }
  return { status: res.status, body, raw };
}

type Opts = { token?: string; body?: unknown };
export const pub = <T = any>(method: string, path: string, opts?: Opts) => call<T>(PUBLIC_URL, method, path, opts);
export const priv = <T = any>(method: string, path: string, opts?: Opts) => call<T>(PRIVATE_URL, method, path, opts);

export async function login(username: string, password: string): Promise<string> {
  const res = await pub('POST', '/auth/login', { body: { username, password } });
  if (res.status !== 200) throw new Error(`Đăng nhập ${username} thất bại: ${res.status} ${res.raw}`);
  return res.body.token as string;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Thử lại tới khi điều kiện đúng hoặc hết thời gian (ném lỗi kèm mô tả). */
export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | false>,
  timeoutMs = 60_000,
  everyMs = 500
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await sleep(everyMs);
  }
  throw new Error(`Hết thời gian chờ: ${what}${last ? ` (lỗi cuối: ${String(last)})` : ''}`);
}
