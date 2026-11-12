# Build từ thư mục gốc repo: docker build -f services/grading-worker/Dockerfile .
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY contracts/package.json contracts/
COPY packages/auth/package.json packages/auth/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/observability/package.json packages/observability/
COPY services/public-api/package.json services/public-api/
COPY services/private-api/package.json services/private-api/
COPY services/grading-worker/package.json services/grading-worker/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --no-audit --no-fund

COPY tsconfig.base.json ./
COPY contracts contracts
COPY packages/config packages/config
COPY packages/observability packages/observability
COPY services/grading-worker services/grading-worker

USER node
EXPOSE 4002
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4002/health >/dev/null || exit 1
CMD ["node_modules/.bin/tsx", "services/grading-worker/src/main.ts"]
