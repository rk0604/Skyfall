import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    // three.js alone is ~550 kB minified; that's expected for this project.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: 'index.html',
        modelViewer: 'model-viewer.html',
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    maxWorkers: 4,
  },
});
