// MagicSynth procedural polyphonic synthesizer.
//
// Graph:
//   [KS string-bank worklet] ─out0→ harp soundboard EQ ─┐
//                            └out1→ koto body EQ ───────┤
//   [native voices: nebula / bells / modal fallback] ───┼→ synthBus → expression LP ─→ SpatialFX ─→ master(mute) ─→ destination
//   [Moog bass voices] → warm tanh drive ───────────────┘                                  ↑                └→ analyser
//   [Harmonic Aura Pad] → choir formants → LP → swell → pan ───────────────────────────────┘
import type { ChimeOrb, PluckEvent, SynthModulation, VoiceId } from '../types';
import { midiToFreq } from '../music';
import { createSpatialFX, type SpatialFX } from './reverb';

// ---------------------------------------------------------------------------
// Inline AudioWorklet: polyphonic Karplus–Strong string bank with true 1-sample feedback,
// 3rd-order Lagrange fractional delay (smooth continuous bends), pluck-position comb excitation,
// pressure sheen/sustain, vibrato, and a sawari (bridge-buzz) amplitude-dependent delay for koto.
// ---------------------------------------------------------------------------
const WORKLET_NAME = 'magicsynth-string-bank';
const KS_SLOTS = 32;

const WORKLET_SRC = `
const TWO_PI = Math.PI * 2;
const SIZE = 4096;
const MASK = 4095;
class MagicStringBank extends AudioWorkletProcessor {
  constructor() {
    super();
    this.tmp = new Float32Array(SIZE);
    this.slots = [];
    for (let i = 0; i < ${KS_SLOTS}; i++) {
      this.slots.push({
        buf: new Float32Array(SIZE), exc: new Float32Array(SIZE),
        w: 0, active: false, excLen: 0, excIdx: 0,
        freq: 220, g: 0.99, S: 0.3, sawari: 0, gl: 0.707, gr: 0.707, out: 0, amp: 0.3,
        rc: 1, rt: 1, glide: 0.001, vibPhase: Math.random() * TWO_PI, vibT: 0, vibC: 0,
        pressT: 0, pressC: 0, px: 0, dx: 0, dy: 0, last: 0, env: 0, silent: 0,
        pend: null, fading: false, og: 1, damping: false
      });
    }
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      const s = this.slots[m.slot];
      if (m.type === 'pluck') { if (s) s.pend = m; }
      else if (m.type === 'bend') { if (s) { s.rt = m.ratio; s.pressT = m.press; s.vibT = m.vib; } }
      else if (m.type === 'damp') { if (s) { s.damping = true; s.pressT = 0; } }
      else if (m.type === 'dampAll') { for (const q of this.slots) { q.damping = true; q.pend = null; } }
    };
  }
  clear(s) {
    s.buf.fill(0); s.px = 0; s.dx = 0; s.dy = 0; s.last = 0; s.env = 0; s.rc = 1;
  }
  begin(s, p, offset) {
    const sr = sampleRate;
    s.freq = p.freq; s.rt = 1; s.pressT = 0; s.vibT = 0;
    s.g = Math.pow(10, -3 / (Math.max(0.05, p.t60) * p.freq));
    s.S = p.S; s.sawari = p.sawari; s.out = p.out; s.amp = p.amp;
    s.glide = 1 - Math.exp(-1 / (sr * Math.max(0.004, p.glideTau)));
    const pa = (Math.max(-1, Math.min(1, p.pan)) + 1) * Math.PI * 0.25;
    s.gl = Math.cos(pa); s.gr = Math.sin(pa);
    s.damping = false; s.og = 1; s.fading = false;
    if (!s.active) { s.rc = 1; s.px = 0; }
    let N = Math.round(sr / p.freq);
    if (N < 4) N = 4; if (N > 4000) N = 4000;
    const tmp = this.tmp, exc = s.exc;
    const k = Math.max(0.02, Math.min(1, p.excLP));
    let lp = 0, lp2 = 0;
    for (let i = 0; i < N; i++) {
      const wv = Math.random() * 2 - 1;
      lp += k * (wv - lp); lp2 += k * (lp - lp2);
      tmp[i] = lp2;
    }
    const M = Math.max(1, Math.round(p.beta * N));
    let mean = 0;
    for (let i = 0; i < N; i++) { const v = tmp[i] - (i >= M ? tmp[i - M] : 0); exc[i] = v; mean += v; }
    mean /= N;
    let peak = 1e-9;
    for (let i = 0; i < N; i++) { exc[i] -= mean; const a = exc[i] < 0 ? -exc[i] : exc[i]; if (a > peak) peak = a; }
    const sc = p.amp / peak;
    const fadeN = Math.min(N >> 1, Math.round(sr * Math.max(0, p.soft)));
    for (let i = 0; i < N; i++) {
      let v = exc[i] * sc;
      if (i < fadeN) v *= 0.5 - 0.5 * Math.cos(Math.PI * (i + 1) / fadeN);
      exc[i] = v;
    }
    if (p.click > 0) {
      const tc = sr * 0.0009;
      const cl = Math.min(N, Math.round(tc * 6));
      for (let i = 0; i < cl; i++) exc[i] += p.click * p.amp * (Math.random() * 2 - 1) * Math.exp(-i / tc);
    }
    s.excLen = N; s.excIdx = -offset; s.active = true; s.silent = 0;
    if (s.env < p.amp) s.env = p.amp;
  }
  process(inputs, outputs) {
    const o0 = outputs[0], o1 = outputs[1];
    if (!o0 || !o0[0]) return true;
    const L0 = o0[0], R0 = o0[1] || o0[0];
    const L1 = o1 && o1[0] ? o1[0] : L0, R1 = o1 && o1[1] ? o1[1] : (o1 && o1[0] ? o1[0] : R0);
    const n = L0.length, sr = sampleRate, now = currentTime, blockEnd = now + n / sr;
    for (let si = 0; si < this.slots.length; si++) {
      const s = this.slots[si];
      const p = s.pend;
      if (p && p.t < blockEnd) {
        const needClear = s.active && Math.abs(p.freq / s.freq - 1) > 0.002;
        if (needClear && s.env > 0.0015) {
          s.fading = true;
        } else {
          if (needClear || (!s.active && s.env > 0)) this.clear(s);
          const off = Math.max(0, Math.min(n - 1, Math.floor((p.t - now) * sr)));
          this.begin(s, p, off);
          s.pend = null;
        }
      }
      if (!s.active) continue;
      const buf = s.buf, exc = s.exc;
      const L = s.out === 1 ? L1 : L0, R = s.out === 1 ? R1 : R0;
      s.vibC += (s.vibT - s.vibC) * 0.08;
      s.pressC += (s.pressT - s.pressC) * 0.08;
      s.vibPhase += TWO_PI * 5.3 * n / sr;
      if (s.vibPhase > TWO_PI) s.vibPhase -= TWO_PI;
      const tgt = s.rt * (1 + s.vibC * 0.000577623 * Math.sin(s.vibPhase));
      const press = s.pressC;
      let g = s.damping ? Math.pow(10, -3 / (0.09 * s.freq)) : s.g + (1 - s.g) * 0.7 * press;
      if (g > 0.99997) g = 0.99997;
      const Se = s.S * (1 - 0.55 * press);
      const sw = s.sawari;
      const baseP = sr / s.freq;
      const glide = s.glide, excLen = s.excLen, fading = s.fading;
      const gl = s.gl, gr = s.gr;
      const noiseAmt = press * 0.0012 * s.amp;
      let rc = s.rc, px = s.px, dx = s.dx, dy = s.dy, last = s.last, w = s.w, excIdx = s.excIdx, og = s.og;
      let peak = 0;
      for (let i = 0; i < n; i++) {
        rc += (tgt - rc) * glide;
        let D = baseP / rc - Se;
        if (sw > 0) {
          let a = last < 0 ? -last : last;
          a *= 6; if (a > 1) a = 1;
          let depth = D * 0.012; if (depth > 2) depth = 2;
          D -= sw * a * depth;
        }
        if (D < 2.1) D = 2.1; else if (D > 4000) D = 4000;
        const pos = w - D;
        const ip = Math.floor(pos);
        const fr = pos - ip;
        const xm1 = buf[(ip - 1) & MASK], x0 = buf[ip & MASK], x1 = buf[(ip + 1) & MASK], x2 = buf[(ip + 2) & MASK];
        const fm1 = fr - 1, fm2 = fr - 2, fp1 = fr + 1;
        const x = -fr * fm1 * fm2 * 0.16666667 * xm1 + fp1 * fm1 * fm2 * 0.5 * x0
                  - fp1 * fr * fm2 * 0.5 * x1 + fp1 * fr * fm1 * 0.16666667 * x2;
        const y = g * ((1 - Se) * x + Se * px);
        px = x;
        let inp = 0;
        if (excIdx >= 0 && excIdx < excLen) inp = exc[excIdx];
        excIdx++;
        if (noiseAmt > 0) inp += (Math.random() * 2 - 1) * noiseAmt;
        const v = y + inp;
        buf[w] = v;
        w = (w + 1) & MASK;
        last = v;
        const o = v - dx + 0.997 * dy;
        dx = v; dy = o;
        let ov = o;
        if (fading) { og -= 0.006; if (og < 0) og = 0; ov *= og; }
        L[i] += ov * gl; R[i] += ov * gr;
        const ao = o < 0 ? -o : o;
        if (ao > peak) peak = ao;
      }
      s.rc = rc; s.px = px; s.dx = dx; s.dy = dy; s.last = last; s.w = w; s.excIdx = excIdx; s.og = og;
      s.env = peak;
      if (fading && og <= 0) {
        this.clear(s); s.fading = false; s.og = 1; s.active = false;
      } else if (peak < 2e-5 && excIdx >= excLen && !s.pend) {
        if (++s.silent > 30) { this.clear(s); s.active = false; }
      } else {
        s.silent = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', MagicStringBank);
`;

