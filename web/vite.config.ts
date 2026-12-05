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
  root: here('.'),
  publicDir: false,
  base: './',
  build: {
    outDir: here('../public/accounts-app'),
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: here('accounts/main.tsx'),
      preserveEntrySignatures: 'exports-only', // mount() stays exported: public/accounts.js imports it
      output: { entryFileNames: 'accounts-app.js', chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: 'accounts-app[extname]' },
    },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
