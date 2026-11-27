import { defineConfig } from 'vite';
import { weft } from '@ericrius1/weft/vite';

export default defineConfig({
  base: './',
  plugins: [weft({ sharedTypes: true })],
  build: {
    target: 'esnext',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  server: {
    host: '127.0.0.1',
    port: 5192,
    strictPort: true,
  },
});
