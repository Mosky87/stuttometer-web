import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// GitHub Pages serves this project under /stuttometer-web/.
// Override with VITE_BASE=/ when deploying to a root domain.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/stuttometer-web/',
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
  },
});
