import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Khi dev, giả lập reverse proxy của production (infra/docker/nginx.conf):
//   /api       -> public-api
//   /exam-api  -> private-api
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.PUBLIC_API_URL ?? 'http://localhost:4000',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, '')
      },
      '/exam-api': {
        target: process.env.PRIVATE_API_URL ?? 'http://localhost:4001',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/exam-api/, '')
      }
    }
  },
  test: {
    environment: 'node'
  }
});
