// Weft WebGPU Multi-Pass Visual Engine for MagicSynth
// Pipeline per frame:
//   1. GPU 2D Wave/Aurora Resonance Field Compute (ping-pong 256x160)
//   2. GPU 32,768 Particle Inject + Curl-Flow Compute
//   3. HDR Scene Pass (rgba16float): Cosmic Backdrop + Webcam Aura -> Luminous Strings -> Sparks -> Hand Constellations & Chime Orbs
//   4. 5-Level Energy-Conserving CoD:AW HDR Bloom Pyramid (downsample + additive tent upsample)
//   5. Vivid HDR + Display P3 Composite Pass -> Screen
//   6. Pure-GPU Liquid Glass UI Pass -> Screen (samples quarter-res bloom for real-time frosted glass refraction!)
import { createKit, Kit, Ref, type RunEntry, type Texture } from '@ericrius1/weft';
import fieldShader from '../shaders/field.wgsl';
import particlesShader from '../shaders/particles.wgsl';
import backdropShader from '../shaders/backdrop.wgsl';
import stringsShader from '../shaders/strings.wgsl';
import handsShader from '../shaders/hands.wgsl';
import bloomShader from '../shaders/bloom.wgsl';
import postShader from '../shaders/post.wgsl';
import uiShader from '../shaders/ui.wgsl';
import type {
  AppSettings,
  ChimeOrb,
  KeyPalette,
  StringSimState,
  TrackedHand,
} from '../types';
import { STRING_BOTTOM_Y, STRING_TOP_Y, type ParticleSpawn, type Shockwave } from '../sim/strings';
import { GpuFontAtlas } from '../ui/fontAtlas';
import { UI_PRIM_BYTES } from '../ui/gpuUi';

const FIELD_W = 256;
const FIELD_H = 160;
const MAX_PARTICLES = 32768;
const MAX_SPAWNS = 512;
const MAX_IMPULSES = 48;
const MAX_STRINGS = 16;
const STRING_SEGMENTS = 64;
const MAX_FX_PRIMS = 512;

// MediaPipe 21-landmark anatomical hand skeleton connections
const HAND_BONES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // index
  [0, 9], [9, 10], [10, 11], [11, 12],  // middle
  [0, 13], [13, 14], [14, 15], [15, 16],// ring
  [0, 17], [17, 18], [18, 19], [19, 20],// pinky
  [5, 9], [9, 13], [13, 17], [1, 5],    // palm arch
];

export interface RenderFrameInput {
  time: number;
  dt: number;
  settings: AppSettings;
  palette: KeyPalette;
  audioLevel: number;
  palmGlow: number;
  strings: readonly StringSimState[];
  orbs: readonly ChimeOrb[];
  hands: readonly TrackedHand[];
  shockwaves: readonly Shockwave[];
  spawns: readonly ParticleSpawn[];
  hoveredString: number;
  uiData: Float32Array;
  uiCount: number;
  camReady: boolean;
  camAspect: number;
}

export class MagicRenderEngine {
  readonly kit: Kit;
  readonly fontAtlas: GpuFontAtlas;

  private camTex: Texture;
  private camRef: Ref<Texture>;
  private spawnCursor = 0;

  // CPU staging arrays (zero per-frame GC allocation)
  private impulseF32 = new Float32Array(MAX_IMPULSES * 8);
  private impulseU32 = new Uint32Array(this.impulseF32.buffer);
  private spawnF32 = new Float32Array(MAX_SPAWNS * 12);
  private stringF32 = new Float32Array(MAX_STRINGS * 16);
  private stringU32 = new Uint32Array(this.stringF32.buffer);
  private fxF32 = new Float32Array(MAX_FX_PRIMS * 16);
  private fxU32 = new Uint32Array(this.fxF32.buffer);

  // Uniform buffers
  private fieldU: ReturnType<Kit['uniforms']>;
  private particleU: ReturnType<Kit['uniforms']>;
  private backdropU: ReturnType<Kit['uniforms']>;
  private stringU: ReturnType<Kit['uniforms']>;
  private postU: ReturnType<Kit['uniforms']>;
  private uiU: ReturnType<Kit['uniforms']>;

