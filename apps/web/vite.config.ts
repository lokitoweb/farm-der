import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@dermofarm/tokens': fileURLToPath(new URL('../../packages/tokens/dist', import.meta.url)),
    },
  },
  server: {
    port: 5190,
    strictPort: true,
    // Web y API por el mismo origen: así un túnel (Cloudflare) expone una sola URL https
    // y no hay CORS ni cookies entre dominios. En producción lo hace Caddy igual.
    // API_PROXY apunta la web a otra API (la de pruebas, 3022) sin tocar la base de uso diario.
    proxy: { '/api': { target: process.env.API_PROXY ?? 'http://127.0.0.1:3021', xfwd: true } },
    allowedHosts: ['.trycloudflare.com', '.cfargotunnel.com', '.lhr.life', '.pinggy.link', '.pinggy.online', '.pinggy.io', '.pinggy-free.link', '.pinggy.net', '.serveo.net', '.serveousercontent.com'],
    // OneDrive crea carpetas *.tmpdir al sincronizar; si Vite las vigila, el proceso cae con EBUSY.
    watch: {
      // Las carpetas dist/ se ignoran, salvo la de los tokens de diseño: si no, un cambio en tokens.json no llega a la web.
      ignored: ['**/*.tmpdir/**', '**/node_modules/**', '**/.pnpm-store/**', (p: string) => /[\\/]dist[\\/]/.test(p) && !/packages[\\/]tokens[\\/]dist/.test(p)],
    },
  },
});
