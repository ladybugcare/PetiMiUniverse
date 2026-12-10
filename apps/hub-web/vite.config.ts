import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const require = createRequire(import.meta.url);
const reactRoot = path.dirname(require.resolve('react/package.json'));

export default defineConfig(({ mode }) => ({
  // Expõe também REACT_APP_* ao cliente (útil se copiares .env do CRA/frontend sem renomear para VITE_*).
  envPrefix: ['VITE_', 'REACT_APP_'],
  plugins: [react()],
  // esbuild ≥0.28 (hoisted via tsx) não transforma destructuring para o target default do Vite (chrome87…).
  build: {
    target: 'esnext',
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'esnext',
    },
  },
  server: {
    port: 3002,
    strictPort: true,
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    alias: {
      '@petimi/fiscal-contracts': path.resolve(__dirname, '../../packages/fiscal-contracts/src'),
      '@petimi/web-core': path.resolve(__dirname, '../../packages/web-core/src'),
      '@petimi/hub-ui': path.resolve(__dirname, '../../packages/hub-ui/src'),
      react: path.join(reactRoot),
      'react-dom': path.dirname(require.resolve('react-dom/package.json')),
      'react/jsx-runtime': path.join(
        reactRoot,
        mode === 'development'
          ? 'cjs/react-jsx-runtime.development.js'
          : 'cjs/react-jsx-runtime.production.min.js',
      ),
      'react/jsx-dev-runtime': path.join(
        reactRoot,
        mode === 'development'
          ? 'cjs/react-jsx-dev-runtime.development.js'
          : 'cjs/react-jsx-dev-runtime.production.min.js',
      ),
    },
  },
}));
