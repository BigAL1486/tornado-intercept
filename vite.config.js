import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build` emits one self-contained dist/index.html: no CDN, no external assets,
// so it can be dropped on any static host or opened from a subfolder.
export default defineConfig({
  base: './',
  server: { port: 5183, strictPort: true, hmr: false, watch: { ignored: ['**/shots/**', '**/dist/**'] } },
  build: { target: 'es2022', assetsInlineLimit: 1e8, chunkSizeWarningLimit: 4000 },
  plugins: [viteSingleFile()],
});