// ---------------------------------------------------------------------------
// Helpers & types
// ---------------------------------------------------------------------------

const MAX_VOICES = 28;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (Number.isFinite(v) ? clamp(v, 0, 1) : 0);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

type KsKind = 'harp' | 'koto' | 'celestial';

interface ActiveVoice {
  key: number;
  start: number;
  end: number;
  freq: number;
  /** Karplus-Strong slot, -1 for purely native voices */
  slot: number;
  /** Release gain for native parts */
  out: GainNode | null;
  vib: GainNode | null;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  detune: AudioParam[];
  filterDetune: AudioParam[];
  vibCents: number;
  sheenCents: number;
  glideTau: number;
  lastSemi: number;
  lastPress: number;
  released: boolean;
  cleaned: boolean;
}

interface KsParams {
  amp: number;
  out: 0 | 1;
  beta: number;
  excLP: number;
  S: number;
  t60: number;
  sawari: number;
  glideTau: number;
  click: number;
  soft: number;
  vibCents: number;
}

interface PadVoice {
  a: OscillatorNode;
  b: OscillatorNode;
  lfo: OscillatorNode;
  gain: GainNode;
  lfoGain: GainNode;
  pan: StereoPannerNode;
}

function holdParam(p: AudioParam, t: number): void {
  const anyP = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof anyP.cancelAndHoldAtTime === 'function') {
    anyP.cancelAndHoldAtTime(t);
  } else {
    const v = p.value;
    p.cancelScheduledValues(t);
    p.setValueAtTime(v, t);
  }
}

function pitchComp(freq: number): number {
  return clamp(Math.pow(freq / 262, -0.18), 0.72, 1.3);
}

// ---------------------------------------------------------------------------
// MagicSynthAudio
// ---------------------------------------------------------------------------

export class MagicSynthAudio {
  private ctx: AudioContext | null = null;
  private fx: SpatialFX | null = null;
  private isReady = false;
  private unlockPromise: Promise<void> | null = null;
  private voice: VoiceId = 'harp';
  private muted = false;

  // buses
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private synthBus: GainNode | null = null;
  private exprFilter: BiquadFilterNode | null = null;
  private harpBody: AudioNode | null = null;
  private kotoBody: AudioNode | null = null;
  private bassIn: AudioNode | null = null;
  private lfo: OscillatorNode | null = null;
  private noise: AudioBuffer | null = null;
  private busNodes: AudioNode[] = [];

  // Karplus-Strong worklet
  private ks: AudioWorkletNode | null = null;
  private slotOwner: (ActiveVoice | null)[] = new Array<ActiveVoice | null>(KS_SLOTS).fill(null);
  private slotEnd = new Float64Array(KS_SLOTS);
  private slotStart = new Float64Array(KS_SLOTS);
  private slotCursor = 0;

  // voices
  private voices: ActiveVoice[] = [];
  private byString = new Map<number, ActiveVoice>();
  private density = 0;
  private densityT = 0;
  private waveCache = new Map<string, PeriodicWave>();

  // pad
  private pad: PadVoice[] = [];
  private padSum: GainNode | null = null;
  private padLP: BiquadFilterNode | null = null;
  private padSwell: GainNode | null = null;
  private padDuck: GainNode | null = null;
  private padPan: StereoPannerNode | null = null;
  private padKey = '';
  private padLevel = -1;
  private padCut = -1;
  private padPanV = 9;
  private exprCut = -1;

