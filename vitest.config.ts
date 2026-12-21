import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Neon is far away and can be asleep.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // All files share one database.
    fileParallelism: false,
  },
});
