import { defineConfig } from 'vite';

export default defineConfig({
  root: 'probe',
  base: './',
  build: { outDir: '../dist/probe', emptyOutDir: true, target: 'es2023' },
});
