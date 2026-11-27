#!/usr/bin/env node
// Ensures hand_landmarker.task is cached locally in public/mediapipe/ so Vite & Vercel Edge
// serve it with Brotli/gzip & immutable caching (instead of slow 12s cold downloads from GCS).
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const outDir = join(process.cwd(), 'public', 'mediapipe');
const outFile = join(outDir, 'hand_landmarker.task');

if (existsSync(outFile) && statSync(outFile).size > 1_000_000) {
  console.log('fetch-model: hand_landmarker.task cached');
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
console.log('fetch-model: downloading hand_landmarker.task...');
try {
  const res = await fetch(MODEL_URL, { signal: AbortSignal.timeout(45000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(outFile, buf);
  console.log(`fetch-model: saved ${(buf.length / 1024 / 1024).toFixed(2)} MB to public/mediapipe/hand_landmarker.task`);
} catch (err) {
  console.warn('fetch-model: failed (runtime will fall back to GCS CDN):', err?.message ?? err);
}
