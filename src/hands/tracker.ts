// MediaPipe Hands (@mediapipe/tasks-vision) with GPU delegate, background preloading,
// One-Euro adaptive filtering, and geometric 5-finger chord gesture classification.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandGestureId, HandTip, TrackedHand } from '../types';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const HAND_MODEL_CDN =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const TIP_INDICES = [4, 8, 12, 16, 20] as const;
const GESTURE_HOLD_THRESHOLD = 0.095; // ~95ms (~3 frames) steady hold prevents misfires during fast strums

class OneEuro1D {
  private xPrev = 0;
  private dxPrev = 0;
  private initialized = false;

  constructor(private minCutoff = 2.6, private beta = 22.0, private dCutoff = 1.5) {}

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
  rawGesture: HandGestureId;
  rawHoldSec: number;
  lockedGesture: HandGestureId;
}

function makeFilterBank(): HandFilterBank {
  return {
    x: Array.from({ length: 21 }, () => new OneEuro1D(2.6, 22.0, 1.5)),
    y: Array.from({ length: 21 }, () => new OneEuro1D(2.6, 22.0, 1.5)),
    z: Array.from({ length: 21 }, () => new OneEuro1D(1.5, 6.0, 1.0)),
    prevTips: Array.from({ length: 5 }, () => [0, 0]),
    prevPinching: false,
    lastSeen: -10,
    rawGesture: 'none',
    rawHoldSec: 0,
    lockedGesture: 'none',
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
    fingersUp: [false, false, false, false, false],
    gesture: 'none',
    stableGesture: 'none',
    gestureHoldSec: 0,
    gestureJustActivated: false,
  };
}

/**
 * Rotation- and distance-invariant finger-extension + hand-gesture classifier.
 * Uses aspect-corrected wrist-to-tip vs wrist-to-PIP ratios so gestures work cleanly
 * regardless of left/right handedness, tilt, or distance from the camera.
 */
function classifyHandGesture(
  lm: ReadonlyArray<[number, number, number]>,
  palmX: number,
  palmY: number,
  handScale: number,
  screenAspect: number,
): { fingersUp: [boolean, boolean, boolean, boolean, boolean]; gesture: HandGestureId } {
  const dist = (ax: number, ay: number, bx: number, by: number) =>
    Math.hypot((ax - bx) * screenAspect, ay - by);

  const wristX = lm[0][0];
  const wristY = lm[0][1];

  const fingerExtended = (pipIdx: number, tipIdx: number): boolean => {
    const dWristTip = dist(wristX, wristY, lm[tipIdx][0], lm[tipIdx][1]);
    const dWristPip = dist(wristX, wristY, lm[pipIdx][0], lm[pipIdx][1]);
    const dPalmTip = dist(palmX, palmY, lm[tipIdx][0], lm[tipIdx][1]);
    const dPalmPip = dist(palmX, palmY, lm[pipIdx][0], lm[pipIdx][1]);
    return dWristTip > dWristPip * 1.15 && dPalmTip > dPalmPip * 1.14;
  };

  // Thumb extends away from pinky MCP (17) and index MCP (5)
  const dThumbPinky = dist(lm[4][0], lm[4][1], lm[17][0], lm[17][1]);
  const dThumbMcpPinky = dist(lm[2][0], lm[2][1], lm[17][0], lm[17][1]);
  const dThumbIndexMcp = dist(lm[4][0], lm[4][1], lm[5][0], lm[5][1]);
  const thumbUp = dThumbPinky > dThumbMcpPinky * 1.12 && dThumbIndexMcp > handScale * 0.42;

  const indexUp = fingerExtended(6, 8);
  const middleUp = fingerExtended(10, 12);
  const ringUp = fingerExtended(14, 16);
  const pinkyUp = fingerExtended(18, 20);

  const fingersUp: [boolean, boolean, boolean, boolean, boolean] = [
    thumbUp,
    indexUp,
    middleUp,
    ringUp,
    pinkyUp,
  ];

  // Unmistakable mutually exclusive chord signs:
  // 1. Fist (0 fingers up — resets gesture lock so you can re-trigger the same chord rhythmically!)
  if (!indexUp && !middleUp && !ringUp && !pinkyUp && !thumbUp) {
    return { fingersUp, gesture: 'fist' };
  }
  // 2. Shaka / Hang Loose (thumb + pinky only)
  if (thumbUp && !indexUp && !middleUp && !ringUp && pinkyUp) {
    return { fingersUp, gesture: 'shaka' };
  }
  // 3. Peace Sign (index + middle only; thumb relaxed or tucked both accepted!)
  if (indexUp && middleUp && !ringUp && !pinkyUp) {
    return { fingersUp, gesture: 'peace' };
  }
  // 4. Rock / Horns (index + pinky; thumb optional so both devil-horns and ILY work!)
  if (indexUp && !middleUp && !ringUp && pinkyUp) {
    return { fingersUp, gesture: 'horns' };
  }
  // 5. Three Fingers (index + middle + ring)
  if (indexUp && middleUp && ringUp && !pinkyUp) {
    return { fingersUp, gesture: 'three' };
  }
  // 6. Open Palm (all 4 main fingers + thumb extended)
  if (thumbUp && indexUp && middleUp && ringUp && pinkyUp) {
    return { fingersUp, gesture: 'palm' };
  }

  return { fingersUp, gesture: 'none' };
}

