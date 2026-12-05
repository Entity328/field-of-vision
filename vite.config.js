import { defineConfig } from 'vite';

export default defineConfig({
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
