import { defineConfig, type Plugin } from 'vite';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weft } from '@ericrius1/weft/vite';

/** Serve & bundle @mediapipe/tasks-vision WASM directly from this origin (fast Brotli CDN, zero jsDelivr stalls) */
function mediapipeWasmPlugin(): Plugin {
  const wasmSrc = resolve(__dirname, 'node_modules/@mediapipe/tasks-vision/wasm');
  const serveWasm = (reqUrl: string | undefined) => {
    if (!reqUrl) return null;
    const clean = reqUrl.split('?')[0];
    const m = /\/mediapipe\/wasm\/([^/]+)$/.exec(clean);
    if (!m) return null;
    const file = join(wasmSrc, m[1]);
    if (!existsSync(file)) return null;
    return {
      file,
      type: file.endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8',
    };
  };

  return {
    name: 'magicsynth-mediapipe-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const hit = serveWasm(req.url);
        if (!hit) return next();
        res.setHeader('Content-Type', hit.type);
        res.end(readFileSync(hit.file));
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const hit = serveWasm(req.url);
        if (!hit) return next();
        res.setHeader('Content-Type', hit.type);
        res.end(readFileSync(hit.file));
      });
    },
    closeBundle() {
      const dst = resolve(__dirname, 'dist/mediapipe/wasm');
      mkdirSync(dst, { recursive: true });
      cpSync(wasmSrc, dst, { recursive: true });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [weft({ sharedTypes: true }), mediapipeWasmPlugin()],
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
