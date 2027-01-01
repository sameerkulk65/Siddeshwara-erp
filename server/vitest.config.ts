import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './tests/setup.ts', fileParallelism: false, testTimeout: 60000, hookTimeout: 180000,
    env: { NODE_ENV: 'test', DATABASE_URL: `postgresql://erp:erp@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`, JWT_SECRET: 'test-secret-test-secret-test-secret-1234', UPLOAD_DIR: './.pgdata-test-uploads' },
  },
});