export type TrackerState = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private modelPromise: Promise<HandLandmarker> | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  private lastCamFrameSec = -1;
  private lastTimestampMs = 0;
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
  private fpsWindowStartMs = 0;
  private startPromise: Promise<void> | null = null;

  get videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  get videoReady(): boolean {
    return !!(this.video && this.video.readyState >= 2 && this.video.videoWidth > 0);
  }

  /**
   * Kick off MediaPipe WASM + hand_landmarker.task download & compilation immediately on page load
   * so clicking "BEGIN WITH WEBCAM" activates hand tracking almost instantaneously!
   */
  preload(): void {
    if (!this.modelPromise && !this.landmarker) {
      this.modelPromise = this.loadModel().catch((err) => {
        this.modelPromise = null;
        throw err;
      });
      // Silence unhandled rejection if user plays without webcam
      this.modelPromise.catch(() => undefined);
    }
  }

  private async loadModel(): Promise<HandLandmarker> {
    if (this.landmarker) return this.landmarker;

    // Prefer same-origin Brotli-compressed WASM & model (fast Vercel Edge / local dev), fall back to CDN
    const localWasm = new URL('./mediapipe/wasm', window.location.href).href;
    const localModel = new URL('./mediapipe/hand_landmarker.task', window.location.href).href;

    let vision;
    try {
      vision = await FilesetResolver.forVisionTasks(localWasm);
    } catch {
      vision = await FilesetResolver.forVisionTasks(WASM_CDN);
    }

    // Check if local cached model exists; otherwise fall back to GCS CDN
    let modelUrl = HAND_MODEL_CDN;
    try {
      const head = await fetch(localModel, { method: 'HEAD' });
      const ct = head.headers.get('content-type') ?? '';
      if (head.ok && !ct.includes('text/html')) {
        modelUrl = localModel;
      }
    } catch {
      // use CDN fallback
    }

    const opts = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: modelUrl, delegate },
      runningMode: 'VIDEO' as const,
      numHands: 2,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });

    let lm: HandLandmarker;
    try {
      lm = await HandLandmarker.createFromOptions(vision, opts('GPU'));
    } catch (gpuErr) {
      console.warn('[MagicSynth] GPU delegate fallback to CPU:', gpuErr);
      lm = await HandLandmarker.createFromOptions(vision, opts('CPU'));
    }
    this.landmarker = lm;
    return lm;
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

  private async openCameraStream(): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera API unavailable (requires HTTPS or localhost)');
    }
    const attempts: MediaStreamConstraints[] = [
      {
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      },
      { video: { facingMode: 'user' }, audio: false },
      { video: true, audio: false },
    ];

    let lastErr: unknown;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        const name = (err as { name?: string })?.name ?? '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  private async initInternal(): Promise<void> {
    this.state = 'loading';
    this.statusMessage = 'Opening camera...';
    this.preload();

    // 1. Open webcam off-DOM
    try {
      this.stream = await this.openCameraStream();

      const video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.setAttribute('muted', '');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = this.stream;

      const readyPromise = new Promise<void>((resolve) => {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          resolve();
          return;
        }
        const onReady = () => {
          video.removeEventListener('loadeddata', onReady);
          video.removeEventListener('playing', onReady);
          resolve();
        };
        video.addEventListener('loadeddata', onReady, { once: true });
        video.addEventListener('playing', onReady, { once: true });
        setTimeout(resolve, 2500);
      });

      await video.play();
      await readyPromise;

      this.video = video;
      this.camWidth = video.videoWidth || 640;
      this.camHeight = video.videoHeight || 480;
    } catch (err) {
      const name = (err as { name?: string })?.name ?? '';
      const msg = err instanceof Error ? err.message : String(err);
      const denied =
        name === 'NotAllowedError' ||
        name === 'PermissionDeniedError' ||
        msg.toLowerCase().includes('denied') ||
        msg.toLowerCase().includes('permission');
      this.state = denied ? 'denied' : 'error';
      this.statusMessage = denied
        ? 'Camera blocked — allow camera or play with mouse/keys'
        : `Camera unavailable (${name || 'no device'}) — play with mouse/keys`;
      console.warn('[MagicSynth] Camera unavailable:', err);
      return;
    }

    // 2. Await preloaded MediaPipe HandLandmarker
    try {
      this.statusMessage = 'Loading MediaPipe Hands...';
      await (this.modelPromise ?? this.loadModel());
      this.fpsWindowStartMs = performance.now();
      this.detectCount = 0;
      this.state = 'ready';
      this.statusMessage = 'Hands ready';
      console.log(`[MagicSynth] MediaPipe Hands ready (${this.camWidth}x${this.camHeight})`);
    } catch (err) {
      console.error('[MagicSynth] MediaPipe load failed:', err);
      this.state = 'error';
      this.statusMessage = 'Hand model failed to load — play with mouse or keys';
    }
  }

  update(nowSec: number, _dt: number, screenAspect: number): boolean {
    // Clear edge flags every render frame & sync prev tips so crossings fire exactly once per camera frame
    for (const h of this.hands) {
      h.pinchJustStarted = false;
      h.pinchJustEnded = false;
      h.gestureJustActivated = false;
      for (const tip of h.tips) {
        tip.prevX = tip.x;
        tip.prevY = tip.y;
      }
    }

    if (!this.video || this.video.readyState < 2 || this.video.videoWidth === 0) {
      this.hands[0].active = false;
      this.hands[1].active = false;
      return false;
    }

    const vTime = this.video.currentTime;
    const hasNewFrame = vTime !== this.lastVideoTime;
    if (!hasNewFrame) {
      for (const h of this.hands) {
        if (h.active && nowSec - this.filters[h.id].lastSeen > 0.3) {
          h.active = false;
          h.stableGesture = 'none';
          h.gesture = 'none';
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

    const nowMs = Math.round(performance.now());
    const tsMs = nowMs > this.lastTimestampMs ? nowMs : this.lastTimestampMs + 1;
    this.lastTimestampMs = tsMs;

    let result;
    try {
      result = this.landmarker.detectForVideo(this.video, tsMs);
    } catch (err) {
      console.warn('[MagicSynth] detectForVideo error:', err);
      return true;
    }

    this.detectCount++;
    const elapsedMs = performance.now() - this.fpsWindowStartMs;
    if (elapsedMs >= 600) {
      this.trackingFps = Math.round((this.detectCount * 1000) / elapsedMs);
      this.detectCount = 0;
      this.fpsWindowStartMs = performance.now();
    }

    const rawHands = result.landmarks ?? [];
    const camAspect = this.camWidth / Math.max(this.camHeight, 1);

    const mapCoord = (rx: number, ry: number): [number, number] => {
      let cx = 1.0 - rx - 0.5;
      let cy = ry - 0.5;
      if (screenAspect > camAspect) {
        cy *= screenAspect / Math.max(camAspect, 1e-4);
      } else {
        cx *= camAspect / Math.max(screenAspect, 1e-4);
      }
      return [cx + 0.5, cy + 0.5];
    };

    const detected = rawHands.slice(0, 2).map((lms, idx) => {
      const [px, py] = mapCoord(lms[9].x, lms[9].y);
      const label = result.handedness?.[idx]?.[0]?.categoryName;
      const handedness: 'Left' | 'Right' = label === 'Left' ? 'Right' : 'Left';
      const score = result.handedness?.[idx]?.[0]?.score ?? 0.9;
      return { lms, px, py, handedness, score };
    });

    const assignment: Array<typeof detected[number] | null> = [null, null];
    if (detected.length === 1) {
      const d = detected[0];
      const d0 = this.prevSlots[0].active ? Math.hypot(d.px - this.prevSlots[0].x, d.py - this.prevSlots[0].y) : 10;
      const d1 = this.prevSlots[1].active ? Math.hypot(d.px - this.prevSlots[1].x, d.py - this.prevSlots[1].y) : 10;
      if (d1 < d0 && d1 < 0.38) assignment[1] = d;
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

    for (let s = 0; s < 2; s++) {
      const det = assignment[s];
      const hand = this.hands[s];
      const bank = this.filters[s];

      if (!det) {
        if (nowSec - bank.lastSeen > 0.2) {
          if (hand.pinching) {
            hand.pinching = false;
            hand.pinchJustEnded = true;
          }
          hand.active = false;
          hand.gesture = 'none';
          hand.stableGesture = 'none';
          hand.gestureHoldSec = 0;
          bank.rawGesture = 'none';
          bank.rawHoldSec = 0;
          bank.lockedGesture = 'none';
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
          hand.landmarks[i][0] = bank.x[i].filter(mx, camDt);
          hand.landmarks[i][1] = bank.y[i].filter(my, camDt);
          hand.landmarks[i][2] = bank.z[i].filter(mz, camDt);
        }
      }

      const lm = hand.landmarks;
      const oldPalmX = hand.palmX;
      const oldPalmY = hand.palmY;
      hand.palmX = (lm[0][0] + lm[5][0] + lm[9][0] + lm[13][0] + lm[17][0]) * 0.2;
      hand.palmY = (lm[0][1] + lm[5][1] + lm[9][1] + lm[13][1] + lm[17][1]) * 0.2;
      hand.palmZ = (lm[0][2] + lm[9][2]) * 0.5;
      hand.velocity = wasActive ? Math.hypot(hand.palmX - oldPalmX, hand.palmY - oldPalmY) / camDt : 0;

      this.prevSlots[s].x = hand.palmX;
      this.prevSlots[s].y = hand.palmY;
      this.prevSlots[s].active = true;

      const handScale = Math.max(
        Math.hypot((lm[9][0] - lm[0][0]) * screenAspect, lm[9][1] - lm[0][1]),
        0.05,
      );

      let tipSpread = 0;
      for (const ti of TIP_INDICES) {
        tipSpread += Math.hypot((lm[ti][0] - hand.palmX) * screenAspect, lm[ti][1] - hand.palmY);
      }
      const rawOpen = (tipSpread / 5 / handScale - 0.62) / 0.88;
      hand.palmOpen = Math.max(0, Math.min(1, rawOpen));

      // Tight deliberate pinch detection
      const pinchRaw = Math.hypot((lm[4][0] - lm[8][0]) * screenAspect, lm[4][1] - lm[8][1]) / handScale;
      hand.pinchDist = pinchRaw;
      const pinchThreshold = bank.prevPinching ? 0.36 : 0.26;
      const isPinching = pinchRaw < pinchThreshold;
      hand.pinchJustStarted = isPinching && !bank.prevPinching;
      hand.pinchJustEnded = !isPinching && bank.prevPinching;
      hand.pinching = isPinching;
      bank.prevPinching = isPinching;
      hand.pinchX = (lm[4][0] + lm[8][0]) * 0.5;
      hand.pinchY = (lm[4][1] + lm[8][1]) * 0.5;

      // Classify chord hand gesture (skip while actively pinching)
      const { fingersUp, gesture: rawG } = isPinching
        ? { fingersUp: [false, false, false, false, false] as [boolean, boolean, boolean, boolean, boolean], gesture: 'none' as HandGestureId }
        : classifyHandGesture(lm, hand.palmX, hand.palmY, handScale, screenAspect);

      hand.fingersUp = fingersUp;
      hand.gesture = rawG;

      // Debounce: require ~95ms steady hold & moderate hand speed so fast strumming never misfires chords!
      if (rawG === bank.rawGesture && rawG !== 'none' && hand.velocity < 0.95) {
        bank.rawHoldSec += camDt;
      } else {
        bank.rawGesture = rawG;
        bank.rawHoldSec = 0;
      }
      hand.gestureHoldSec = bank.rawHoldSec;

      if (bank.rawHoldSec >= GESTURE_HOLD_THRESHOLD) {
        if (rawG !== bank.lockedGesture) {
          bank.lockedGesture = rawG;
          hand.stableGesture = rawG;
          if (rawG !== 'none' && rawG !== 'fist') {
            hand.gestureJustActivated = true;
          }
        }
      } else if (rawG === 'none' && bank.lockedGesture !== 'none' && hand.velocity > 0.7) {
        // Fast hand wave releases gesture lock smoothly
        bank.lockedGesture = 'none';
        hand.stableGesture = 'none';
      }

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
          tip.vx = (tx - tip.prevX) / camDt;
          tip.vy = (ty - tip.prevY) / camDt;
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
    this.modelPromise = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    this.video = null;
    this.state = 'idle';
  }
}
