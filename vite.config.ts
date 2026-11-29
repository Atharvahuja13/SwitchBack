import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4174', changeOrigin: true },
      '/health': { target: 'http://127.0.0.1:4174', changeOrigin: true },
      '/preview': { target: 'http://127.0.0.1:4174', changeOrigin: true },
    },
  },
});