  // Storage buffers
  private impulseBuf: ReturnType<Kit['storage']>;
  private spawnBuf: ReturnType<Kit['storage']>;
  private stringBuf: ReturnType<Kit['storage']>;
  private fxBuf: ReturnType<Kit['storage']>;
  private uiBuf: ReturnType<Kit['storage']>;

  // Dynamic draw counts
  private currentSpawnCount = 0;
  private currentStringCount = 12;
  private currentFxCount = 0;
  private currentUiCount = 0;

  // Prebuilt run list
  private runList: RunEntry[] = [];

  private constructor(kit: Kit) {
    this.kit = kit;
    this.fontAtlas = new GpuFontAtlas(kit);

    // 1. Webcam texture (4x4 dark placeholder until webcam streams, auto-resized on first frame via Ref)
    this.camTex = kit.texture({
      label: 'cam.placeholder',
      format: 'rgba8unorm',
      size: [4, 4],
      usage: ['sample', 'copy-dst', 'render'],
    });
    this.camTex.write(new Uint8Array(4 * 4 * 4));
    this.camRef = new Ref(() => this.camTex, 'cam.ref');

    // 2. 2D Wave & Resonance Field ping-pong buffer (256 x 160 vec4f)
    const fieldPP = kit.pingpong(
      (i) => kit.storage({ label: `field.${i}`, count: FIELD_W * FIELD_H, stride: 16 }),
      'field',
    );
    this.impulseBuf = kit.storage({ label: 'field.impulses', count: MAX_IMPULSES, stride: 32 });
    this.fieldU = kit.uniforms(fieldShader.structs.FieldParams, 'field.params').set({
      dims: [FIELD_W, FIELD_H],
      damping: 0.968,
      speed: 0.28,
      energyDecay: 0.922,
      audioLevel: 0,
      impulseCount: 0,
      pad: 0,
    });

    const fieldStep = kit.compute(fieldShader, {
      label: 'field.step',
      entry: 'step',
      bind: {
        fp: this.fieldU,
        prev: fieldPP.read,
        next: fieldPP.write,
        impulses: this.impulseBuf,
      },
      threads: [FIELD_W, FIELD_H],
    });

    // 3. 32,768 GPU Particles (inject + curl-flow step)
    const particleBuf = kit.storage({ label: 'particles.state', count: MAX_PARTICLES, stride: 48 });
    this.spawnBuf = kit.storage({ label: 'particles.spawns', count: MAX_SPAWNS, stride: 48 });
    this.particleU = kit.uniforms(particlesShader.structs.ParticleParams, 'particles.params').set({
      dt: 1 / 60,
      time: 0,
      audioLevel: 0,
      spawnCount: 0,
      spawnCursor: 0,
      maxCount: MAX_PARTICLES,
      hand0Active: 0,
      hand1Active: 0,
      hand0: [0.5, 0.5, 0, 0],
      hand1: [0.5, 0.5, 0, 0],
      paletteA: [0.3, 0.7, 1.0, 1],
      paletteB: [0.7, 0.3, 1.0, 1],
    });

    const particleInject = kit.compute(particlesShader, {
      label: 'particles.inject',
      entry: 'inject',
      bind: { pp: this.particleU, particles: particleBuf, spawns: this.spawnBuf },
      threads: () => [Math.max(1, this.currentSpawnCount)],
      enabled: () => this.currentSpawnCount > 0,
    });
    const particleStep = kit.compute(particlesShader, {
      label: 'particles.step',
      entry: 'step',
      bind: { pp: this.particleU, particles: particleBuf },
      threads: [MAX_PARTICLES],
    });

    // 4. Main HDR Scene Target + 5-Level Bloom Pyramid
    const hdr = kit.texture({ label: 'scene.hdr', format: 'rgba16float', size: 'render' });
    const bloom0 = kit.texture({ label: 'bloom.0', format: 'rgba16float', size: 'render', scale: 0.5 });
    const bloom1 = kit.texture({ label: 'bloom.1', format: 'rgba16float', size: 'render', scale: 0.25 });
    const bloom2 = kit.texture({ label: 'bloom.2', format: 'rgba16float', size: 'render', scale: 0.125 });
    const bloom3 = kit.texture({ label: 'bloom.3', format: 'rgba16float', size: 'render', scale: 0.0625 });
    const bloom4 = kit.texture({ label: 'bloom.4', format: 'rgba16float', size: 'render', scale: 0.03125 });

    // Scene Pass Draws
    this.backdropU = kit.uniforms(backdropShader.structs.BackdropUniforms, 'backdrop.u');
    this.stringU = kit.uniforms(stringsShader.structs.StringUniforms, 'strings.u').set({
      topY: STRING_TOP_Y,
      bottomY: STRING_BOTTOM_Y,
      segments: STRING_SEGMENTS,
      audioLevel: 0,
    });
    this.stringBuf = kit.storage({ label: 'strings.data', count: MAX_STRINGS, stride: 64 });
    this.fxBuf = kit.storage({ label: 'fx.prims', count: MAX_FX_PRIMS, stride: 64 });

    const scenePass = kit.pass({
      label: 'scene.hdr',
      color: [{ target: hdr, clear: [0.008, 0.01, 0.022, 1] }],
    });

    scenePass.fullscreen(backdropShader, {
      label: 'backdrop',
      bind: { bg: this.backdropU, fieldBuf: fieldPP.read, camTex: this.camRef },
    });

    scenePass.draw(stringsShader, {
      label: 'strings',
      bind: { su: this.stringU, strings: this.stringBuf },
      blend: 'premultiplied',
      cull: 'none',
      count: STRING_SEGMENTS * 6,
      instances: () => this.currentStringCount,
    });

    scenePass.draw(particlesShader, {
      label: 'particles.draw',
      vertex: 'vs',
      fragment: 'fs',
      bind: { renderParticles: particleBuf },
      blend: 'premultiplied',
      cull: 'none',
      count: 6,
      instances: MAX_PARTICLES,
    });

    scenePass.draw(handsShader, {
      label: 'hands.and.orbs',
      bind: { fxPrims: this.fxBuf },
      blend: 'premultiplied',
      cull: 'none',
      count: 6,
      instances: () => this.currentFxCount,
    });

    // 5. 5-Level Bloom Pyramid (13-tap Karis down + 9-tap additive tent up)
    const mkBloomPass = (
      label: string,
      srcTex: Texture,
      dstTex: Texture,
      entry: 'fs_down' | 'fs_up',
      first: number,
      threshold: number,
      weight: number,
      additive: boolean,
    ) => {
      const u = kit.uniforms(bloomShader.structs.BloomUniforms, `${label}.u`).set({
        first,
        threshold,
        weight,
        pad: 0,
      });
      const p = kit.pass({
        label,
        color: [{ target: dstTex, clear: additive ? false : [0, 0, 0, 1] }],
      });
      p.fullscreen(bloomShader, {
        label: `${label}.fs`,
        fragment: entry,
        bind: { bu: u, src: srcTex },
        blend: additive ? 'add' : 'opaque',
      });
      return p;
    };

    const bd0 = mkBloomPass('bloom.d0', hdr, bloom0, 'fs_down', 1, 0.88, 1.0, false);
    const bd1 = mkBloomPass('bloom.d1', bloom0, bloom1, 'fs_down', 0, 0.0, 1.0, false);
    const bd2 = mkBloomPass('bloom.d2', bloom1, bloom2, 'fs_down', 0, 0.0, 1.0, false);
    const bd3 = mkBloomPass('bloom.d3', bloom2, bloom3, 'fs_down', 0, 0.0, 1.0, false);
    const bd4 = mkBloomPass('bloom.d4', bloom3, bloom4, 'fs_down', 0, 0.0, 1.0, false);

    const bu3 = mkBloomPass('bloom.u3', bloom4, bloom3, 'fs_up', 0, 0.0, 0.78, true);
    const bu2 = mkBloomPass('bloom.u2', bloom3, bloom2, 'fs_up', 0, 0.0, 0.68, true);
    const bu1 = mkBloomPass('bloom.u1', bloom2, bloom1, 'fs_up', 0, 0.0, 0.56, true);
    const bu0 = mkBloomPass('bloom.u0', bloom1, bloom0, 'fs_up', 0, 0.0, 0.44, true);

    // 6. Final Vivid HDR + Display P3 Composite to Screen
    this.postU = kit.uniforms(postShader.structs.PostUniforms, 'post.u').set({
      exposure: 1.02,
      bloomAmount: 0.26,
      vignette: 0.38,
      saturation: 1.12,
      audioPulse: 0,
      pad0: 0,
      pad1: 0,
      pad2: 0,
    });
    const postPass = kit.pass({
      label: 'post.composite',
      color: [{ target: 'screen', clear: [0, 0, 0, 1] }],
    });
    postPass.fullscreen(postShader, {
      label: 'post.fs',
      bind: { post: this.postU, hdrTex: hdr, bloomTex: bloom0 },
      constants: {
        HDR: kit.hdr.enabled ? 1 : 0,
        P3: kit.hdr.colorSpace === 'display-p3' ? 1 : 0,
      },
    });

    // 7. Pure-GPU Liquid Glass UI Pass (on top of screen, sampling bloom1 for real-time frosted backdrop blur!)
    this.uiU = kit.uniforms(uiShader.structs.UiView, 'ui.view').set({
      cssSize: [1280, 720],
      dpr: 2,
      time: 0,
    });
    this.uiBuf = kit.storage({ label: 'ui.prims', count: 2048, stride: UI_PRIM_BYTES });

    const uiPass = kit.pass({
      label: 'ui.glass',
      color: [{ target: 'screen', clear: false }],
    });
    uiPass.draw(uiShader, {
      label: 'ui.draw',
      bind: {
        uvInfo: this.uiU,
        uiPrims: this.uiBuf,
        fontTex: this.fontAtlas.texture,
        blurBg: bloom1,
      },
      constants: { P3: kit.hdr.colorSpace === 'display-p3' ? 1 : 0 },
      blend: 'premultiplied',
      cull: 'none',
      count: 6,
      instances: () => this.currentUiCount,
    });

    // Expose live tuning sliders in Weft's ` debug overlay
    kit.overlay.tweak(this.postU, 'post / bloom');
    kit.overlay.tweak(this.fieldU, 'aurora field');

    this.runList = [
      fieldStep,
      fieldPP.swap,
      particleInject,
      particleStep,
      scenePass,
      bd0, bd1, bd2, bd3, bd4,
      bu3, bu2, bu1, bu0,
      postPass,
      uiPass,
    ];
  }

