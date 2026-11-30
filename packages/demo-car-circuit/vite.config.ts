import path from 'path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src',
  base: process.env.DEMO_BASE ?? '/',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/index.html'),
        // RL 3: same frozen policy on the training circuit and on the unseen circuit.
        generalisation: path.resolve(__dirname, 'src/generalisation.html'),
      },
    },
  },
  server: { port: 3020, host: "127.0.0.1" },
  plugins: [react()],
  resolve: {
    alias: {
      '@ignitionai/backend-tfjs': path.resolve(__dirname, '../backend-tfjs/src'),
      '@ignitionai/core': path.resolve(__dirname, '../core/src'),
      '@tensorflow/tfjs-node': '@tensorflow/tfjs',
    },
  },
  optimizeDeps: { exclude: ['@tensorflow/tfjs-node'] },
  // vitest hérite de root:'src' — les tests vivent dans test/.
  test: { root: '.' },
});