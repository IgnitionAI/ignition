import path from 'path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: process.env.DEMO_BASE ?? '/',
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 3025, host: '127.0.0.1' },
  plugins: [react()],
  resolve: {
    alias: {
      '@ignitionai/core': path.resolve(__dirname, '../core/src/index.ts'),
      '@ignitionai/jepa/runtime': path.resolve(__dirname, '../jepa/src/runtime/index.ts'),
      '@ignitionai/jepa': path.resolve(__dirname, '../jepa/src/index.ts'),
      '@tensorflow/tfjs-node': '@tensorflow/tfjs',
    },
  },
  optimizeDeps: { exclude: ['@tensorflow/tfjs-node'] },
  test: { root: '.' },
});
