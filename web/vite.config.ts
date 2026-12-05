// The React screens are built into public/accounts-app/ (committed: the server has no build step). public/accounts.js
// loads accounts-app.js and mounts it inside the ONE Desk page, so sign-in, the menu and the campus picker stay ONE Desk's.
//   npm run build:web      after changing anything in web/
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  build: {
    outDir: here('../public/accounts-app'),
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    lib: { entry: here('accounts/main.tsx'), formats: ['es'], fileName: () => 'accounts-app.js', cssFileName: 'accounts-app' },
    rollupOptions: { output: { chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: '[name][extname]' } },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
