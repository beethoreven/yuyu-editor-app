import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist/app', emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 4000 },
  test: { include: ['tests/*.test.ts'] },
} as Parameters<typeof defineConfig>[0]);
