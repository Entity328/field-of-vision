import { defineConfig } from 'vite';

export default defineConfig({
  // The game server owns /api and /ws; during `npm run dev` the Vite dev server
  // proxies them, so accounts and multiplayer work while the client hot reloads.
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:4173', changeOrigin: false },
      '/ws': { target: 'ws://127.0.0.1:4173', ws: true },
    },
  },
  build: {
    // The app code is small; three.js is the whole bundle. Splitting it into
    // its own chunk keeps the game code cacheable across releases and lets the
    // renderer be cached for far longer than the county's own logic.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          return undefined;
        },
      },
    },
    cssMinify: 'lightningcss',
    chunkSizeWarningLimit: 700,
  },
});
