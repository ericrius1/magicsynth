// MediaPipe Hands (@mediapipe/tasks-vision) with GPU delegate + One-Euro adaptive filtering
// Runs completely off-DOM (no <video> attached to the document) and uploads live frames to WebGPU.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandTip, TrackedHand } from '../types';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const TIP_INDICES = [4, 8, 12, 16, 20] as const;

// One-Euro Filter for silky jitter-free stillness AND zero-lag fast strumming
class OneEuro1D {
  private xPrev = 0;
  private dxPrev = 0;
  private initialized = false;

  constructor(private minCutoff = 1.8, private beta = 0.08, private dCutoff = 1.0) {}

  reset(v?: number) {
    if (v === undefined) {
      this.initialized = false;
    } else {
      this.xPrev = v;
      this.dxPrev = 0;
      this.initialized = true;
    }
  }

  filter(x: number, dt: number): number {
    if (!this.initialized || dt <= 1e-5) {
      this.xPrev = x;
      this.dxPrev = 0;
      this.initialized = true;
      return x;
    }
    const alphaD = this.alpha(this.dCutoff, dt);
    const dx = (x - this.xPrev) / dt;
    const dxHat = alphaD * dx + (1 - alphaD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const alphaX = this.alpha(cutoff, dt);
    const xHat = alphaX * x + (1 - alphaX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
}

interface HandFilterBank {
  x: OneEuro1D[];
  y: OneEuro1D[];
  z: OneEuro1D[];
  prevTips: Array<[number, number]>;
  prevPinching: boolean;
  lastSeen: number;
}

function makeFilterBank(): HandFilterBank {
  return {
    x: Array.from({ length: 21 }, () => new OneEuro1D(2.2, 18.0, 1.5)),
    y: Array.from({ length: 21 }, () => new OneEuro1D(2.2, 18.0, 1.5)),
    z: Array.from({ length: 21 }, () => new OneEuro1D(1.5, 6.0, 1.0)),
    prevTips: Array.from({ length: 5 }, () => [0, 0]),
    prevPinching: false,
    lastSeen: -10,
  };
}

function emptyHand(id: number): TrackedHand {
  return {
    id,
    handedness: id === 0 ? 'Right' : 'Left',
    landmarks: Array.from({ length: 21 }, () => [0, 0, 0]),
    palmX: 0.5,
    palmY: 0.5,
    palmZ: 0,
    palmOpen: 0,
    pinchDist: 1,
    pinching: false,
    pinchJustStarted: false,
    pinchJustEnded: false,
    pinchX: 0.5,
    pinchY: 0.5,
    velocity: 0,
    tips: TIP_INDICES.map((_, fi) => ({
      x: 0.5,
      y: 0.5,
      z: 0,
      prevX: 0.5,
      prevY: 0.5,
      vx: 0,
      vy: 0,
      finger: fi,
      pinching: false,
    })),
    active: false,
    confidence: 0,
  };
}

export type TrackerState = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  private lastCamFrameSec = -1;
  private filters: [HandFilterBank, HandFilterBank] = [makeFilterBank(), makeFilterBank()];
  private prevSlots: Array<{ x: number; y: number; active: boolean }> = [
    { x: 0.35, y: 0.5, active: false },
    { x: 0.65, y: 0.5, active: false },
  ];

  readonly hands: [TrackedHand, TrackedHand] = [emptyHand(0), emptyHand(1)];
  state: TrackerState = 'idle';
  statusMessage = 'Click to enable webcam & audio';
  camWidth = 640;
  camHeight = 480;
  trackingFps = 0;

  private detectCount = 0;
  private fpsAccumTime = 0;
  private startPromise: Promise<void> | null = null;

  get videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  get videoReady(): boolean {
    return !!(this.video && this.video.readyState >= 2 && this.video.videoWidth > 0);
  }

  async start(): Promise<void> {
    if (this.state === 'ready') return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.initInternal();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async initInternal(): Promise<void> {
    this.state = 'loading';
    this.statusMessage = 'Opening camera & MediaPipe GPU...';

    // 1. Open webcam off-DOM (optimized resolution for M3 Max FaceTime HD 60fps low latency)
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera API unavailable (use HTTPS or localhost)');
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 960, max: 1280 },
          height: { ideal: 540, max: 720 },
          frameRate: { ideal: 60, min: 30 },
        },
        audio: false,
      });

      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = this.stream;
      await video.play();
      this.video = video;
      this.camWidth = video.videoWidth || 960;
      this.camHeight = video.videoHeight || 540;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('permission') ? 'denied' : 'error';
      this.statusMessage = this.state === 'denied'
        ? 'Camera blocked — play with mouse or keyboard'
        : 'No webcam found — play with mouse or keyboard';
      console.warn('[MagicSynth] Camera unavailable:', err);
      return;
    }

    // 2. Load MediaPipe HandLandmarker with GPU delegate (graceful CPU fallback)
    try {
      this.statusMessage = 'Loading HandLandmarker GPU...';
      const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
      } catch (gpuErr) {
        console.warn('[MagicSynth] GPU delegate fallback to CPU:', gpuErr);
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
      }
      this.state = 'ready';
      this.statusMessage = 'Hands ready';
    } catch (err) {
      console.error('[MagicSynth] MediaPipe load failed:', err);
      this.state = 'error';
      this.statusMessage = 'Hand model offline — play with mouse or keys';
    }
  }

  /**
   * Run MediaPipe detection ONLY when a new camera frame arrives (preserves 120fps WebGPU render loop!).
   * Returns true if a new video frame was available (caller can upload it to the WebGPU camera texture).
   */
  update(nowSec: number, dt: number, screenAspect: number): boolean {
    // Clear edge flags each render frame
    for (const h of this.hands) {
      h.pinchJustStarted = false;
      h.pinchJustEnded = false;
    }

    if (!this.video || this.video.readyState < 2 || this.video.videoWidth === 0) {
      this.hands[0].active = false;
      this.hands[1].active = false;
      return false;
    }

    const vTime = this.video.currentTime;
    const hasNewFrame = vTime !== this.lastVideoTime;
    if (!hasNewFrame) {
      // Gently decay velocities between camera frames while keeping positions fresh
      for (const h of this.hands) {
        if (h.active && nowSec - this.filters[h.id].lastSeen > 0.25) {
          h.active = false;
        }
      }
      return false;
    }
    this.lastVideoTime = vTime;
    const camDt = this.lastCamFrameSec >= 0
      ? Math.max(0.008, Math.min(0.1, nowSec - this.lastCamFrameSec))
      : 1 / 30;
    this.lastCamFrameSec = nowSec;
    this.camWidth = this.video.videoWidth;
    this.camHeight = this.video.videoHeight;

    if (!this.landmarker) return true;

    const result = this.landmarker.detectForVideo(this.video, performance.now());
    this.detectCount++;
    this.fpsAccumTime += camDt;
    if (this.fpsAccumTime >= 0.6) {
      this.trackingFps = Math.round(this.detectCount / this.fpsAccumTime);
      this.detectCount = 0;
      this.fpsAccumTime = 0;
    }

    const rawHands = result.landmarks ?? [];
    const camAspect = this.camWidth / Math.max(this.camHeight, 1);

    // Map camera normalized coordinates into cover-fitted mirrored screen UV [0..1]
    // so hand landmarks align 1:1 with the mirrored webcam aura in backdrop.wgsl!
    const mapCoord = (rx: number, ry: number): [number, number] => {
      let cx = 1.0 - rx - 0.5; // mirrored horizontally
      let cy = ry - 0.5;
      if (screenAspect > camAspect) {
        cy *= screenAspect / Math.max(camAspect, 1e-4);
      } else {
        cx *= camAspect / Math.max(screenAspect, 1e-4);
      }
      return [cx + 0.5, cy + 0.5];
    };

    // Match detected hands to persistent slots [0, 1] by nearest palm position to prevent slot swapping!
    const detected = rawHands.slice(0, 2).map((lms, idx) => {
      const [px, py] = mapCoord(lms[9].x, lms[9].y);
      const label = result.handedness?.[idx]?.[0]?.categoryName;
      // Since video is mirrored, MediaPipe 'Left' corresponds to user's visual right hand
      const handedness: 'Left' | 'Right' = label === 'Left' ? 'Right' : 'Left';
      const score = result.handedness?.[idx]?.[0]?.score ?? 0.9;
      return { lms, px, py, handedness, score };
    });

    const assignment: Array<typeof detected[number] | null> = [null, null];
    if (detected.length === 1) {
      const d = detected[0];
      const d0 = this.prevSlots[0].active ? Math.hypot(d.px - this.prevSlots[0].x, d.py - this.prevSlots[0].y) : 10;
      const d1 = this.prevSlots[1].active ? Math.hypot(d.px - this.prevSlots[1].x, d.py - this.prevSlots[1].y) : 10;
      if (d1 < d0 && d1 < 0.35) assignment[1] = d;
      else assignment[0] = d;
    } else if (detected.length === 2) {
      const [a, b] = detected;
      const costSame =
        (this.prevSlots[0].active ? Math.hypot(a.px - this.prevSlots[0].x, a.py - this.prevSlots[0].y) : Math.abs(a.px - 0.35)) +
        (this.prevSlots[1].active ? Math.hypot(b.px - this.prevSlots[1].x, b.py - this.prevSlots[1].y) : Math.abs(b.px - 0.65));
      const costSwap =
        (this.prevSlots[0].active ? Math.hypot(b.px - this.prevSlots[0].x, b.py - this.prevSlots[0].y) : Math.abs(b.px - 0.35)) +
        (this.prevSlots[1].active ? Math.hypot(a.px - this.prevSlots[1].x, a.py - this.prevSlots[1].y) : Math.abs(a.px - 0.65));
      if (costSwap < costSame) {
        assignment[0] = b;
        assignment[1] = a;
      } else {
        assignment[0] = a;
        assignment[1] = b;
      }
    }

    const filterDt = camDt;

    for (let s = 0; s < 2; s++) {
      const det = assignment[s];
      const hand = this.hands[s];
      const bank = this.filters[s];

      if (!det) {
        if (nowSec - bank.lastSeen > 0.16) {
          if (hand.pinching) {
            hand.pinching = false;
            hand.pinchJustEnded = true;
          }
          hand.active = false;
          this.prevSlots[s].active = false;
          bank.prevPinching = false;
        }
        continue;
      }

      const wasActive = hand.active;
      bank.lastSeen = nowSec;
      hand.active = true;
      hand.handedness = det.handedness;
      hand.confidence = det.score;

      // Filter all 21 landmarks
      for (let i = 0; i < 21; i++) {
        const [mx, my] = mapCoord(det.lms[i].x, det.lms[i].y);
        const mz = det.lms[i].z;
        if (!wasActive) {
          bank.x[i].reset(mx);
          bank.y[i].reset(my);
          bank.z[i].reset(mz);
          hand.landmarks[i][0] = mx;
          hand.landmarks[i][1] = my;
          hand.landmarks[i][2] = mz;
        } else {
          hand.landmarks[i][0] = bank.x[i].filter(mx, filterDt);
          hand.landmarks[i][1] = bank.y[i].filter(my, filterDt);
          hand.landmarks[i][2] = bank.z[i].filter(mz, filterDt);
        }
      }

      // Palm center (average of wrist 0 and MCP knuckles 5, 9, 13, 17)
      const lm = hand.landmarks;
      const oldPalmX = hand.palmX;
      const oldPalmY = hand.palmY;
      hand.palmX = (lm[0][0] + lm[5][0] + lm[9][0] + lm[13][0] + lm[17][0]) * 0.2;
      hand.palmY = (lm[0][1] + lm[5][1] + lm[9][1] + lm[13][1] + lm[17][1]) * 0.2;
      hand.palmZ = (lm[0][2] + lm[9][2]) * 0.5;
      hand.velocity = wasActive ? Math.hypot(hand.palmX - oldPalmX, hand.palmY - oldPalmY) / filterDt : 0;

      this.prevSlots[s].x = hand.palmX;
      this.prevSlots[s].y = hand.palmY;
      this.prevSlots[s].active = true;

      // Scale-normalized hand size (wrist 0 to middle MCP 9) for aspect-independent gestures
      const handScale = Math.max(
        Math.hypot((lm[9][0] - lm[0][0]) * screenAspect, lm[9][1] - lm[0][1]),
        0.05,
      );

      // Palm openness (average fingertip distance from palm normalized by handScale)
      let tipSpread = 0;
      for (const ti of TIP_INDICES) {
        tipSpread += Math.hypot((lm[ti][0] - hand.palmX) * screenAspect, lm[ti][1] - hand.palmY);
      }
      const rawOpen = (tipSpread / 5 / handScale - 0.62) / 0.88;
      hand.palmOpen = Math.max(0, Math.min(1, rawOpen));

      // Pinch detection with hysteresis (thumb tip 4 vs index tip 8)
      const pinchRaw = Math.hypot((lm[4][0] - lm[8][0]) * screenAspect, lm[4][1] - lm[8][1]) / handScale;
      hand.pinchDist = pinchRaw;
      const pinchThreshold = bank.prevPinching ? 0.52 : 0.38;
      const isPinching = pinchRaw < pinchThreshold;
      hand.pinchJustStarted = isPinching && !bank.prevPinching;
      hand.pinchJustEnded = !isPinching && bank.prevPinching;
      hand.pinching = isPinching;
      bank.prevPinching = isPinching;
      hand.pinchX = (lm[4][0] + lm[8][0]) * 0.5;
      hand.pinchY = (lm[4][1] + lm[8][1]) * 0.5;

      // Update all 5 fingertips with previous positions for exact segment-string crossing!
      for (let fi = 0; fi < 5; fi++) {
        const ti = TIP_INDICES[fi];
        const tx = lm[ti][0];
        const ty = lm[ti][1];
        const tz = lm[ti][2];
        const tip: HandTip = hand.tips[fi];
        if (!wasActive) {
          tip.prevX = tx;
          tip.prevY = ty;
          tip.vx = 0;
          tip.vy = 0;
        } else {
          tip.prevX = bank.prevTips[fi][0];
          tip.prevY = bank.prevTips[fi][1];
          tip.vx = (tx - tip.prevX) / filterDt;
          tip.vy = (ty - tip.prevY) / filterDt;
        }
        tip.x = tx;
        tip.y = ty;
        tip.z = tz;
        tip.pinching = isPinching && (fi === 0 || fi === 1);
        bank.prevTips[fi][0] = tx;
        bank.prevTips[fi][1] = ty;
      }
    }

    return true;
  }

  dispose() {
    this.landmarker?.close();
    this.landmarker = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    this.video = null;
    this.state = 'idle';
  }
}
