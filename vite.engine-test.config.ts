import { defineConfig } from 'vite';

export default defineConfig({
  root: 'tests/engine',
  base: './',
  build: { outDir: '../../dist/engine-test', emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 4000 },
});
