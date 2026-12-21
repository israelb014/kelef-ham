import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
export default defineConfig({
  root: 'web',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', rollupOptions: { input: { main: resolve('web/index.html'), download: resolve('web/download.html') } } },
  server: { port: 5199 },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
} as never);
