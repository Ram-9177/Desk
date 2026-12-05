// Unit and API tests (npm run test:unit): the server's TypeScript with Supertest (test/unit/), and the React screens
// with Testing Library in a browser-like page (web/**/*.test.tsx). The end-to-end suites (npm test) run as before.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'server', include: ['test/unit/**/*.test.ts'], environment: 'node', fileParallelism: false, testTimeout: 30000, hookTimeout: 60000 } },
      {
        plugins: [react()],
        test: { name: 'web', include: ['web/**/*.test.{ts,tsx}'], environment: 'jsdom', globals: true, setupFiles: ['web/test/setup.ts'] },
      },
    ],
  },
});
