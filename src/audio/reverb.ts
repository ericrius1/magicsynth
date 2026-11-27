// MagicSynth spatial FX: procedural hall reverb, octave-up shimmer, ping-pong echo, warm master bus + limiter.
// Pure Web Audio, no external files, no worklets (100% Chrome / Safari safe).

export interface SpatialFX {
  input: GainNode;
  output: AudioNode;
  setMix(reverbMix: number, shimmer: number): void;
  dispose(): void;
}

interface IROptions {
  seconds: number;
  rt60: number;
  dampStart: number;
  dampEnd: number;
  dampTau: number;
  early: number;
  fadeIn: number;
  densStart: number;
  densEnd: number;
  seed: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Velvet-noise stereo impulse response: sparse ±1 impulses with rising density (diffuse but never grainy),
 * exponential decay, time-varying 2-pole damping (bright onset → warm, silky tail), plus a cluster of
 * decorrelated early reflections. Independent noise per channel gives a wide, enveloping image.
 */
function synthIR(ctx: BaseAudioContext, o: IROptions): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(o.seconds * sr));
  const buf = ctx.createBuffer(2, len, sr);
  let globalPeak = 1e-9;

  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    const rng = mulberry32(o.seed + ch * 7919);

    // velvet noise
    let t = 0;
    while (t < len) {
      const time = t / sr;
      const dens = o.densStart + (o.densEnd - o.densStart) * Math.min(1, time / 0.3);
      const td = sr / dens;
      const k = Math.floor(t + rng() * td);
      if (k < len) d[k] += rng() < 0.5 ? -1 : 1;
      t += td;
    }

    // envelope + time-varying damping + DC block
    const decayK = -6.9078 / o.rt60;
    const twoPiOverSr = (2 * Math.PI) / sr;
    let y1 = 0;
    let y2 = 0;
    let dcx = 0;
    let dcy = 0;
    for (let i = 0; i < len; i++) {
      const time = i / sr;
      const fc = o.dampEnd + (o.dampStart - o.dampEnd) * Math.exp(-time / o.dampTau);
      const a = 1 - Math.exp(-twoPiOverSr * fc);
      y1 += a * (d[i] - y1);
      y2 += a * (y1 - y2);
      let env = Math.exp(decayK * time);
      if (time < o.fadeIn) {
        const f = time / o.fadeIn;
        env *= f * f * (3 - 2 * f);
      }
      // partially compensate the energy lost to damping so the warm tail keeps its length
      env *= Math.pow(o.dampStart / fc, 0.35);
      const v = y2 * env;
      const hp = v - dcx + 0.9995 * dcy;
      dcx = v;
      dcy = hp;
      d[i] = hp;
    }

    // early reflections (soft 5-tap hann blips, slightly damped)
    for (let k = 0; k < o.early; k++) {
      const p = k / Math.max(1, o.early);
      const tm = 0.007 + 0.078 * Math.pow(p, 1.35) + rng() * 0.004;
      const g = 0.55 * Math.pow(1 - p, 1.2) * (0.45 + 0.55 * rng()) * (rng() < 0.5 ? -1 : 1);
      const c = Math.floor(tm * sr);
      for (let j = -2; j <= 2; j++) {
        const idx = c + j;
        if (idx >= 0 && idx < len) d[idx] += g * (0.5 + 0.5 * Math.cos((j / 3) * Math.PI));
      }
    }

    for (let i = 0; i < len; i++) {
      const a = Math.abs(d[i]);
      if (a > globalPeak) globalPeak = a;
    }
  }

  const norm = 0.9 / globalPeak;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] *= norm;
    // tiny fade-out at the very end so the tail never truncates
    const fo = Math.min(len, Math.floor(0.05 * sr));
    for (let i = 0; i < fo; i++) d[len - 1 - i] *= i / fo;
  }
  return buf;
}

/** Linear up to 0.72, then a smooth tanh knee into a 0.985 ceiling — inaudible on music, impossible to clip. */
function softClipCurve(n = 4096): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const knee = 0.72;
  const ceil = 0.985;
  const range = ceil - knee;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    const y = ax <= knee ? ax : knee + range * Math.tanh((ax - knee) / range);
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

function biquad(ctx: BaseAudioContext, type: BiquadFilterType, freq: number, q = 0.707, gain = 0): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  f.gain.value = gain;
  return f;
}

