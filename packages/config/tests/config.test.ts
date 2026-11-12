import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src';

describe('loadConfig', () => {
  it('dùng giá trị mặc định khi phát triển', () => {
    const cfg = loadConfig({});
    expect(cfg.publicApiPort).toBe(4000);
    expect(cfg.isProduction).toBe(false);
  });

  it('ép kiểu số từ chuỗi', () => {
    expect(loadConfig({ PUBLIC_API_PORT: '5000' }).publicApiPort).toBe(5000);
  });

  it('bỏ qua biến rỗng và dùng mặc định', () => {
    expect(loadConfig({ PUBLIC_API_PORT: '' }).publicApiPort).toBe(4000);
  });

  it('báo lỗi khi giá trị không hợp lệ', () => {
    expect(() => loadConfig({ PUBLIC_API_PORT: 'abc' })).toThrow(/PUBLIC_API_PORT/);
  });

  it('bỏ dấu / ở cuối địa chỉ dịch vụ', () => {
    expect(loadConfig({ PRIVATE_API_URL: 'http://private-api:4001/' }).privateApiUrl).toBe('http://private-api:4001');
  });

  it('từ chối khóa bí mật mặc định ở production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
  });

  it('chấp nhận production khi đã đặt khóa', () => {
    const cfg = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'x'.repeat(40),
      INTERNAL_API_KEY: 'a-real-internal-key'
    });
    expect(cfg.isProduction).toBe(true);
  });
});
