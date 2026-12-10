import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Backend address on the host; the dev server proxies API and WebSocket traffic to it. */
const BACKEND_TARGET = 'http://localhost:3000';

/** Backend WebSocket address for the telemetry stream. */
const BACKEND_WS_TARGET = 'ws://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: BACKEND_TARGET,
        changeOrigin: true,
      },
      '/ws': {
        target: BACKEND_WS_TARGET,
        ws: true,
      },
    },
  },
});
