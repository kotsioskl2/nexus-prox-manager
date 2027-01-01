/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/',
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    globals: true,
    css: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8091',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    // The bundled libraries ask for their licenses to be passed on. The Settings page links to this list.
    license: { fileName: 'third-party-licenses.txt' },
    rollupOptions: {
      output: {
        manualChunks: {
          charts: ['recharts'],
          terminal: ['@xterm/xterm', '@xterm/addon-fit'],
          icons: ['lucide-react'],
        },
      },
    },
  },
});
