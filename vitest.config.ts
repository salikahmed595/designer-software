import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'],
    // the orchestrator tests write real job folders; on a machine busy with Photoshop/Illustrator 5 s is too short
    testTimeout: 20_000,
  },
});
