import { defineConfig } from 'vite';

/** 기획 편집기 화면(로컬 전용, 5190). /api·/files는 편집기 서버(2590)로 넘긴다. */
const API = process.env.API_TARGET ?? 'http://127.0.0.1:2590';
export default defineConfig({
  root: 'web',
  server: { port: 5190, host: '127.0.0.1', strictPort: true, proxy: { '/api': API, '/files': API } },
  build: { target: 'es2022', outDir: '../dist', emptyOutDir: true },
});
