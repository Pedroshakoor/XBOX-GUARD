import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
  coverage: {
    provider: 'v8',
    reporter: ['text', 'json-summary'],
    all: false,
    include: ['src/policy.ts', 'src/store.ts', 'src/redact.ts', 'src/audit.ts'],
    exclude: [],
  },
});