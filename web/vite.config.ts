// The React screens are built into public/apps/ (committed: the server has no build step): accounts-app.js and
// leads-app.js, with React and the libraries in one shared chunk (chunks/vendor.js). public/accounts.js and public/leads.js
// load them and mount them inside the ONE Desk page, so sign-in, the menu and the campus picker stay ONE Desk's.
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
    outDir: here('../public/apps'),
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    cssCodeSplit: true, // each screen set brings its own styles
    modulePreload: false,
    rollupOptions: {
      input: {
        'accounts-app': here('accounts/main.tsx'),
        'leads-app': here('leads/main.tsx'),
        'food-app': here('food/main.tsx'),
        'canteen-app': here('canteen/main.tsx'),
      },
      preserveEntrySignatures: 'exports-only', // mount() stays exported: the loaders import it
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name].js', // stable names: the service worker caches them (network first)
        assetFileNames: '[name][extname]',
        manualChunks: id =>
          /node_modules\/(react|react-dom|scheduler|@tanstack|react-router|cookie|set-cookie-parser)\/|\/web\/shared\//.test(id) ? 'vendor' : undefined,
      },
    },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