  static async create(canvas: HTMLCanvasElement): Promise<MagicRenderEngine> {
    const kit = await createKit(canvas, {
      hdr: true,
      maxPixelRatio: 2,
      powerPreference: 'high-performance',
    });
    const engine = new MagicRenderEngine(kit);
    const t0 = performance.now();
    const res = await kit.ready();
    console.log(
      `[MagicSynth] Weft ready: ${res.pipelines} pipelines (${res.distinct} distinct, ${res.failed} failed) in ${(performance.now() - t0).toFixed(0)} ms · ${
        kit.hdr.enabled ? `HDR ${kit.hdr.colorSpace}` : 'SDR'
      }`,
    );
    if (res.errors.length) {
      for (const e of res.errors) console.error(`[MagicSynth] pipeline error ${e.label}:`, e.message);
    }
    return engine;
  }

  uploadCameraFrame(video: HTMLVideoElement) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw <= 0 || vh <= 0) return;
    if (this.camTex.width !== vw || this.camTex.height !== vh) {
      this.kit.release(this.camTex);
      this.camTex = this.kit.texture({
        label: 'cam.video',
        format: 'rgba8unorm',
        size: [vw, vh],
        usage: ['sample', 'copy-dst', 'render'],
      });
    }
    try {
      this.camTex.writeImage(video);
    } catch {
      // Skip occasional not-ready frame during camera stream transitions
    }
  }

  render(input: RenderFrameInput) {
    const {
      time, dt, settings, palette, audioLevel, palmGlow,
      strings, orbs, hands, shockwaves, spawns, hoveredString,
      uiData, uiCount, camReady, camAspect,
    } = input;

    const [renderW, renderH] = this.kit.size.render;
    const [cssW, cssH] = this.kit.size.css;
    const scaleH = renderH / 900;

    // 1. Pack 2D Resonance Field impulses (active fingertips + plucked strings + excited orbs)
    let impCount = 0;
    const pushImpulse = (
      x: number, y: number, radius: number, strength: number,
      ex: number, ey: number, tint: number, kind: number,
    ) => {
      if (impCount >= MAX_IMPULSES) return;
      const o = impCount * 8;
      this.impulseF32[o + 0] = x;
      this.impulseF32[o + 1] = y;
      this.impulseF32[o + 2] = radius;
      this.impulseF32[o + 3] = strength;
      this.impulseF32[o + 4] = ex;
      this.impulseF32[o + 5] = ey;
      this.impulseF32[o + 6] = tint;
      this.impulseU32[o + 7] = kind;
      impCount++;
    };

    for (const s of strings) {
      if (s.flash > 0.18 || s.energy > 0.25) {
        const tint = strings.length > 1 ? s.index / (strings.length - 1) : 0.5;
        if (s.flash > 0.18) {
          const sy = STRING_TOP_Y + s.pluckY * (STRING_BOTTOM_Y - STRING_TOP_Y);
          pushImpulse(s.xNorm, sy, 0.045 + s.flash * 0.025, s.flash * 0.55, s.xNorm, sy, tint, 2);
        } else if (s.energy > 0.25) {
          pushImpulse(
            s.xNorm,
            STRING_TOP_Y + 0.08,
            0.022,
            Math.min(s.energy, 1.0) * 0.08,
            s.xNorm,
            STRING_BOTTOM_Y - 0.08,
            tint,
            1,
          );
        }
      }
    }
    for (const orb of orbs) {
      if (orb.energy > 0.15) {
        pushImpulse(orb.xNorm, orb.yNorm, 0.055 + orb.energy * 0.03, orb.energy * 0.65, orb.xNorm, orb.yNorm, 0.85, 2);
      }
    }
    for (const hand of hands) {
      if (!hand.active) continue;
      for (const tip of hand.tips) {
        const spd = Math.hypot(tip.vx, tip.vy);
        if (spd > 0.08) {
          pushImpulse(tip.x, tip.y, 0.032, Math.min(1.0, spd * 0.45), tip.prevX, tip.prevY, hand.id === 0 ? 0.25 : 0.75, 0);
        }
      }
    }

    if (impCount > 0) this.impulseBuf.write(this.impulseF32.subarray(0, impCount * 8));
    this.fieldU.set({
      audioLevel,
      impulseCount: impCount,
    });

    // 2. Pack GPU Particle Spawns
    const sc = Math.min(spawns.length, MAX_SPAWNS);
    this.currentSpawnCount = sc;
    if (sc > 0) {
      for (let i = 0; i < sc; i++) {
        const sp = spawns[i];
        const o = i * 12;
        this.spawnF32[o + 0] = sp.x;
        this.spawnF32[o + 1] = sp.y;
        this.spawnF32[o + 2] = sp.vx;
        this.spawnF32[o + 3] = sp.vy;
        this.spawnF32[o + 4] = sp.r;
        this.spawnF32[o + 5] = sp.g;
        this.spawnF32[o + 6] = sp.b;
        this.spawnF32[o + 7] = sp.size;
        this.spawnF32[o + 8] = sp.life;
        this.spawnF32[o + 9] = sp.kind;
        this.spawnF32[o + 10] = 0;
        this.spawnF32[o + 11] = 0;
      }
      this.spawnBuf.write(this.spawnF32.subarray(0, sc * 12));
    }

    const h0 = hands[0];
    const h1 = hands[1];
    this.particleU.set({
      dt,
      time,
      audioLevel,
      spawnCount: sc,
      spawnCursor: this.spawnCursor,
      hand0Active: h0.active ? 1 : 0,
      hand1Active: h1.active ? 1 : 0,
      hand0: [h0.palmX, h0.palmY, h0.palmOpen, h0.velocity],
      hand1: [h1.palmX, h1.palmY, h1.palmOpen, h1.velocity],
      paletteA: [palette.primary[0], palette.primary[1], palette.primary[2], 1],
      paletteB: [palette.secondary[0], palette.secondary[1], palette.secondary[2], 1],
    });
    this.spawnCursor = (this.spawnCursor + sc) % (MAX_PARTICLES - 1536);

    // 3. Backdrop Uniforms
    const camModeNum = settings.camMode === 'off' ? 0 : settings.camMode === 'aura' ? 1 : 2;
    this.backdropU.set({
      deepColor: [palette.deep[0], palette.deep[1], palette.deep[2], camModeNum],
      primaryColor: [palette.primary[0], palette.primary[1], palette.primary[2], camReady ? 1 : 0],
      secondaryColor: [palette.secondary[0], palette.secondary[1], palette.secondary[2], audioLevel],
      accentColor: [palette.accent[0], palette.accent[1], palette.accent[2], camAspect],
      fieldDims: [FIELD_W, FIELD_H],
      stringCount: strings.length,
      palmGlow,
      hand0: [h0.palmX, h0.palmY, h0.palmOpen, h0.active ? 1 : 0],
      hand1: [h1.palmX, h1.palmY, h1.palmOpen, h1.active ? 1 : 0],
    });

    // 4. Pack Physical Luminous Strings
    const nStrings = Math.min(strings.length, MAX_STRINGS);
    this.currentStringCount = nStrings;
    for (let i = 0; i < nStrings; i++) {
      const s = strings[i];
      const o = i * 16;
      const flags =
        (s.tuning.isRoot ? 1 : 0) |
        (s.tuning.isFifth ? 2 : 0) |
        (s.tuning.isBass ? 4 : 0) |
        (i === hoveredString ? 8 : 0);
      this.stringF32[o + 0] = s.xNorm;
      this.stringF32[o + 1] = s.disp;
      this.stringF32[o + 2] = s.phase;
      this.stringF32[o + 3] = s.energy;
      this.stringF32[o + 4] = s.pluckY;
      this.stringF32[o + 5] = s.sincePluck;
      this.stringF32[o + 6] = s.bendX;
      this.stringF32[o + 7] = s.bendY;
      this.stringF32[o + 8] = s.tuning.color[0];
      this.stringF32[o + 9] = s.tuning.color[1];
      this.stringF32[o + 10] = s.tuning.color[2];
      this.stringF32[o + 11] = s.bendAmount;
      this.stringF32[o + 12] = s.flash;
      this.stringU32[o + 13] = flags;
      this.stringF32[o + 14] = 0;
      this.stringF32[o + 15] = 0;
    }
    this.stringBuf.write(this.stringF32.subarray(0, nStrings * 16));
    this.stringU.set({ audioLevel });

    // 5. Pack Celestial Chime Orbs, Shockwaves & Hand Constellations (pixel space)
    let fxN = 0;
    const pushFx = (
      kind: number, flags: number,
      ax: number, ay: number, bx: number, by: number,
      r: number, g: number, b: number, a: number,
      ex: number, ey: number, ez: number, ew: number,
    ) => {
      if (fxN >= MAX_FX_PRIMS) return;
      const o = fxN * 16;
      this.fxF32[o + 0] = ax; this.fxF32[o + 1] = ay;
      this.fxF32[o + 2] = bx; this.fxF32[o + 3] = by;
      this.fxF32[o + 4] = r;  this.fxF32[o + 5] = g; this.fxF32[o + 6] = b; this.fxF32[o + 7] = a;
      this.fxF32[o + 8] = ex; this.fxF32[o + 9] = ey; this.fxF32[o + 10] = ez; this.fxF32[o + 11] = ew;
      this.fxU32[o + 12] = kind;
      this.fxU32[o + 13] = flags;
      this.fxU32[o + 14] = 0;
      this.fxU32[o + 15] = 0;
      fxN++;
    };

    // Chime Orbs (upper harmonic arc)
    const orbRad = Math.max(22, Math.min(34, renderH * 0.033));
    for (const orb of orbs) {
      const ox = orb.xNorm * renderW;
      const oy = orb.yNorm * renderH;
      const breath = 1.0 + Math.sin(time * 2.1 + orb.index * 1.1) * 0.04 + orb.energy * 0.18;
      pushFx(
        2, 0,
        ox, oy,
        orbRad * breath, 0,
        orb.color[0] * (1.1 + orb.energy * 0.9),
        orb.color[1] * (1.1 + orb.energy * 0.9),
        orb.color[2] * (1.1 + orb.energy * 0.9),
        0.95,
        orb.energy, orb.index * 1.3, 24 * scaleH, 0,
      );
    }

    // Expanding Harmonic Shockwaves
    for (const sw of shockwaves) {
      const p = 1 - sw.life / Math.max(sw.maxLife, 1e-4);
      const alpha = Math.pow(1 - p, 1.6) * 0.95;
      pushFx(
        3, 0,
        sw.x * renderW, sw.y * renderH,
        sw.radius * renderH, (2.2 + (1 - p) * 2.4) * scaleH,
        sw.color[0] * 1.4, sw.color[1] * 1.4, sw.color[2] * 1.4, alpha,
        1 - p, 0, 12 * scaleH, 0,
      );
    }

    // Hand Constellations (bones + palm mandala + fingertip halos + pinch lightning!)
    for (const hand of hands) {
      if (!hand.active) continue;
      const lm = hand.landmarks;
      const baseCol = hand.id === 0 ? palette.primary : palette.secondary;
      const accent = palette.accent;

      // Palm Harmonic Mandala (brightens as palm opens to swell synth harmonics)
      if (hand.palmOpen > 0.25) {
        const px = hand.palmX * renderW;
        const py = hand.palmY * renderH;
        const mRad = (34 + hand.palmOpen * 38) * scaleH;
        pushFx(
          4, 0,
          px, py,
          mRad, 0,
          baseCol[0] * 1.1 + accent[0] * 0.4,
          baseCol[1] * 1.1 + accent[1] * 0.4,
          baseCol[2] * 1.1 + accent[2] * 0.4,
          (hand.palmOpen - 0.25) * 0.85,
          hand.palmOpen, time, 22 * scaleH, 0,
        );
      }

      // Constellation Bone Filaments
      for (const [iA, iB] of HAND_BONES) {
        const ax = lm[iA][0] * renderW;
        const ay = lm[iA][1] * renderH;
        const bx = lm[iB][0] * renderW;
        const by = lm[iB][1] * renderH;
        pushFx(
          0, 0,
          ax, ay, bx, by,
          baseCol[0] * 0.85 + 0.25,
          baseCol[1] * 0.85 + 0.25,
          baseCol[2] * 0.85 + 0.25,
          0.68,
          hand.palmOpen, 0, 9 * scaleH, 1.5 * scaleH,
        );
      }

      // 5 Fingertip Glowing Energy Halos
      for (const tip of hand.tips) {
        const tx = tip.x * renderW;
        const ty = tip.y * renderH;
        const spd = Math.min(1.5, Math.hypot(tip.vx, tip.vy));
        const isPrimary = tip.finger === 1 || tip.finger === 0;
        const rad = ((isPrimary ? 13 : 10) + spd * 7) * scaleH;
        const c = tip.pinching ? accent : baseCol;
        pushFx(
          1, 0,
          tx, ty,
          rad, (1.8 + spd * 0.8) * scaleH,
          c[0] * 1.45 + 0.2,
          c[1] * 1.45 + 0.2,
          c[2] * 1.45 + 0.2,
          0.95,
          0.4 + spd * 0.8 + (tip.pinching ? 0.7 : 0),
          0, 14 * scaleH, 1.0,
        );
      }

      // Electric Golden Pinch Arc between thumb tip (4) and index tip (8)
      if (hand.pinching) {
        const x4 = lm[4][0] * renderW;
        const y4 = lm[4][1] * renderH;
        const x8 = lm[8][0] * renderW;
        const y8 = lm[8][1] * renderH;
        pushFx(
          0, 1,
          x4, y4, x8, y8,
          accent[0] * 2.1 + 0.4,
          accent[1] * 2.1 + 0.4,
          accent[2] * 2.1 + 0.4,
          1.0,
          1.2, time, 18 * scaleH, 2.4 * scaleH,
        );
      }
    }

    this.currentFxCount = fxN;
    if (fxN > 0) this.fxBuf.write(this.fxF32.subarray(0, fxN * 16));

    // 6. Post & Pure-GPU Liquid Glass UI
    this.postU.set({ audioPulse: audioLevel });
    this.uiU.set({ cssSize: [cssW, cssH], dpr: this.kit.size.dpr, time });
    this.currentUiCount = uiCount;
    if (uiCount > 0) {
      this.uiBuf.ensure(uiData.byteLength);
      this.uiBuf.write(uiData);
    }

    // 7. Execute entire Weft WebGPU Frame!
    this.kit.run(this.runList);
  }
}
