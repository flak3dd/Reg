import { defineConfig } from 'vitest/config';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules', 'dist', 'venv', 'ppsr/venv'],
    setupFiles: ['tests/setup.ts'],
    hookTimeout: 10000,
    testTimeout: 15000,
    teardownTimeout: 10000,
    // Single worker + forks avoids Node 26 thread-pool OOM when loading automation modules
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
});
