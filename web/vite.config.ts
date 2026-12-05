import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Built for /v2/ beside the live desk while the rewrite goes in part by part (VITE_BASE=/ once it replaces it).
export default defineConfig({
  base: (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.VITE_BASE ?? '/',
  plugins: [react(), tailwindcss()],
  server: { port: 5180, proxy: { '/api': 'http://127.0.0.1:4310' } },
  test: { environment: 'jsdom', setupFiles: ['test/setup.ts'], globals: false },
});
