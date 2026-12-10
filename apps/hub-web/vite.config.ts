import { createRequire } from 'node:module';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const require = createRequire(import.meta.url);
const reactRoot = path.dirname(require.resolve('react/package.json'));

export default defineConfig(({ mode }) => {
  // Pacotes linkados fora de apps/hub-web (ex.: packages/web-core) não recebem
  // import.meta.env automaticamente — injeta process.env.* para getApiBaseUrl.
  const env = loadEnv(mode, process.cwd(), '');
  const apiUrl = env.VITE_API_URL || env.REACT_APP_API_URL || '';
  const supabaseUrl = env.VITE_SUPABASE_URL || env.REACT_APP_SUPABASE_URL || '';
  const supabaseAnon =
    env.VITE_SUPABASE_ANON_KEY || env.REACT_APP_SUPABASE_ANON_KEY || '';

  return {
  // Expõe também REACT_APP_* ao cliente (útil se copiares .env do CRA/frontend sem renomear para VITE_*).
  envPrefix: ['VITE_', 'REACT_APP_'],
  plugins: [react()],
  define: {
    'process.env.VITE_API_URL': JSON.stringify(apiUrl),
    'process.env.REACT_APP_API_URL': JSON.stringify(apiUrl),
    'process.env.EXPO_PUBLIC_API_URL': JSON.stringify(apiUrl),
    'process.env.VITE_SUPABASE_URL': JSON.stringify(supabaseUrl),
    'process.env.REACT_APP_SUPABASE_URL': JSON.stringify(supabaseUrl),
    'process.env.EXPO_PUBLIC_SUPABASE_URL': JSON.stringify(supabaseUrl),
    'process.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnon),
    'process.env.REACT_APP_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnon),
    'process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnon),
  },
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
    host: '127.0.0.1',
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
  };
});