export function createSpatialFX(ctx: AudioContext): SpatialFX {
  const sr = ctx.sampleRate;
  const nodes: AudioNode[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };
  const gainNode = (v: number): GainNode => {
    const g = track(ctx.createGain());
    g.gain.value = v;
    return g;
  };

  const input = gainNode(1);
  const sum = gainNode(1);

  // --- dry -----------------------------------------------------------------
  const dry = gainNode(0.86);
  input.connect(dry);
  dry.connect(sum);

  // --- concert hall / cathedral reverb -------------------------------------
  const preDelay = track(ctx.createDelay(0.25));
  preDelay.delayTime.value = 0.026;
  const verbHP = track(biquad(ctx, 'highpass', 150, 0.6));
  const verbLowCut = track(biquad(ctx, 'lowshelf', 320, 0.707, -3));
  const hall = track(ctx.createConvolver());
  hall.normalize = true;
  hall.buffer = synthIR(ctx, {
    seconds: 5.6,
    rt60: 4.4,
    dampStart: 11000,
    dampEnd: 1900,
    dampTau: 1.3,
    early: 18,
    fadeIn: 0.018,
    densStart: 1800,
    densEnd: 9000,
    seed: 0x5eed,
  });
  const verbLP = track(biquad(ctx, 'lowpass', 10500, 0.5));
  const wet = gainNode(0);
  input.connect(preDelay);
  preDelay.connect(verbHP);
  verbHP.connect(verbLowCut);
  verbLowCut.connect(hall);
  hall.connect(verbLP);
  verbLP.connect(wet);
  wet.connect(sum);

  // --- shimmer: octave-up delay-line pitch shifter inside a bright reverb feedback loop ----
  // Two crossfaded delay taps whose delay ramps down at 1 s/s (= pitch ×2). One 4-channel looping buffer
  // drives both delay ramps + both sin² crossfade windows so they stay sample-locked forever.
  const shimSend = gainNode(0);
  const shimSum = gainNode(1);
  input.connect(shimSend);
  shimSend.connect(shimSum);

  const win = 0.11;
  const winLen = Math.max(64, Math.round(win * sr));
  const modBuf = ctx.createBuffer(4, winLen, sr);
  {
    const m1 = modBuf.getChannelData(0);
    const m2 = modBuf.getChannelData(1);
    const f1 = modBuf.getChannelData(2);
    const f2 = modBuf.getChannelData(3);
    for (let i = 0; i < winLen; i++) {
      const ph = i / winLen;
      const ph2 = (ph + 0.5) % 1;
      m1[i] = 1 - ph;
      m2[i] = 1 - ph2;
      const s1 = Math.sin(Math.PI * ph);
      const s2 = Math.sin(Math.PI * ph2);
      f1[i] = s1 * s1;
      f2[i] = s2 * s2;
    }
  }
  const modSrc = ctx.createBufferSource();
  modSrc.buffer = modBuf;
  modSrc.loop = true;
  const split = track(ctx.createChannelSplitter(4));
  modSrc.connect(split);

  const shiftOut = gainNode(1);
  for (let k = 0; k < 2; k++) {
    const delay = track(ctx.createDelay(0.4));
    delay.delayTime.value = 0.004;
    const depth = gainNode(win);
    split.connect(depth, k);
    depth.connect(delay.delayTime);
    const fade = gainNode(0);
    split.connect(fade.gain, 2 + k);
    shimSum.connect(delay);
    delay.connect(fade);
    fade.connect(shiftOut);
  }
  const shimHP = track(biquad(ctx, 'highpass', 520, 0.6));
  const shimLP = track(biquad(ctx, 'lowpass', 8200, 0.6));
  const shimVerb = track(ctx.createConvolver());
  shimVerb.normalize = true;
  shimVerb.buffer = synthIR(ctx, {
    seconds: 7,
    rt60: 6.2,
    dampStart: 13500,
    dampEnd: 4800,
    dampTau: 2.2,
    early: 0,
    fadeIn: 0.06,
    densStart: 4000,
    densEnd: 11000,
    seed: 0xc1e57a,
  });
  const shimOut = gainNode(0);
  const shimFb = gainNode(0.15);
  const shimFbDelay = track(ctx.createDelay(0.2));
  shimFbDelay.delayTime.value = 0.045;
  shiftOut.connect(shimHP);
  shimHP.connect(shimLP);
  shimLP.connect(shimVerb);
  shimVerb.connect(shimOut);
  shimOut.connect(sum);
  shimVerb.connect(shimFb);
  shimFb.connect(shimFbDelay);
  shimFbDelay.connect(shimSum);

  // --- ping-pong echo (dotted-eighth feel @ ~108 bpm), damped in the feedback path ----------
  const echoSend = gainNode(0.08);
  const echoMono = track(ctx.createGain());
  echoMono.channelCount = 1;
  echoMono.channelCountMode = 'explicit';
  echoMono.channelInterpretation = 'speakers';
  const echoHP = track(biquad(ctx, 'highpass', 260, 0.6));
  const dL = track(ctx.createDelay(1.5));
  const dR = track(ctx.createDelay(1.5));
  dL.delayTime.value = 0.4167;
  dR.delayTime.value = 0.4167;
  const lpL = track(biquad(ctx, 'lowpass', 3400, 0.5));
  const lpR = track(biquad(ctx, 'lowpass', 2900, 0.5));
  const echoFb = gainNode(0.36);
  const merger = track(ctx.createChannelMerger(2));
  const echoReturn = gainNode(0.5);
  const echoToVerb = gainNode(0.32);
  input.connect(echoSend);
  echoSend.connect(echoMono);
  echoMono.connect(echoHP);
  echoHP.connect(dL);
  dL.connect(lpL);
  lpL.connect(merger, 0, 0);
  lpL.connect(dR);
  dR.connect(lpR);
  lpR.connect(merger, 0, 1);
  lpR.connect(echoFb);
  echoFb.connect(dL);
  merger.connect(echoReturn);
  echoReturn.connect(sum);
  echoReturn.connect(echoToVerb);
  echoToVerb.connect(preDelay);

  // --- master bus: subsonic HP → warm tilt EQ → glue compressor → limiter → soft clip ----------
  const subHP = track(biquad(ctx, 'highpass', 26, 0.7));
  const warm = track(biquad(ctx, 'lowshelf', 180, 0.707, 1.8));
  const mud = track(biquad(ctx, 'peaking', 380, 0.9, -1.2));
  const air = track(biquad(ctx, 'highshelf', 7800, 0.707, -1.6));
  const glue = track(ctx.createDynamicsCompressor());
  glue.threshold.value = -20;
  glue.knee.value = 18;
  glue.ratio.value = 3.2;
  glue.attack.value = 0.006;
  glue.release.value = 0.24;
  const limiter = track(ctx.createDynamicsCompressor());
  limiter.threshold.value = -5;
  limiter.knee.value = 2;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.0015;
  limiter.release.value = 0.12;
  const clip = track(ctx.createWaveShaper());
  clip.curve = softClipCurve();
  clip.oversample = '4x';
  const output = gainNode(0.9);
  sum.connect(subHP);
  subHP.connect(warm);
  warm.connect(mud);
  mud.connect(air);
  air.connect(glue);
  glue.connect(limiter);
  limiter.connect(clip);
  clip.connect(output);

  modSrc.start(ctx.currentTime + 0.01);

  // --- mix control ---------------------------------------------------------
  let lastR = -1;
  let lastS = -1;
  const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const ramp = (p: AudioParam, v: number, now: number, tau = 0.12): void => {
    p.setTargetAtTime(v, now, tau);
  };

  function setMix(reverbMix: number, shimmer: number): void {
    const r = clamp01(reverbMix);
    const s = clamp01(shimmer);
    if (Math.abs(r - lastR) < 0.002 && Math.abs(s - lastS) < 0.002) return;
    lastR = r;
    lastS = s;
    const now = ctx.currentTime;
    ramp(dry.gain, 1 - 0.3 * r, now);
    ramp(wet.gain, 0.95 * Math.pow(r, 0.85), now);
    ramp(echoSend.gain, 0.04 + 0.12 * r, now);
    ramp(shimSend.gain, s * (0.3 + 0.45 * r), now);
    ramp(shimOut.gain, 0.62 * s * (0.55 + 0.45 * r), now);
    ramp(shimFb.gain, 0.12 + 0.3 * s, now, 0.25);
  }

  setMix(0.45, 0.35);

  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    try {
      modSrc.stop();
    } catch {
      /* already stopped */
    }
    try {
      modSrc.disconnect();
    } catch {
      /* noop */
    }
    for (const n of nodes) {
      try {
        n.disconnect();
      } catch {
        /* noop */
      }
    }
    hall.buffer = null;
    shimVerb.buffer = null;
  }

  return { input, output, setMix, dispose };
}
