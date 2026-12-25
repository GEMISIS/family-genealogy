import { defineConfig } from 'vitest/config';

// A hosted CI runner has a few cores and limited memory, and every test file starts its own database:
// two files at a time there, and more patience for each test.
const ci = process.env.CI === 'true';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    environment: 'node',
    testTimeout: ci ? 90000 : 20000,
    hookTimeout: ci ? 90000 : 20000,
    ...(ci ? { maxWorkers: 2 } : {}),
  },
});
