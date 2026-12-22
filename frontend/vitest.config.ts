import { defineConfig } from 'vitest/config';

// Unit tests for the app's own logic and its build, run in Node.
export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
  },
});
