import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/full-flow.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
    // Một luồng duy nhất: các bước phụ thuộc nhau và dùng chung dữ liệu.
    fileParallelism: false
  }
});
