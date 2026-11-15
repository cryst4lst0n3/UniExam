import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/python-web.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 30_000,
    fileParallelism: false
  }
});