  // analysis
  private timeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(2048 * 4));
  private freqData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));
  private bandLo: Int32Array = new Int32Array(0);
  private bandHi: Int32Array = new Int32Array(0);
  private bandTilt: Float32Array = new Float32Array(0);
  private level = 0;

  constructor() {
    // Intentionally empty: no AudioContext before a user gesture.
  }

  get ready(): boolean {
    return this.isReady;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  unlock(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      void this.ctx.resume().catch(() => undefined);
    }
    if (!this.unlockPromise) {
      this.unlockPromise = this.doUnlock().catch((err: unknown) => {
        this.unlockPromise = null;
        throw err;
      });
    }
    return this.unlockPromise;
  }

  private async doUnlock(): Promise<void> {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio is not supported in this browser');
    const ctx = new Ctor({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // resume synchronously inside the gesture
    const resumeP = ctx.state === 'running' ? Promise.resolve() : ctx.resume();

    // iOS / Safari: a silent one-sample buffer fully unlocks output
    try {
      const b = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(ctx.destination);
      src.start();
    } catch {
      /* noop */
    }

    this.buildGraph(ctx);
    this.isReady = true;

    try {
      await resumeP;
    } catch {
      /* will retry on next pluck */
    }

    this.ks = await this.loadWorklet(ctx);
    if (this.ks && this.harpBody && this.kotoBody) {
      this.ks.connect(this.harpBody, 0);
      this.ks.connect(this.kotoBody, 1);
      this.ks.onprocessorerror = () => {
        try {
          this.ks?.disconnect();
        } catch {
          /* noop */
        }
        this.ks = null;
      };
    }
  }

  private async loadWorklet(ctx: AudioContext): Promise<AudioWorkletNode | null> {
    if (!('audioWorklet' in ctx) || typeof AudioWorkletNode === 'undefined') return null;
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      await Promise.race([
        ctx.audioWorklet.addModule(url),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('worklet timeout')), 3500)),
      ]);
      return new AudioWorkletNode(ctx, WORKLET_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 2,
        outputChannelCount: [2, 2],
      });
    } catch (err) {
      console.warn('[MagicSynth] Karplus-Strong worklet unavailable, using modal strings', err);
      return null;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  private buildGraph(ctx: AudioContext): void {
    const keep = <T extends AudioNode>(n: T): T => {
      this.busNodes.push(n);
      return n;
    };
    const gain = (v: number): GainNode => {
      const g = keep(ctx.createGain());
      g.gain.value = v;
      return g;
    };
    const bq = (type: BiquadFilterType, f: number, q: number, g = 0): BiquadFilterNode => {
      const b = keep(ctx.createBiquadFilter());
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      b.gain.value = g;
      return b;
    };
    const chain = (...ns: AudioNode[]): void => {
      for (let i = 0; i < ns.length - 1; i++) ns[i].connect(ns[i + 1]);
    };

    const fx = createSpatialFX(ctx);
    this.fx = fx;

    const master = gain(this.muted ? 0 : 1);
    const analyser = keep(ctx.createAnalyser());
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    analyser.minDecibels = -96;
    analyser.maxDecibels = -18;
    fx.output.connect(master);
    master.connect(ctx.destination);
    master.connect(analyser);
    this.master = master;
    this.analyser = analyser;

    const expr = bq('lowpass', 15000, 0.5);
    const synthBus = gain(0.62);
    chain(synthBus, expr, fx.input);
    this.synthBus = synthBus;
    this.exprFilter = expr;

    // Harp soundboard: warm low body, wooden mid bloom, gentle sparkle, tamed fizz
    const hb1 = bq('peaking', 190, 1.0, 2.5);
    const hb2 = bq('peaking', 460, 1.6, 1.8);
    const hb3 = bq('peaking', 2900, 0.8, 1.4);
    const hb4 = bq('highshelf', 10000, 0.707, -2.5);
    const harpOut = gain(0.95);
    chain(hb1, hb2, hb3, hb4, harpOut, synthBus);
    this.harpBody = hb1;

    // Koto body: woody resonant peak, nasal bloom, crisp plectrum edge
    const kb0 = bq('highpass', 90, 0.6);
    const kb1 = bq('peaking', 320, 2.2, 3.5);
    const kb2 = bq('peaking', 1250, 3.0, 2.5);
    const kb3 = bq('peaking', 3600, 1.2, 2.0);
    const kotoOut = gain(0.85);
    chain(kb0, kb1, kb2, kb3, kotoOut, synthBus);
    this.kotoBody = kb0;

    // Moog bass: warm tanh drive
    const drive = keep(ctx.createWaveShaper());
    const n = 2048;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    const k = 1.8;
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    drive.curve = curve;
    drive.oversample = '2x';
    const bassPre = gain(0.9);
    const bassOut = gain(0.78);
    chain(bassPre, drive, bassOut, synthBus);
    this.bassIn = bassPre;

    // shared vibrato LFO
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 5.3;
    lfo.start();
    this.lfo = lfo;

    // shared noise for mallet transients
    const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.5), ctx.sampleRate);
    const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noise = nb;

    this.buildPad(ctx, fx.input);
  }

  // -------------------------------------------------------------------------
  // Harmonic Aura Pad (always running, silent until swelled; glides between keys)
  // -------------------------------------------------------------------------

  private buildPad(ctx: AudioContext, dest: AudioNode): void {
    const padSum = ctx.createGain();
    padSum.gain.value = 1;
    const f1 = ctx.createBiquadFilter();
    f1.type = 'peaking';
    f1.frequency.value = 680;
    f1.Q.value = 2.4;
    f1.gain.value = 4.5;
    const f2 = ctx.createBiquadFilter();
    f2.type = 'peaking';
    f2.frequency.value = 1120;
    f2.Q.value = 3;
    f2.gain.value = 3.2;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    lp.Q.value = 0.6;
    const duck = ctx.createGain();
    duck.gain.value = 1;
    const swell = ctx.createGain();
    swell.gain.value = 0;
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0;
    padSum.connect(f1);
    f1.connect(f2);
    f2.connect(lp);
    lp.connect(duck);
    duck.connect(swell);
    swell.connect(pan);
    pan.connect(dest);
    this.busNodes.push(padSum, f1, f2, lp, duck, swell, pan);

    const levels = [0.3, 0.26, 0.22, 0.15, 0.11, 0.09];
    const spread = [0, -0.55, 0.55, -0.3, 0.7, -0.75];
    const t = ctx.currentTime;
    for (let i = 0; i < levels.length; i++) {
      const a = ctx.createOscillator();
      const b = ctx.createOscillator();
      a.type = i === 0 ? 'sine' : 'triangle';
      b.type = 'sine';
      const f = midiToFreq(50);
      a.frequency.value = f;
      b.frequency.value = f * 1.0035;
      const g = ctx.createGain();
      g.gain.value = levels[i];
      const ab = ctx.createGain();
      ab.gain.value = 0.5;
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.055 + 0.031 * i;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = levels[i] * 0.38;
      const p = ctx.createStereoPanner();
      p.pan.value = spread[i];
      a.connect(ab);
      b.connect(ab);
      ab.connect(g);
      lfo.connect(lfoGain);
      lfoGain.connect(g.gain);
      g.connect(p);
      p.connect(padSum);
      a.start(t);
      b.start(t);
      lfo.start(t + i * 0.37);
      this.busNodes.push(ab);
      this.pad.push({ a, b, lfo, gain: g, lfoGain, pan: p });
    }
    this.padSum = padSum;
    this.padLP = lp;
    this.padSwell = swell;
    this.padDuck = duck;
    this.padPan = pan;
  }

  private retunePad(rootMidi: number, intervals: number[], now: number, immediate: boolean): void {
    const pc = ((Math.round(rootMidi) % 12) + 12) % 12;
    let base = 48 + pc;
    if (base > 56) base -= 12;
    const third = intervals.includes(4) ? 4 : intervals.includes(3) ? 3 : intervals.includes(2) ? 2 : 5;
    const ninth = intervals.includes(2) ? 14 : 19;
    const midis = [base - 12, base, base + 7, base + 12, base + 12 + third, base + ninth];
    for (let i = 0; i < this.pad.length; i++) {
      const v = this.pad[i];
      const f = midiToFreq(midis[i]);
      if (immediate) {
        v.a.frequency.setValueAtTime(f, now);
        v.b.frequency.setValueAtTime(f * 1.0035, now);
      } else {
        v.a.frequency.setTargetAtTime(f, now, 0.22);
        v.b.frequency.setTargetAtTime(f * 1.0035, now, 0.24);
      }
    }
    if (!immediate && this.padDuck) {
      const d = this.padDuck.gain;
      holdParam(d, now);
      d.setTargetAtTime(0.45, now, 0.06);
      d.setTargetAtTime(1, now + 0.3, 0.5);
    }
  }

  // -------------------------------------------------------------------------
  // Public controls
  // -------------------------------------------------------------------------

  setVoice(voice: VoiceId): void {
    this.voice = voice;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime;
      holdParam(this.master.gain, now);
      this.master.gain.setTargetAtTime(muted ? 0 : 1, now, 0.05);
    }
  }

  pluck(event: PluckEvent): void {
    const ctx = this.ctx;
    if (!ctx || !this.isReady) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const t = ctx.currentTime;
    this.prune(t);

    const freq = event.freq > 0 && Number.isFinite(event.freq) ? event.freq : midiToFreq(event.midi);
    const vel = clamp(Number.isFinite(event.velocity) ? event.velocity : 0.5, 0.05, 1);
    const y = clamp01(event.pluckY);
    const pan = clamp(Number.isFinite(event.pan) ? event.pan : 0, -1, 1) * 0.85;
    const amp = (0.16 + 0.84 * Math.pow(vel, 1.5)) * this.densityScale(t, 1) * pitchComp(freq);

    const kind: VoiceId | 'bass' | 'celestial' =
      this.voice === 'bassharp' ? (event.isBass ? 'bass' : 'celestial') : this.voice;

    const prev = this.byString.get(event.stringIndex) ?? null;
    const ksKind: KsKind | null = kind === 'harp' || kind === 'koto' || kind === 'celestial' ? kind : null;
    const reuseSlot =
      ksKind !== null && this.ks !== null && prev !== null && prev.slot >= 0 && !prev.released &&
      this.slotOwner[prev.slot] === prev && Math.abs(prev.freq / freq - 1) < 0.003
        ? prev.slot
        : -1;
    if (prev) {
      if (reuseSlot >= 0) this.forget(prev, true);
      else this.release(prev, t, 0.05);
    }
    this.enforceCap(t);

    let v: ActiveVoice;
    switch (kind) {
      case 'harp':
      case 'koto':
      case 'celestial':
        v = this.playString(kind, event.stringIndex, t, freq, amp, pan, y, vel, reuseSlot);
        break;
      case 'nebula':
        v = this.playNebula(event.stringIndex, t, freq, amp, pan, y, vel);
        break;
      case 'bells':
        v = this.newVoice(event.stringIndex, t, freq, t + 0.5, 10, 500, 0.035);
        this.attachNative(v, pan, this.synthBus);
        this.addBells(v, t, freq, amp * 0.19, y, vel, 1);
        break;
      case 'bass':
        v = this.playBass(event.stringIndex, t, freq, amp, pan, y, vel);
        break;
      default:
        v = this.playString('harp', event.stringIndex, t, freq, amp, pan, y, vel, reuseSlot);
    }
    this.register(v);
    this.byString.set(event.stringIndex, v);
  }

  setStringBend(stringIndex: number, semitones: number, pressure: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const v = this.byString.get(stringIndex);
    if (!v || v.released) return;
    const s = clamp(Number.isFinite(semitones) ? semitones : 0, -3, 3);
    const p = clamp01(pressure);
    if (Math.abs(s - v.lastSemi) < 0.004 && Math.abs(p - v.lastPress) < 0.01) return;
    v.lastSemi = s;
    v.lastPress = p;
    const now = ctx.currentTime;
    if (v.slot >= 0 && this.ks && this.slotOwner[v.slot] === v) {
      this.ks.port.postMessage({ type: 'bend', slot: v.slot, ratio: Math.pow(2, s / 12), press: p, vib: v.vibCents * p });
      // pressure keeps the string singing: extend its lifetime estimate
      if (p > 0.05) {
        v.end = Math.max(v.end, now + 1.5);
        this.slotEnd[v.slot] = Math.max(this.slotEnd[v.slot], now + 1.8);
      }
    }
    for (const d of v.detune) d.setTargetAtTime(s * 100, now, v.glideTau);
    for (const d of v.filterDetune) d.setTargetAtTime(s * 100 + p * v.sheenCents, now, 0.05);
    if (v.vib) v.vib.gain.setTargetAtTime(p * v.vibCents, now, 0.08);
  }

  triggerChordOrb(orb: ChimeOrb, velocity: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.isReady || !orb || !orb.midiNotes || orb.midiNotes.length === 0) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const t0 = ctx.currentTime + 0.004;
    this.prune(t0);
    const vel = clamp(Number.isFinite(velocity) ? velocity : 0.7, 0.05, 1);
    const notes = orb.midiNotes;
    const n = notes.length;
    const center = clamp((orb.xNorm ?? 0.5) * 2 - 1, -1, 1) * 0.3;
    const dens = this.densityScale(t0, Math.max(1, n * 0.5));
    for (let i = 0; i < n; i++) {
      const ti = t0 + i * 0.028;
      const freq = midiToFreq(notes[i]);
      const spreadPan = n > 1 ? -0.8 + (1.6 * i) / (n - 1) : 0;
      const pan = clamp(center + spreadPan, -0.95, 0.95);
      const amp = (0.2 + 0.6 * Math.pow(vel, 1.3)) * 0.62 * dens * pitchComp(freq);
      const key = -1000 - (orb.index ?? 0) * 16 - i;
      const prev = this.byString.get(key);
      if (prev) this.release(prev, t0, 0.08);
      this.enforceCap(t0);
      const v = this.playString('celestial', key, ti, freq, amp * 0.85, pan, 0.38, vel, -1);
      this.attachNative(v, pan, this.synthBus);
      this.addBells(v, ti, freq, amp * 0.085, 0.45, vel * 0.8, 1.25);
      this.register(v);
      this.byString.set(key, v);
    }
  }

  updateModulation(mod: SynthModulation, dt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.isReady || !this.fx) return;
    const now = ctx.currentTime;
    void dt;
    const hands = (mod.handCount ?? 0) > 0;
    const h = hands ? clamp01(mod.palmHeight) : 0.85;
    const open = clamp01(mod.palmOpenness);
    const motion = clamp01(mod.motionEnergy);

    // master expression filter (palm height → brightness)
    const cut = 2600 * Math.pow(2, h * 2.75);
    if (this.exprFilter && Math.abs(cut / Math.max(1, this.exprCut) - 1) > 0.015) {
      this.exprCut = cut;
      this.exprFilter.frequency.setTargetAtTime(cut, now, 0.12);
    }

    // reverb & shimmer (palm height lifts the shimmer brightness)
    const shimmer = clamp01(clamp01(mod.shimmer) * (hands ? 0.7 + 0.6 * h : 1) + motion * 0.08);
    this.fx.setMix(clamp01(mod.reverbMix), shimmer);

    // Harmonic Aura Pad
    const intervals = mod.scaleIntervals && mod.scaleIntervals.length ? mod.scaleIntervals : [0, 2, 4, 7, 9];
    const key = `${Math.round(mod.rootMidi)}|${intervals.join(',')}`;
    if (key !== this.padKey) {
      const first = this.padKey === '';
      this.padKey = key;
      this.retunePad(mod.rootMidi, intervals, now, first);
    }
    const swell = hands ? smoothstep(0.55, 0.92, open) * (0.65 + 0.35 * h) : 0;
    const target = Math.max(mod.droneEnabled ? 0.6 : 0, swell);
    if (this.padSwell && Math.abs(target - this.padLevel) > 0.01) {
      const rising = target > this.padLevel;
      this.padLevel = target;
      this.padSwell.gain.setTargetAtTime(target * 0.2, now, rising ? 0.9 : 1.6);
    }
    const padCut = 420 + 2600 * Math.pow(clamp01(0.3 * open + 0.7 * (hands ? h : 0.4) + motion * 0.15), 1.3);
    if (this.padLP && Math.abs(padCut / Math.max(1, this.padCut) - 1) > 0.02) {
      this.padCut = padCut;
      this.padLP.frequency.setTargetAtTime(padCut, now, 0.35);
    }
    const pp = clamp(Number.isFinite(mod.palmPan) ? mod.palmPan : 0, -1, 1) * 0.55;
    if (this.padPan && Math.abs(pp - this.padPanV) > 0.01) {
      this.padPanV = pp;
      this.padPan.pan.setTargetAtTime(pp, now, 0.3);
    }
  }

  getMasterLevel(): number {
    const a = this.analyser;
    if (!a) return 0;
    const buf = this.timeData;
    a.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i += 2) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / (buf.length >> 1));
    const lv = Math.pow(clamp01(rms * 3.6), 0.8);
    this.level += (lv - this.level) * (lv > this.level ? 0.5 : 0.08);
    return this.level;
  }

  getSpectrum(out: Float32Array): void {
    const a = this.analyser;
    const nb = out.length;
    if (!a || !this.ctx || nb === 0) {
      out.fill(0);
      return;
    }
    a.getFloatFrequencyData(this.freqData);
    if (this.bandLo.length !== nb) this.computeBands(nb);
    const fd = this.freqData;
    const minDb = -92;
    const range = 70;
    for (let b = 0; b < nb; b++) {
      let m = -Infinity;
      const hi = this.bandHi[b];
      for (let k = this.bandLo[b]; k <= hi; k++) if (fd[k] > m) m = fd[k];
      const v = (m + this.bandTilt[b] - minDb) / range;
      out[b] = v > 0 ? (v < 1 ? v : 1) : 0;
    }
  }

  private computeBands(nb: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const bins = this.freqData.length;
    const binHz = ctx.sampleRate / (bins * 2);
    const fmin = 35;
    const fmax = Math.min(16000, ctx.sampleRate * 0.5 - binHz);
    this.bandLo = new Int32Array(nb);
    this.bandHi = new Int32Array(nb);
    this.bandTilt = new Float32Array(nb);
    for (let b = 0; b < nb; b++) {
      const f0 = fmin * Math.pow(fmax / fmin, b / nb);
      const f1 = fmin * Math.pow(fmax / fmin, (b + 1) / nb);
      const lo = clamp(Math.floor(f0 / binHz), 1, bins - 1);
      const hi = clamp(Math.max(lo, Math.ceil(f1 / binHz) - 1), lo, bins - 1);
      this.bandLo[b] = lo;
      this.bandHi[b] = hi;
      const fc = Math.sqrt(f0 * f1);
      this.bandTilt[b] = 2.5 * Math.log2(fc / 500); // pink-ish tilt so highs read as well as lows
    }
  }

  dispose(): void {
    const ctx = this.ctx;
    for (const v of this.voices) this.cleanup(v);
    this.voices.length = 0;
    this.byString.clear();
    for (const p of this.pad) {
      for (const o of [p.a, p.b, p.lfo]) {
        try {
          o.stop();
        } catch {
          /* noop */
        }
      }
      for (const n of [p.a, p.b, p.lfo, p.gain, p.lfoGain, p.pan]) {
        try {
          n.disconnect();
        } catch {
          /* noop */
        }
      }
    }
    this.pad.length = 0;
    try {
      this.lfo?.stop();
      this.lfo?.disconnect();
    } catch {
      /* noop */
    }
    if (this.ks) {
      try {
        this.ks.port.postMessage({ type: 'dampAll' });
        this.ks.port.close();
        this.ks.disconnect();
      } catch {
        /* noop */
      }
    }
    for (const n of this.busNodes) {
      try {
        n.disconnect();
      } catch {
        /* noop */
      }
    }
    this.busNodes.length = 0;
    this.fx?.dispose();
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
    this.ctx = null;
    this.fx = null;
    this.ks = null;
    this.lfo = null;
    this.master = null;
    this.analyser = null;
    this.synthBus = null;
    this.exprFilter = null;
    this.harpBody = null;
    this.kotoBody = null;
    this.bassIn = null;
    this.padSum = null;
    this.padLP = null;
    this.padSwell = null;
    this.padDuck = null;
    this.padPan = null;
    this.isReady = false;
    this.unlockPromise = null;
    this.waveCache.clear();
    this.slotOwner.fill(null);
    this.slotEnd.fill(0);
    this.padKey = '';
    this.padLevel = -1;
  }

  // -------------------------------------------------------------------------
  // Voice management
  // -------------------------------------------------------------------------

  /** Polyphony-aware gain: dense glissandos get gently quieter per note instead of piling up. */
  private densityScale(t: number, weight: number): number {
    const dtp = Math.max(0, t - this.densityT);
    this.density = this.density * Math.exp(-dtp / 0.5) + weight;
    this.densityT = t;
    return 1 / Math.sqrt(1 + 0.12 * Math.max(0, this.density - 1));
  }

  private newVoice(key: number, t: number, freq: number, end: number, vibCents: number, sheenCents: number, glideTau: number): ActiveVoice {
    return {
      key,
      start: t,
      end,
      freq,
      slot: -1,
      out: null,
      vib: null,
      sources: [],
      nodes: [],
      detune: [],
      filterDetune: [],
      vibCents,
      sheenCents,
      glideTau,
      lastSemi: 0,
      lastPress: 0,
      released: false,
      cleaned: false,
    };
  }

  /** Gives a voice a native output stage (release gain → panner → dest) + vibrato tap. */
  private attachNative(v: ActiveVoice, pan: number, dest: AudioNode | null): void {
    const ctx = this.ctx;
    if (!ctx || v.out || !dest) return;
    const out = ctx.createGain();
    out.gain.value = 1;
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    out.connect(panner);
    panner.connect(dest);
    const vib = ctx.createGain();
    vib.gain.value = 0;
    this.lfo?.connect(vib);
    v.out = out;
    v.vib = vib;
    v.nodes.push(out, panner, vib);
  }

  private addOsc(v: ActiveVoice, type: OscillatorType | PeriodicWave, freq: number, t: number, stop: number, dest: AudioNode): OscillatorNode {
    const ctx = this.ctx as AudioContext;
    const o = ctx.createOscillator();
    if (type instanceof PeriodicWave) o.setPeriodicWave(type);
    else o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (v.vib) v.vib.connect(o.detune);
    o.connect(dest);
    o.start(t);
    o.stop(stop);
    v.sources.push(o);
    v.detune.push(o.detune);
    v.nodes.push(o);
    if (v.sources.length === 1) o.onended = () => this.cleanup(v);
    return o;
  }

  private register(v: ActiveVoice): void {
    this.voices.push(v);
  }

  private prune(now: number): void {
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i];
      if (v.end < now) {
        this.voices.splice(i, 1);
        if (this.byString.get(v.key) === v) this.byString.delete(v.key);
        if (v.slot >= 0 && this.slotOwner[v.slot] === v) this.slotOwner[v.slot] = null;
      }
    }
  }

  private enforceCap(t: number): void {
    while (this.voices.length >= MAX_VOICES) {
      const oldest = this.voices[0];
      this.release(oldest, t, 0.03);
    }
  }

  /** Drop bookkeeping for a voice without touching its sound. */
  private forget(v: ActiveVoice, keepSlot: boolean): void {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    if (this.byString.get(v.key) === v) this.byString.delete(v.key);
    if (!keepSlot && v.slot >= 0 && this.slotOwner[v.slot] === v) this.slotOwner[v.slot] = null;
    // its native extras (pings etc.) keep ringing to their natural end
  }

  private release(v: ActiveVoice, t: number, tau: number): void {
    if (v.released) {
      this.forget(v, false);
      return;
    }
    v.released = true;
    if (v.slot >= 0 && this.slotOwner[v.slot] === v) {
      this.ks?.port.postMessage({ type: 'damp', slot: v.slot });
      this.slotOwner[v.slot] = null;
      this.slotEnd[v.slot] = t + 0.25;
    }
    if (v.out) {
      holdParam(v.out.gain, t);
      v.out.gain.setTargetAtTime(0, t, tau);
      const stopAt = t + tau * 9 + 0.02;
      for (const s of v.sources) {
        try {
          s.stop(stopAt);
        } catch {
          /* already stopped */
        }
      }
    }
    this.forget(v, false);
  }

  private cleanup(v: ActiveVoice): void {
    if (v.cleaned) return;
    v.cleaned = true;
    if (v.vib && this.lfo) {
      try {
        this.lfo.disconnect(v.vib);
      } catch {
        /* noop */
      }
    }
    for (const n of v.nodes) {
      try {
        n.disconnect();
      } catch {
        /* noop */
      }
    }
    v.nodes.length = 0;
    v.sources.length = 0;
    v.detune.length = 0;
    v.filterDetune.length = 0;
  }

  private allocSlot(now: number): number {
    for (let k = 0; k < KS_SLOTS; k++) {
      const s = (this.slotCursor + k) % KS_SLOTS;
      if (!this.slotOwner[s] && this.slotEnd[s] <= now) {
        this.slotCursor = (s + 1) % KS_SLOTS;
        return s;
      }
    }
    for (let k = 0; k < KS_SLOTS; k++) {
      const s = (this.slotCursor + k) % KS_SLOTS;
      if (!this.slotOwner[s]) {
        this.slotCursor = (s + 1) % KS_SLOTS;
        return s;
      }
    }
    let best = 0;
    let bestStart = Infinity;
    for (let s = 0; s < KS_SLOTS; s++) {
      if (this.slotStart[s] < bestStart) {
        bestStart = this.slotStart[s];
        best = s;
      }
    }
    const owner = this.slotOwner[best];
    if (owner) this.forget(owner, false);
    this.slotOwner[best] = null;
    return best;
  }

  // -------------------------------------------------------------------------
  // Voices
  // -------------------------------------------------------------------------

  private ksParams(kind: KsKind, freq: number, amp: number, y: number, vel: number): KsParams {
    const p = this.ksParamsRaw(kind, freq, amp, y, vel);
    // the one-zero loop filter darkens per period, so high strings would die too fast: relax it with pitch
    p.S *= clamp(Math.pow(500 / freq, 0.6), 0.25, 1);
    return p;
  }

  private ksParamsRaw(kind: KsKind, freq: number, amp: number, y: number, vel: number): KsParams {
    if (kind === 'koto') {
      return {
        amp: amp * 0.3,
        out: 1,
        beta: 0.05 + 0.1 * y,
        excLP: 0.97 - 0.25 * y,
        S: 0.08 + 0.1 * y,
        t60: clamp(4.2 * Math.pow(196 / freq, 0.5), 1.1, 6.5),
        sawari: 0.55 + 0.45 * (1 - y),
        glideTau: 0.018,
        click: 0.5 + 0.3 * vel,
        soft: 0,
        vibCents: 26,
      };
    }
    if (kind === 'celestial') {
      return {
        amp: amp * 0.3,
        out: 0,
        beta: 0.08 + 0.28 * y,
        excLP: clamp(0.95 - 0.4 * y + 0.1 * vel, 0.2, 0.99),
        S: 0.14 + 0.18 * y,
        t60: clamp(10 * Math.pow(130 / freq, 0.55), 1.8, 12),
        sawari: 0,
        glideTau: 0.04,
        click: 0,
        soft: 0.0005,
        vibCents: 14,
      };
    }
    return {
      amp: amp * 0.34,
      out: 0,
      beta: 0.06 + 0.36 * y,
      excLP: clamp(0.92 - 0.62 * y + 0.18 * vel, 0.12, 0.98),
      S: clamp(0.16 + 0.3 * y - 0.06 * vel, 0.08, 0.48),
      t60: clamp(8 * Math.pow(130 / freq, 0.58), 1.4, 11),
      sawari: 0,
      glideTau: 0.045,
      click: 0,
      soft: 0.0008 + 0.0012 * y,
      vibCents: 14,
    };
  }

  private playString(kind: KsKind, key: number, t: number, freq: number, amp: number, pan: number, y: number, vel: number, reuseSlot: number): ActiveVoice {
    const p = this.ksParams(kind, freq, amp, y, vel);
    const ks = this.ks;
    let v: ActiveVoice;
    if (ks) {
      const slot = reuseSlot >= 0 ? reuseSlot : this.allocSlot(t);
      ks.port.postMessage({
        type: 'pluck',
        slot,
        t,
        freq,
        amp: p.amp,
        pan,
        out: p.out,
        beta: p.beta,
        excLP: p.excLP,
        S: p.S,
        t60: p.t60,
        sawari: p.sawari,
        glideTau: p.glideTau,
        click: p.click,
        soft: p.soft,
      });
      v = this.newVoice(key, t, freq, t + p.t60 * 0.85, p.vibCents, 0, p.glideTau);
      v.slot = slot;
      this.slotOwner[slot] = v;
      this.slotStart[slot] = t;
      this.slotEnd[slot] = t + p.t60 + 0.3;
    } else {
      v = this.playModal(kind, key, t, freq, p, pan, y);
    }

    // Harmonic ping: plucking near the top "touches" the octave node → glassy flageolet overtone
    const pingAmt = kind === 'celestial' ? 0.55 : kind === 'harp' ? clamp01((0.32 - y) / 0.32) : 0;
    if (pingAmt > 0.02 && freq * 2 < 16000) {
      this.attachNative(v, pan, this.synthBus);
      const ctx = this.ctx as AudioContext;
      const g = ctx.createGain();
      const peak = 0.1 * amp * pingAmt;
      const tau = clamp(0.55 * Math.pow(440 / freq, 0.3), 0.18, 1.1);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.004);
      g.gain.setTargetAtTime(0, t + 0.004, tau);
      g.connect(v.out as GainNode);
      v.nodes.push(g);
      const stop = t + 0.004 + tau * 7;
      this.addOsc(v, 'sine', freq * 2, t, stop, g);
      if (kind === 'celestial' && freq * 3 < 16000) {
        const g3 = ctx.createGain();
        g3.gain.setValueAtTime(0, t);
        g3.gain.linearRampToValueAtTime(peak * 0.35, t + 0.003);
        g3.gain.setTargetAtTime(0, t + 0.003, tau * 0.6);
        g3.connect(v.out as GainNode);
        v.nodes.push(g3);
        this.addOsc(v, 'sine', freq * 3.0, t, stop, g3);
      }
      if (v.slot < 0) v.end = Math.max(v.end, stop);
    }
    return v;
  }

  /** Fallback string when AudioWorklet is unavailable: pluck-position PeriodicWave + closing lowpass. */
  private playModal(kind: KsKind, key: number, t: number, freq: number, p: KsParams, pan: number, y: number): ActiveVoice {
    const ctx = this.ctx as AudioContext;
    const end = t + p.t60 + 0.2;
    const v = this.newVoice(key, t, freq, end, p.vibCents, 300, p.glideTau);
    const dest = p.out === 1 ? this.kotoBody : this.harpBody;
    this.attachNative(v, pan, dest);
    const out = v.out as GainNode;
    const env = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = kind === 'koto' ? 2.2 : 0.7;
    lp.frequency.setValueAtTime(Math.min(18000, freq * (10 + 20 * (1 - y))), t);
    lp.frequency.setTargetAtTime(Math.min(16000, freq * 1.8 + 200), t + 0.003, p.t60 * 0.12);
    v.filterDetune.push(lp.detune);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(p.amp * 1.4, t + 0.0015);
    env.gain.setTargetAtTime(0, t + 0.0015, p.t60 / 6.9);
    lp.connect(env);
    env.connect(out);
    v.nodes.push(env, lp);
    this.addOsc(v, this.pluckWave(kind, y), freq, t, end, lp);
    if (kind === 'koto') {
      const g2 = ctx.createGain();
      g2.gain.value = 0.3;
      g2.connect(lp);
      v.nodes.push(g2);
      this.addOsc(v, this.pluckWave(kind, y), freq * 1.004, t, end, g2);
    }
    return v;
  }

  private pluckWave(kind: KsKind, y: number): PeriodicWave {
    const bucket = Math.round(clamp01(y) * 6);
    const key = `${kind}:${bucket}`;
    const cached = this.waveCache.get(key);
    if (cached) return cached;
    const ctx = this.ctx as AudioContext;
    const yb = bucket / 6;
    const N = 32;
    const real = new Float32Array(N + 1);
    const imag = new Float32Array(N + 1);
    const beta = kind === 'koto' ? 0.05 + 0.1 * yb : kind === 'celestial' ? 0.08 + 0.28 * yb : 0.06 + 0.36 * yb;
    const pw = kind === 'koto' ? 0.85 : kind === 'celestial' ? 1.0 : 1.15 + 0.5 * yb;
    for (let h = 1; h <= N; h++) {
      let a = Math.abs(Math.sin(h * Math.PI * beta)) / Math.pow(h, pw);
      if (kind === 'koto' && h >= 6 && h <= 14) a *= 1.4;
      imag[h] = a;
    }
    const w = ctx.createPeriodicWave(real, imag);
    this.waveCache.set(key, w);
    return w;
  }

  /** Glass marimba / celesta partials (1 : 2.756 : 5.404) + FM mallet brightness + soft noise tick. */
  private addBells(v: ActiveVoice, t: number, freq: number, amp: number, y: number, vel: number, lengthScale: number): void {
    const ctx = this.ctx;
    if (!ctx || !v.out) return;
    const T1 = clamp(4.2 * Math.pow(440 / freq, 0.35), 1.6, 7) * lengthScale;
    const bright = 1 - 0.6 * y;
    const atk = 0.0022 + 0.004 * y;
    const partials: [number, number, number][] = [
      [1, 1, T1],
      [2.756, 0.38 * (0.5 + bright), T1 * 0.32],
      [5.404, 0.2 * bright, T1 * 0.12],
      [2.0046, 0.07, T1 * 0.7],
    ];
    const out = v.out;
    let end = t;
    let carrier: OscillatorNode | null = null;
    for (const [ratio, lvl, T] of partials) {
      const f = freq * ratio;
      if (f > 17000) continue;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(amp * lvl, t + atk);
      g.gain.setTargetAtTime(0, t + atk, T / 6.9);
      g.connect(out);
      v.nodes.push(g);
      const stop = t + atk + T + 0.1;
      end = Math.max(end, stop);
      const o = this.addOsc(v, 'sine', f, t, stop, g);
      if (!carrier) carrier = o;
    }
    // FM mallet sparkle on the fundamental (ratio 1 → harmonic, decays to a pure tone)
    if (carrier) {
      const mg = ctx.createGain();
      const idx = freq * (0.9 + 2.2 * vel) * bright;
      mg.gain.setValueAtTime(idx, t);
      mg.gain.setTargetAtTime(0, t, 0.09);
      mg.connect(carrier.frequency);
      v.nodes.push(mg);
      this.addOsc(v, 'sine', freq, t, t + 0.9, mg);
    }
    // soft mallet tick
    if (this.noise) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = Math.min(freq * 3.2, 9000);
      bp.Q.value = 1.5;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0, t);
      ng.gain.linearRampToValueAtTime(amp * 0.5 * vel, t + 0.001);
      ng.gain.setTargetAtTime(0, t + 0.001, 0.008);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      src.start(t, Math.random() * 1.2);
      src.stop(t + 0.12);
      v.sources.push(src);
      v.nodes.push(src, bp, ng);
    }
    v.end = Math.max(v.end, end);
  }

  /** Lush cosmic synth: stereo detuned saws + triangle + sub, velocity-mapped resonant LP sweep. */
  private playNebula(key: number, t: number, freq: number, amp: number, pan: number, y: number, vel: number): ActiveVoice {
    const ctx = this.ctx as AudioContext;
    const relAt = t + 0.75;
    const relTau = 0.85;
    const end = relAt + relTau * 6.5;
    const v = this.newVoice(key, t, freq, end, 12, 900, 0.04);
    this.attachNative(v, 0, this.synthBus);
    const out = v.out as GainNode;
    const bright = 1 - 0.55 * y;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.Q.value = 2 + 6 * vel;
    const cut0 = Math.min(16000, freq * 1.2 + 180);
    const peak = Math.min(16000, freq * (2.5 + 12 * vel * bright) + 600);
    const sus = Math.min(9000, freq * (1.6 + 2 * bright) + 350);
    filt.frequency.setValueAtTime(cut0, t);
    filt.frequency.setTargetAtTime(peak, t, 0.012 + 0.02 * (1 - vel));
    filt.frequency.setTargetAtTime(sus, t + 0.09, 0.55);
    v.filterDetune.push(filt.detune);
    const env = ctx.createGain();
    const a = amp * 0.2;
    const atk = 0.006 + 0.03 * (1 - vel);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(a, t + atk);
    env.gain.setTargetAtTime(a * 0.5, t + atk, 0.4);
    env.gain.setTargetAtTime(0, relAt, relTau);
    filt.connect(env);
    env.connect(out);
    v.nodes.push(filt, env);

    const layer = (type: OscillatorType, f: number, lvl: number, p: number): void => {
      const g = ctx.createGain();
      g.gain.value = lvl;
      const sp = ctx.createStereoPanner();
      sp.pan.value = clamp(p, -1, 1);
      g.connect(sp);
      sp.connect(filt);
      v.nodes.push(g, sp);
      this.addOsc(v, type, f, t, end, g);
    };
    layer('sawtooth', freq * Math.pow(2, -8 / 1200), 0.22, pan - 0.45);
    layer('sawtooth', freq * Math.pow(2, 8 / 1200), 0.22, pan + 0.45);
    layer('triangle', freq, 0.3, pan);
    if (freq * 0.5 >= 30) layer('sine', freq * 0.5, 0.32 * (0.5 + 0.5 * y), pan * 0.5);
    return v;
  }

  /** Warm Moog-style bass: dual saws + pulse + sine body through a cascaded resonant LP with punchy envelope. */
  private playBass(key: number, t: number, freq: number, amp: number, pan: number, y: number, vel: number): ActiveVoice {
    const ctx = this.ctx as AudioContext;
    const relAt = t + 0.7;
    const relTau = 0.75;
    const end = relAt + relTau * 6.5;
    const v = this.newVoice(key, t, freq, end, 10, 1200, 0.035);
    this.attachNative(v, pan * 0.25, this.bassIn);
    const out = v.out as GainNode;
    const f1 = ctx.createBiquadFilter();
    const f2 = ctx.createBiquadFilter();
    f1.type = 'lowpass';
    f2.type = 'lowpass';
    f1.Q.value = 0.7;
    f2.Q.value = 5 + 3 * vel;
    const start = Math.min(8000, freq * (5 + 22 * vel * (1 - 0.5 * y)) + 200);
    const rest = freq * 2.2 + 90;
    for (const f of [f1, f2]) {
      f.frequency.setValueAtTime(start, t);
      f.frequency.setTargetAtTime(rest, t + 0.005, 0.09 + 0.15 * y);
      v.filterDetune.push(f.detune);
    }
    const env = ctx.createGain();
    const a = amp * 0.3;
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(a, t + 0.004);
    env.gain.setTargetAtTime(a * 0.55, t + 0.004, 0.25);
    env.gain.setTargetAtTime(0, relAt, relTau);
    f1.connect(f2);
    f2.connect(env);
    env.connect(out);
    v.nodes.push(f1, f2, env);
    const layer = (type: OscillatorType, f: number, lvl: number): void => {
      const g = ctx.createGain();
      g.gain.value = lvl;
      g.connect(f1);
      v.nodes.push(g);
      this.addOsc(v, type, f, t, end, g);
    };
    layer('sawtooth', freq, 0.42);
    layer('sawtooth', freq * Math.pow(2, 7 / 1200), 0.3);
    layer('square', freq, 0.14);
    layer('sine', freq, 0.5);
    return v;
  }
}
