// Pure-GPU Liquid Glass UI Layout, Hit-Testing (Mouse + Mid-Air Hand Pinch) & Primitive Builder
// ZERO HTML DOM elements — every glass panel, key wheel gem, slider, label & welcome screen is drawn via ui.wgsl!
import type {
  AppSettings,
  ChimeOrb,
  ChordGestureId,
  GestureChordDef,
  HandGestureId,
  KeyPalette,
  ScaleId,
  StringSimState,
  TrackedHand,
  VoiceId,
} from '../types';
import type { TrackerState } from '../hands/tracker';
import { getKeyPalette, NOTE_NAMES, SCALES, VOICES } from '../music';
import { GpuFontAtlas } from './fontAtlas';
import { STRING_BOTTOM_Y } from '../sim/strings';

// Matches struct UiPrim in src/shaders/ui.wgsl: 24 floats (96 bytes) per primitive
export const UI_PRIM_FLOATS = 24;
export const UI_PRIM_BYTES = UI_PRIM_FLOATS * 4;

interface HitRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'button' | 'slider';
  onClick?: () => void;
  onDrag?: (t: number) => void;
}

export interface UiActions {
  onStartWithCamera: () => void;
  onStartNoCamera: () => void;
  onToggleCamera: () => void;
  onSetRootKey: (key: number) => void;
  onStepRootKey: (delta: number) => void;
  onSetScale: (scale: ScaleId) => void;
  onSetVoice: (voice: VoiceId) => void;
  onSetOctave: (oct: number) => void;
  onSetStringCount: (count: number) => void;
  onCycleCamMode: () => void;
  onToggleDrone: () => void;
  onToggleMute: () => void;
  onToggleKeyDrawer: () => void;
  onToggleLegend: () => void;
  onTriggerGestureChord: (id: ChordGestureId) => void;
  onSetReverb: (v: number) => void;
  onSetShimmer: (v: number) => void;
}

export interface UiPointerState {
  cssX: number;
  cssY: number;
  down: boolean;
  justPressed: boolean;
  justReleased: boolean;
}

export interface UiBuildResult {
  primCount: number;
  overUi: boolean;
  /** Normalized Y (0..1) below which strings should ignore fingertip plucks */
  blockedBelowY: number;
  /** Active hand cursor over UI (in CSS px), if any */
  handCursor: { x: number; y: number; pinching: boolean; overControl: boolean } | null;
}

export class GpuUi {
  private floats = new Float32Array(2048 * UI_PRIM_FLOATS);
  private u32 = new Uint32Array(this.floats.buffer);
  private count = 0;
  private hits: HitRect[] = [];
  private hoverId = '';
  private hoverAnim = new Map<string, number>();
  private activeSliderId = '';
  private activeHandSlider = -1;
  private drawerAnim = 0;
  private legendAnim = 1;
  private welcomeAnim = 1;
  private gestureFlash = new Map<string, number>();

  flashGesture(id: string) {
    this.gestureFlash.set(id, 1.0);
  }

  constructor(private atlas: GpuFontAtlas) {}

  get bufferData(): Float32Array {
    return this.floats.subarray(0, this.count * UI_PRIM_FLOATS);
  }

  private ensureCapacity(extra: number) {
    if ((this.count + extra) * UI_PRIM_FLOATS <= this.floats.length) return;
    const next = new Float32Array(this.floats.length * 2);
    next.set(this.floats);
    this.floats = next;
    this.u32 = new Uint32Array(next.buffer);
  }

  private pushPrim(
    kind: number,
    cx: number,
    cy: number,
    hw: number,
    hh: number,
    color: [number, number, number, number],
    border: [number, number, number, number],
    uv: [number, number, number, number],
    extra: [number, number, number, number],
  ) {
    this.ensureCapacity(1);
    const o = this.count * UI_PRIM_FLOATS;
    const f = this.floats;
    f[o + 0] = cx; f[o + 1] = cy;
    f[o + 2] = hw; f[o + 3] = hh;
    f[o + 4] = color[0]; f[o + 5] = color[1]; f[o + 6] = color[2]; f[o + 7] = color[3];
    f[o + 8] = border[0]; f[o + 9] = border[1]; f[o + 10] = border[2]; f[o + 11] = border[3];
    f[o + 12] = uv[0]; f[o + 13] = uv[1]; f[o + 14] = uv[2]; f[o + 15] = uv[3];
    f[o + 16] = extra[0]; f[o + 17] = extra[1]; f[o + 18] = extra[2]; f[o + 19] = extra[3];
    this.u32[o + 20] = kind;
    this.u32[o + 21] = 0;
    this.u32[o + 22] = 0;
    this.u32[o + 23] = 0;
    this.count++;
  }

  private glassBox(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    color: [number, number, number, number],
    border: [number, number, number, number],
    borderWidth = 1.15,
    glass = 0.65,
    shadow = 14,
  ) {
    this.pushPrim(
      0,
      x + w * 0.5,
      y + h * 0.5,
      w * 0.5,
      h * 0.5,
      color,
      border,
      [0, 0, 0, 0],
      [radius, borderWidth, glass, shadow],
    );
  }

  private glassCircle(
    cx: number,
    cy: number,
    r: number,
    color: [number, number, number, number],
    border: [number, number, number, number],
    borderWidth = 1.25,
    glass = 0.6,
    shadow = 12,
  ) {
    this.pushPrim(
      1,
      cx,
      cy,
      r,
      r,
      color,
      border,
      [0, 0, 0, 0],
      [r, borderWidth, glass, shadow],
    );
  }

  private sliderBar(
    x: number,
    y: number,
    w: number,
    h: number,
    value: number,
    bg: [number, number, number, number],
    accent: [number, number, number, number],
  ) {
    this.pushPrim(
      2,
      x + w * 0.5,
      y + h * 0.5,
      w * 0.5,
      h * 0.5,
      bg,
      accent,
      [0, 0, 0, 0],
      [Math.max(0, Math.min(1, value)), 1.0, 0.5, 4],
    );
  }

  private ring(
    cx: number,
    cy: number,
    r: number,
    thickness: number,
    color: [number, number, number, number],
    glow = 0.6,
  ) {
    this.pushPrim(
      4,
      cx,
      cy,
      r,
      r,
      color,
      [color[0], color[1], color[2], glow],
      [0, 0, 0, 0],
      [0, thickness, 0, 8],
    );
  }

  private text(
    str: string,
    x: number,
    y: number,
    size: number,
    color: [number, number, number, number],
    opts: { align?: 'left' | 'center' | 'right'; bold?: boolean; tracking?: number } = {},
  ) {
    const bold = opts.bold ?? false;
    const tracking = opts.tracking ?? 0;
    const scale = size / this.atlas.basePx;
    const totalW = this.atlas.measureWidth(str, size, bold, tracking);
    let penX = opts.align === 'center' ? x - totalW * 0.5 : opts.align === 'right' ? x - totalW : x;
    const chars = [...str];
    const pad = 4 * scale;

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const g = this.atlas.glyph(ch, bold);
      if (ch !== ' ') {
        const gw = g.w * scale;
        const gh = g.h * scale;
        const cx = penX - pad + gw * 0.5;
        const cy = y + g.yOff * scale + gh * 0.5;
        this.pushPrim(
          3,
          cx,
          cy,
          gw * 0.5,
          gh * 0.5,
          color,
          [0, 0, 0, 0],
          [g.u0, g.v0, g.u1, g.v1],
          [0, 0, 0, 0],
        );
      }
      penX += g.advance * scale + tracking;
    }
  }

  /**
   * Draws a crisp minimalist GPU vector hand silhouette (palm + 5 individually articulated fingers)
   * using SDF pills — raised fingers glow brightly in the chord's jewel color, folded fingers stay tucked!
   */
  private drawHandIcon(
    cx: number,
    cy: number,
    fingers: [boolean, boolean, boolean, boolean, boolean],
    accent: [number, number, number],
    glow: number,
    alpha: number,
  ) {
    const upFill: [number, number, number, number] = [
      accent[0] * (0.65 + glow * 0.55) + 0.35,
      accent[1] * (0.65 + glow * 0.55) + 0.35,
      accent[2] * (0.65 + glow * 0.55) + 0.35,
      (0.92 + glow * 0.08) * alpha,
    ];
    const upBorder: [number, number, number, number] = [accent[0], accent[1], accent[2], (0.75 + glow * 0.5) * alpha];
    const downFill: [number, number, number, number] = [0.22, 0.25, 0.35, 0.52 * alpha];
    const downBorder: [number, number, number, number] = [0.4, 0.45, 0.58, 0.25 * alpha];

    // Palm base
    const palmW = 14;
    const palmH = 10;
    this.glassBox(
      cx - palmW * 0.5 + 1,
      cy + 1,
      palmW,
      palmH,
      4.5,
      [0.14 + accent[0] * (0.12 + glow * 0.22), 0.16 + accent[1] * (0.12 + glow * 0.22), 0.24 + accent[2] * (0.12 + glow * 0.22), 0.85 * alpha],
      [accent[0], accent[1], accent[2], (0.35 + glow * 0.55) * alpha],
      0.9,
      0.2,
      4,
    );

    // Thumb (on the left side of the palm, sticks outward horizontally/diagonally when extended)
    if (fingers[0]) {
      this.glassBox(cx - 12.5, cy + 2.5, 7.2, 3.2, 1.6, upFill, upBorder, 0.7, 0.1, 6);
    } else {
      this.glassBox(cx - 7.5, cy + 4.0, 4.2, 2.8, 1.4, downFill, downBorder, 0.5, 0.1, 0);
    }

    // Index, Middle, Ring, Pinky vertical finger capsules
    const xOffsets = [-4.2, -0.8, 2.6, 6.0];
    const upHeights = [10.5, 12.2, 11.0, 8.8];
    for (let i = 0; i < 4; i++) {
      const fx = cx + xOffsets[i];
      const isUp = fingers[i + 1];
      if (isUp) {
        const h = upHeights[i];
        this.glassBox(fx - 1.35, cy + 2.5 - h, 2.7, h, 1.35, upFill, upBorder, 0.7, 0.1, 6);
      } else {
        this.glassBox(fx - 1.3, cy - 1.2, 2.6, 3.6, 1.3, downFill, downBorder, 0.5, 0.1, 0);
      }
    }
  }

  private animHover(id: string, hovered: boolean, dt: number): number {
    const cur = this.hoverAnim.get(id) ?? 0;
    const target = hovered ? 1 : 0;
    const next = cur + (target - cur) * Math.min(1, dt * 15);
    this.hoverAnim.set(id, next);
    return next;
  }

  private hitTest(px: number, py: number): HitRect | null {
    // Top-most registered hit wins (reverse order)
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h) {
        return h;
      }
    }
    return null;
  }

  build(
    cssW: number,
    cssH: number,
    dt: number,
    settings: AppSettings,
    palette: KeyPalette,
    strings: readonly StringSimState[],
    orbs: readonly ChimeOrb[],
    gestureChords: readonly GestureChordDef[],
    hands: readonly TrackedHand[],
    chordLabel: string,
    audioLevel: number,
    trackerState: TrackerState,
    trackerMsg: string,
    trackingFps: number,
    renderFps: number,
    pointer: UiPointerState,
    actions: UiActions,
  ): UiBuildResult {
    this.count = 0;
    const prevHits = this.hits;

    // 1. Resolve pointer & mid-air hand-pinch interactions against PREVIOUS frame's hit rects
    let handCursor: UiBuildResult['handCursor'] = null;
    let activeHoverHit: HitRect | null = null;

    // Check active hands for UI hover/pinch (index fingertip = tips[1])
    for (const hand of hands) {
      if (!hand.active) continue;
      const hx = hand.tips[1].x * cssW;
      const hy = hand.tips[1].y * cssH;
      const hHit = this.hitTestFrom(prevHits, hx, hy);
      if (hHit || this.activeHandSlider === hand.id) {
        handCursor = { x: hx, y: hy, pinching: hand.pinching, overControl: !!hHit };
        if (hHit) activeHoverHit = hHit;

        if (hand.pinchJustStarted && hHit) {
          if (hHit.kind === 'button') hHit.onClick?.();
          else if (hHit.kind === 'slider') {
            this.activeHandSlider = hand.id;
            this.activeSliderId = hHit.id;
            hHit.onDrag?.(Math.max(0, Math.min(1, (hx - hHit.x) / Math.max(hHit.w, 1))));
          }
        } else if (hand.pinching && this.activeHandSlider === hand.id) {
          const sl = prevHits.find((r) => r.id === this.activeSliderId);
          if (sl) sl.onDrag?.(Math.max(0, Math.min(1, (hx - sl.x) / Math.max(sl.w, 1))));
        } else if (!hand.pinching && this.activeHandSlider === hand.id) {
          this.activeHandSlider = -1;
          this.activeSliderId = '';
        }
      }
    }

    // Mouse / Touch interaction
    const mouseHit = this.hitTestFrom(prevHits, pointer.cssX, pointer.cssY);
    if (mouseHit) activeHoverHit = mouseHit;

    if (pointer.justPressed && mouseHit) {
      if (mouseHit.kind === 'button') {
        mouseHit.onClick?.();
      } else if (mouseHit.kind === 'slider') {
        this.activeSliderId = mouseHit.id;
        mouseHit.onDrag?.(Math.max(0, Math.min(1, (pointer.cssX - mouseHit.x) / Math.max(mouseHit.w, 1))));
      }
    } else if (pointer.down && this.activeSliderId && this.activeHandSlider < 0) {
      const sl = prevHits.find((r) => r.id === this.activeSliderId);
      if (sl) {
        sl.onDrag?.(Math.max(0, Math.min(1, (pointer.cssX - sl.x) / Math.max(sl.w, 1))));
      }
    } else if (pointer.justReleased && this.activeHandSlider < 0) {
      this.activeSliderId = '';
    }

    this.hoverId = activeHoverHit?.id ?? '';

    // Reset hit rects for current frame layout
    this.hits = [];

    // Smoothly animate drawer, legend & welcome transitions
    const drawerTarget = settings.keyDrawerOpen && settings.started ? 1 : 0;
    this.drawerAnim += (drawerTarget - this.drawerAnim) * Math.min(1, dt * 14);
    const legendTarget = settings.legendOpen && settings.started ? 1 : 0;
    this.legendAnim += (legendTarget - this.legendAnim) * Math.min(1, dt * 14);
    const welcomeTarget = settings.started ? 0 : 1;
    this.welcomeAnim += (welcomeTarget - this.welcomeAnim) * Math.min(1, dt * 10);

    // Decay gesture trigger flashes
    for (const [gid, val] of this.gestureFlash) {
      const next = val * Math.exp(-dt * 2.8);
      if (next < 0.01) this.gestureFlash.delete(gid);
      else this.gestureFlash.set(gid, next);
    }

    // Collect currently held hand gestures across both hands
    const heldGestures = new Set<HandGestureId>();
    for (const h of hands) {
      if (h.active && h.stableGesture !== 'none') heldGestures.add(h.stableGesture);
    }

    const pCol = palette.primary;
    const sCol = palette.secondary;
    const aCol = palette.accent;
    const glassBase: [number, number, number, number] = [0.028, 0.032, 0.055, 0.72];
    const glassBright: [number, number, number, number] = [0.055, 0.065, 0.11, 0.80];
    const textBright: [number, number, number, number] = [0.95, 0.97, 1.0, 0.96];
    const textMuted: [number, number, number, number] = [0.62, 0.68, 0.80, 0.86];

    const scaleDef = SCALES.find((s) => s.id === settings.scale) ?? SCALES[0];
    const keyName = NOTE_NAMES[settings.rootKey];

    // -------------------------------------------------------------------------
    // A. Subtle In-World String Note Labels & Chime Orb Chord Labels
    // -------------------------------------------------------------------------
    if (settings.started) {
      const labelY = STRING_BOTTOM_Y * cssH + 10;
      const fontSize = cssW < 700 ? 10 : 11.5;
      for (const s of strings) {
        const sx = s.xNorm * cssW;
        const glow = Math.min(1, s.energy * 0.9 + s.flash * 0.8);
        const col: [number, number, number, number] = [
          s.tuning.color[0] * (0.55 + glow * 0.55) + 0.32 * (0.4 + glow * 0.6),
          s.tuning.color[1] * (0.55 + glow * 0.55) + 0.32 * (0.4 + glow * 0.6),
          s.tuning.color[2] * (0.55 + glow * 0.55) + 0.32 * (0.4 + glow * 0.6),
          (s.tuning.isRoot ? 0.82 : 0.48) + glow * 0.45,
        ];
        this.text(s.tuning.noteName, sx, labelY, s.tuning.isRoot ? fontSize + 1 : fontSize, col, {
          align: 'center',
          bold: s.tuning.isRoot || glow > 0.35,
        });
      }

      // Chime Orb chord labels (Roman numeral crisp inside crystal, chord name neatly below!)
      const orbCssRad = Math.max(15, Math.min(22, cssH * 0.024));
      for (const orb of orbs) {
        const ox = orb.xNorm * cssW;
        const oy = orb.yNorm * cssH;
        const g = Math.min(1, orb.energy);
        this.text(orb.label, ox, oy - 6.5, 12.5, [1, 1, 1, 0.84 + g * 0.16], {
          align: 'center',
          bold: true,
        });
        this.text(orb.chordName, ox, oy + orbCssRad + 4, 10, [0.85, 0.90, 1.0, 0.62 + g * 0.35], {
          align: 'center',
          bold: g > 0.3,
        });
      }
    }

    // -------------------------------------------------------------------------
    // B. Top Minimal Floating HUD (Wordmark + Live Chord Crystal + Camera Status)
    // -------------------------------------------------------------------------
    const padX = Math.max(16, Math.min(28, cssW * 0.022));
    const topY = 16;

    // Top-left wordmark + active key badge
    const brandPillW = 196;
    const brandPillH = 38;
    const brandHov = this.animHover('brand_key', this.hoverId === 'brand_key', dt);
    this.glassBox(
      padX,
      topY,
      brandPillW,
      brandPillH,
      19,
      glassBase,
      [pCol[0], pCol[1], pCol[2], 0.22 + brandHov * 0.45],
      1.1,
      0.68,
      14,
    );
    this.glassCircle(padX + 18, topY + brandPillH * 0.5, 4.5, [pCol[0] * 1.4, pCol[1] * 1.4, pCol[2] * 1.4, 0.95], [aCol[0], aCol[1], aCol[2], 0.8], 0.8, 0.2, 6);
    this.text('MAGICSYNTH', padX + 30, topY + 6, 11.5, textBright, { bold: true, tracking: 1.6 });
    this.text(`${keyName} ${scaleDef.label.toUpperCase()}`, padX + 30, topY + 20, 9.5, [pCol[0] * 0.6 + 0.45, pCol[1] * 0.6 + 0.45, pCol[2] * 0.6 + 0.45, 0.92], { tracking: 0.7 });
    if (settings.started) {
      this.hits.push({
        id: 'brand_key',
        x: padX,
        y: topY,
        w: brandPillW,
        h: brandPillH,
        kind: 'button',
        onClick: actions.onToggleKeyDrawer,
      });
    }

    // Top-center Live Chord / Note Crystal Readout
    if (settings.started && chordLabel) {
      const cw = Math.max(94, this.atlas.measureWidth(chordLabel, 17, true, 0.8) + 34);
      const ch = 36;
      const cx = (cssW - cw) * 0.5;
      this.glassBox(
        cx,
        topY,
        cw,
        ch,
        18,
        glassBright,
        [aCol[0], aCol[1], aCol[2], 0.28 + audioLevel * 0.65],
        1.2,
        0.72,
        16,
      );
      this.text(chordLabel, cssW * 0.5, topY + 7.5, 16.5, textBright, { align: 'center', bold: true, tracking: 0.6 });
    }

    // Top-right Camera / Hand Tracking Pill + Mute Pill
    const activeHands = (hands[0].active ? 1 : 0) + (hands[1].active ? 1 : 0);
    const camText =
      trackerState === 'ready'
        ? activeHands > 0
          ? `${activeHands} HAND${activeHands > 1 ? 'S' : ''}  •  ${trackingFps || 60} FPS`
          : `SHOW HANDS  •  ${renderFps} FPS`
        : trackerState === 'loading'
        ? 'LOADING MEDIAPIPE...'
        : 'ENABLE WEBCAM';
    const camPillW = Math.max(134, this.atlas.measureWidth(camText, 11, true, 0.5) + 34);
    const mutePillW = 68;
    const rightX = cssW - padX - mutePillW;
    const camX = rightX - camPillW - 8;

    const camHov = this.animHover('top_cam', this.hoverId === 'top_cam', dt);
    const dotColor: [number, number, number, number] =
      trackerState === 'ready'
        ? activeHands > 0
          ? [0.22, 0.96, 0.68, 1]
          : [0.32, 0.78, 1.0, 0.95]
        : trackerState === 'loading'
        ? [1.0, 0.78, 0.25, 1]
        : [0.95, 0.42, 0.55, 0.95];

    this.glassBox(
      camX,
      topY,
      camPillW,
      36,
      18,
      glassBase,
      [dotColor[0], dotColor[1], dotColor[2], (activeHands > 0 ? 0.45 : 0.2) + camHov * 0.45],
      1.1,
      0.66,
      12,
    );
    this.glassCircle(camX + 15, topY + 18, 3.8, dotColor, dotColor, 0.6, 0.1, 6);
    this.text(camText, camX + 26, topY + 11, 10.8, textBright, { bold: true, tracking: 0.45 });
    if (settings.started) {
      this.hits.push({
        id: 'top_cam',
        x: camX,
        y: topY,
        w: camPillW,
        h: 36,
        kind: 'button',
        onClick: actions.onToggleCamera,
      });
    }

    const muteHov = this.animHover('top_mute', this.hoverId === 'top_mute', dt);
    this.glassBox(
      rightX,
      topY,
      mutePillW,
      36,
      18,
      settings.muted ? [0.16, 0.04, 0.06, 0.78] : glassBase,
      settings.muted ? [0.95, 0.32, 0.42, 0.6 + muteHov * 0.35] : [pCol[0], pCol[1], pCol[2], 0.2 + muteHov * 0.45],
      1.1,
      0.66,
      12,
    );
    this.text(settings.muted ? 'MUTED' : 'SOUND', rightX + mutePillW * 0.5, topY + 11, 10.8, settings.muted ? [1, 0.6, 0.65, 1] : textBright, {
      align: 'center',
      bold: true,
      tracking: 0.5,
    });
    if (settings.started) {
      this.hits.push({
        id: 'top_mute',
        x: rightX,
        y: topY,
        w: mutePillW,
        h: 36,
        kind: 'button',
        onClick: actions.onToggleMute,
      });
    }

    // -------------------------------------------------------------------------
    // B2. Pure-GPU Liquid Glass Hand Gesture Chord Legend (top-left below badge)
    // -------------------------------------------------------------------------
    if (settings.started && cssW >= 540) {
      const legX = padX;
      const legY = topY + brandPillH + 10;
      const legW = 196;
      const headerH = 30;
      const rowH = 36;
      const rowGap = 5;
      const footerH = 22;
      const expandedH = headerH + gestureChords.length * (rowH + rowGap) + footerH + 8;
      const curH = headerH + (expandedH - headerH) * this.legendAnim;

      const fistHeld = heldGestures.has('fist');
      const anyChordHeld = gestureChords.some((g) => heldGestures.has(g.id));

      this.glassBox(
        legX,
        legY,
        legW,
        curH,
        16,
        [0.024, 0.028, 0.052, 0.72 + this.legendAnim * 0.08],
        [pCol[0], pCol[1], pCol[2], (anyChordHeld ? 0.55 : 0.22) + audioLevel * 0.14],
        1.1,
        0.72,
        16,
      );
      // Shield clicks inside the legend card from plucking strings behind it
      this.hits.push({
        id: 'legend_bg',
        x: legX,
        y: legY,
        w: legW,
        h: curH,
        kind: 'button',
      });

      // Collapsible Header Row
      const legHdrHov = this.animHover('legend_toggle', this.hoverId === 'legend_toggle', dt);
      this.text('HAND CHORDS', legX + 13, legY + 9, 9.6, [0.78 + legHdrHov * 0.2, 0.84 + legHdrHov * 0.15, 0.96, 0.92], {
        bold: true,
        tracking: 1.35,
      });
      this.text(settings.legendOpen ? '\u25BC' : '\u25B6', legX + legW - 14, legY + 9, 8.5, textMuted, {
        align: 'right',
      });
      this.hits.push({
        id: 'legend_toggle',
        x: legX,
        y: legY,
        w: legW,
        h: headerH,
        kind: 'button',
        onClick: actions.onToggleLegend,
      });

      if (this.legendAnim > 0.15) {
        const a = Math.min(1, (this.legendAnim - 0.15) / 0.85);
        for (let i = 0; i < gestureChords.length; i++) {
          const gc = gestureChords[i];
          const ry = legY + headerH + 2 + i * (rowH + rowGap);
          const rid = `gesture_row_${gc.id}`;
          const hov = this.animHover(rid, this.hoverId === rid, dt);
          const held = heldGestures.has(gc.id);
          const flash = this.gestureFlash.get(gc.id) ?? 0;
          const act = Math.max(held ? 1 : 0, flash);
          const col = gc.color;

          this.glassBox(
            legX + 7,
            ry,
            legW - 14,
            rowH,
            11,
            act > 0.05
              ? [col[0] * (0.28 * act) + 0.05, col[1] * (0.28 * act) + 0.05, col[2] * (0.28 * act) + 0.09, (0.82 + 0.12 * act) * a]
              : [0.042, 0.048, 0.082, (0.52 + hov * 0.25) * a],
            [col[0], col[1], col[2], ((act > 0.05 ? 0.92 * act : 0.14) + hov * 0.45) * a],
            act > 0.2 ? 1.45 : 0.95,
            0.42,
            act > 0.2 ? 12 : 4,
          );

          // Articulated GPU Hand Silhouette Icon
          this.drawHandIcon(legX + 27, ry + rowH * 0.5 + 1, gc.fingers, col, Math.max(act, hov * 0.5), a);

          // Gesture Name + Roman degree
          this.text(gc.name, legX + 49, ry + 6.5, 11, [0.92 + act * 0.08, 0.95 + act * 0.05, 1, (0.88 + act * 0.12) * a], {
            bold: act > 0.2 || hov > 0.4,
          });
          this.text(`${gc.roman} chord`, legX + 49, ry + 20, 8.8, [textMuted[0], textMuted[1], textMuted[2], 0.78 * a]);

          // Dynamic Live Chord Symbol Pill on the right
          const pillW = Math.max(46, this.atlas.measureWidth(gc.chordName, 10, true) + 12);
          const pillX = legX + legW - 13 - pillW;
          this.glassBox(
            pillX,
            ry + 8,
            pillW,
            20,
            10,
            [col[0] * (0.2 + act * 0.3) + 0.04, col[1] * (0.2 + act * 0.3) + 0.04, col[2] * (0.2 + act * 0.3) + 0.07, 0.85 * a],
            [col[0], col[1], col[2], (0.35 + act * 0.65) * a],
            0.9,
            0.25,
            act > 0.2 ? 8 : 2,
          );
          this.text(gc.chordName, pillX + pillW * 0.5, ry + 11.5, 9.8, [1, 1, 1, (0.88 + act * 0.12) * a], {
            align: 'center',
            bold: true,
          });

          if (settings.legendOpen) {
            this.hits.push({
              id: rid,
              x: legX + 7,
              y: ry,
              w: legW - 14,
              h: rowH,
              kind: 'button',
              onClick: () => actions.onTriggerGestureChord(gc.id),
            });
          }
        }

        // Micro footer hint: Fist resets so you can pulse the same chord rhythmically!
        const footY = legY + expandedH - footerH + 1;
        this.text(
          fistHeld ? 'FIST  •  READY FOR NEXT CHORD' : 'Fist to re-trigger  •  Click to test',
          legX + legW * 0.5,
          footY,
          8.8,
          fistHeld
            ? [aCol[0] * 0.5 + 0.5, aCol[1] * 0.5 + 0.5, aCol[2] * 0.5 + 0.5, 0.95 * a]
            : [textMuted[0], textMuted[1], textMuted[2], 0.72 * a],
          { align: 'center', bold: fistHeld },
        );
      }
    }

    // -------------------------------------------------------------------------
    // C. Bottom Floating Liquid Glass Instrument Dock (slim & tactile!)
    // -------------------------------------------------------------------------
    let blockedBelowY = 0.90;

    if (settings.started) {
      const compact = cssW < 980;
      const dockH = compact ? 50 : 54;
      const dockY = cssH - dockH - 14;
      blockedBelowY = (dockY - 12) / Math.max(cssH, 1);

      // Compute dock content width responsively
      const voiceBtnW = compact ? 58 : 70;
      const keySectionW = 152;
      const voiceSectionW = VOICES.length * (voiceBtnW + 4) - 4;
      const modeSectionW = compact ? 132 : 146;
      const sliderSectionW = compact ? 0 : 184;
      const gap = compact ? 10 : 14;
      const totalInnerW =
        keySectionW + gap + voiceSectionW + gap + modeSectionW + (sliderSectionW > 0 ? gap + sliderSectionW : 0);
      const dockW = Math.min(cssW - 24, totalInnerW + 24);
      const dockX = (cssW - dockW) * 0.5;

      // Main frosted glass dock shell
      this.glassBox(
        dockX,
        dockY,
        dockW,
        dockH,
        dockH * 0.5,
        glassBase,
        [pCol[0], pCol[1], pCol[2], 0.26 + audioLevel * 0.25],
        1.2,
        0.78,
        22,
      );

      let cx = dockX + 12;
      const btnH = dockH - 16;
      const btnY = dockY + 8;

      // 1. Key Stepper + Expandable Key Studio Button: [ ◀ ] [ KEY: D ▾ ] [ ▶ ]
      const arrowW = 28;
      const prevHov = this.animHover('key_prev', this.hoverId === 'key_prev', dt);
      this.glassBox(cx, btnY, arrowW, btnH, btnH * 0.5, glassBright, [pCol[0], pCol[1], pCol[2], 0.16 + prevHov * 0.55], 1.0, 0.5, 8);
      this.text('\u25C0', cx + arrowW * 0.5, btnY + (btnH - 14) * 0.5, 11, textBright, { align: 'center' });
      this.hits.push({ id: 'key_prev', x: cx, y: btnY, w: arrowW, h: btnH, kind: 'button', onClick: () => actions.onStepRootKey(-1) });
      cx += arrowW + 4;

      const keyBtnW = 88;
      const keyHov = this.animHover('key_open', this.hoverId === 'key_open', dt);
      const keyAct = settings.keyDrawerOpen ? 1 : 0;
      this.glassBox(
        cx,
        btnY,
        keyBtnW,
        btnH,
        btnH * 0.5,
        keyAct ? [pCol[0] * 0.35 + 0.05, pCol[1] * 0.35 + 0.05, pCol[2] * 0.35 + 0.08, 0.88] : glassBright,
        [pCol[0], pCol[1], pCol[2], 0.32 + Math.max(keyHov, keyAct) * 0.62],
        1.25,
        0.55,
        12,
      );
      this.text('KEY', cx + keyBtnW * 0.5, btnY + 3, 8.5, textMuted, { align: 'center', tracking: 1.1 });
      this.text(`${keyName} ${scaleDef.shortLabel}`, cx + keyBtnW * 0.5, btnY + 15.5, 11.5, textBright, { align: 'center', bold: true });
      this.hits.push({ id: 'key_open', x: cx, y: btnY, w: keyBtnW, h: btnH, kind: 'button', onClick: actions.onToggleKeyDrawer });
      cx += keyBtnW + 4;

      const nextHov = this.animHover('key_next', this.hoverId === 'key_next', dt);
      this.glassBox(cx, btnY, arrowW, btnH, btnH * 0.5, glassBright, [pCol[0], pCol[1], pCol[2], 0.16 + nextHov * 0.55], 1.0, 0.5, 8);
      this.text('\u25B6', cx + arrowW * 0.5, btnY + (btnH - 14) * 0.5, 11, textBright, { align: 'center' });
      this.hits.push({ id: 'key_next', x: cx, y: btnY, w: arrowW, h: btnH, kind: 'button', onClick: () => actions.onStepRootKey(1) });
      cx += arrowW + gap;

      // 2. Instrument Voice Pills
      for (const v of VOICES) {
        const id = `voice_${v.id}`;
        const active = settings.voice === v.id;
        const hov = this.animHover(id, this.hoverId === id, dt);
        const col = v.accent;
        this.glassBox(
          cx,
          btnY,
          voiceBtnW,
          btnH,
          btnH * 0.5,
          active ? [col[0] * 0.32 + 0.05, col[1] * 0.32 + 0.05, col[2] * 0.32 + 0.08, 0.88] : [0.04, 0.045, 0.075, 0.55],
          [col[0], col[1], col[2], (active ? 0.85 : 0.14) + hov * 0.4],
          active ? 1.3 : 1.0,
          0.52,
          active ? 12 : 6,
        );
        this.text(v.shortLabel, cx + voiceBtnW * 0.5, btnY + (btnH - 14) * 0.5, 11.2, active ? textBright : textMuted, {
          align: 'center',
          bold: active,
        });
        this.hits.push({ id, x: cx, y: btnY, w: voiceBtnW, h: btnH, kind: 'button', onClick: () => actions.onSetVoice(v.id) });
        cx += voiceBtnW + 4;
      }
      cx += gap - 4;

      // 3. Camera Aura Mode + Ambient Drone Toggles
      const camBtnW = compact ? 64 : 72;
      const camModeLabel = settings.camMode === 'aura' ? 'AURA' : settings.camMode === 'mirror' ? 'MIRROR' : 'COSMOS';
      const camBtnHov = this.animHover('dock_cam', this.hoverId === 'dock_cam', dt);
      this.glassBox(
        cx,
        btnY,
        camBtnW,
        btnH,
        btnH * 0.5,
        settings.camMode !== 'off' ? [sCol[0] * 0.25 + 0.05, sCol[1] * 0.25 + 0.05, sCol[2] * 0.25 + 0.08, 0.82] : glassBright,
        [sCol[0], sCol[1], sCol[2], (settings.camMode !== 'off' ? 0.55 : 0.18) + camBtnHov * 0.45],
        1.1,
        0.52,
        10,
      );
      this.text(camModeLabel, cx + camBtnW * 0.5, btnY + (btnH - 14) * 0.5, 10.5, textBright, { align: 'center', bold: true, tracking: 0.4 });
      this.hits.push({ id: 'dock_cam', x: cx, y: btnY, w: camBtnW, h: btnH, kind: 'button', onClick: actions.onCycleCamMode });
      cx += camBtnW + 4;

      const droneBtnW = compact ? 62 : 68;
      const droneHov = this.animHover('dock_drone', this.hoverId === 'dock_drone', dt);
      this.glassBox(
        cx,
        btnY,
        droneBtnW,
        btnH,
        btnH * 0.5,
        settings.droneEnabled ? [aCol[0] * 0.3 + 0.06, aCol[1] * 0.3 + 0.06, aCol[2] * 0.3 + 0.08, 0.86] : [0.04, 0.045, 0.075, 0.55],
        [aCol[0], aCol[1], aCol[2], (settings.droneEnabled ? 0.85 : 0.16) + droneHov * 0.45],
        1.15,
        0.52,
        settings.droneEnabled ? 12 : 6,
      );
      this.text('DRONE', cx + droneBtnW * 0.5, btnY + (btnH - 14) * 0.5, 10.5, settings.droneEnabled ? textBright : textMuted, {
        align: 'center',
        bold: settings.droneEnabled,
        tracking: 0.4,
      });
      this.hits.push({ id: 'dock_drone', x: cx, y: btnY, w: droneBtnW, h: btnH, kind: 'button', onClick: actions.onToggleDrone });
      cx += droneBtnW + gap;

      // 4. Reverb & Shimmer Glass Sliders (on desktop / wide displays)
      if (sliderSectionW > 0) {
        const slW = 84;
        const slH = 12;
        const slY = btnY + 18;
        this.text('SPACE', cx, btnY + 2, 8.5, textMuted, { tracking: 0.9 });
        this.sliderBar(cx, slY, slW, slH, settings.reverbMix, [0.1, 0.12, 0.2, 0.85], [pCol[0], pCol[1], pCol[2], 0.95]);
        this.hits.push({ id: 'sl_reverb', x: cx - 4, y: btnY, w: slW + 8, h: btnH, kind: 'slider', onDrag: actions.onSetReverb });
        cx += slW + 14;

        this.text('SHIMMER', cx, btnY + 2, 8.5, textMuted, { tracking: 0.9 });
        this.sliderBar(cx, slY, slW, slH, settings.shimmer, [0.1, 0.12, 0.2, 0.85], [aCol[0], aCol[1], aCol[2], 0.95]);
        this.hits.push({ id: 'sl_shimmer', x: cx - 4, y: btnY, w: slW + 8, h: btnH, kind: 'slider', onDrag: actions.onSetShimmer });
      }

      // -----------------------------------------------------------------------
      // D. Expandable Key & Scale Studio Popover (Liquid Glass Card above dock)
      // -----------------------------------------------------------------------
      if (this.drawerAnim > 0.02) {
        const a = this.drawerAnim;
        const panelW = Math.min(cssW - 32, 610);
        const panelH = 224;
        const panelX = (cssW - panelW) * 0.5;
        const panelY = dockY - panelH - 12 + (1 - a) * 18;

        if (settings.keyDrawerOpen) {
          blockedBelowY = Math.min(blockedBelowY, (panelY - 12) / Math.max(cssH, 1));
        }

        this.glassBox(
          panelX,
          panelY,
          panelW,
          panelH,
          24,
          [0.024, 0.028, 0.052, 0.84 * a],
          [pCol[0], pCol[1], pCol[2], (0.38 + audioLevel * 0.22) * a],
          1.35,
          0.85,
          28,
        );

        // Header row
        this.text('HARMONIC KEY & SCALE', panelX + 20, panelY + 14, 11, [textMuted[0], textMuted[1], textMuted[2], 0.9 * a], {
          bold: true,
          tracking: 1.5,
        });
        this.text(`${keyName} ${scaleDef.label}  —  ${scaleDef.mood}`, panelX + panelW - 20, panelY + 14, 11, [aCol[0] * 0.5 + 0.5, aCol[1] * 0.5 + 0.5, aCol[2] * 0.5 + 0.5, 0.92 * a], {
          align: 'right',
        });

        // 12 Chromatic Key Gems in one gleaming harmonic strip (using curated circle-of-fifths jewel palette!)
        const keyGap = 6;
        const keyCellW = (panelW - 40 - keyGap * 11) / 12;
        const keyCellH = 42;
        const keyRowY = panelY + 38;

        for (let k = 0; k < 12; k++) {
          const kx = panelX + 20 + k * (keyCellW + keyGap);
          const selected = settings.rootKey === k;
          const kid = `key_pick_${k}`;
          const hov = this.animHover(kid, this.hoverId === kid, dt);
          const isAccidental = NOTE_NAMES[k].length > 1;
          const kCol = getKeyPalette(k, settings.scale).primary;

          this.glassBox(
            kx,
            keyRowY,
            keyCellW,
            keyCellH,
            12,
            selected
              ? [kCol[0] * 0.42 + 0.08, kCol[1] * 0.42 + 0.08, kCol[2] * 0.42 + 0.1, 0.92 * a]
              : isAccidental
              ? [0.025, 0.03, 0.055, 0.75 * a]
              : [0.055, 0.062, 0.105, 0.72 * a],
            [kCol[0], kCol[1], kCol[2], ((selected ? 0.95 : 0.2) + hov * 0.55) * a],
            selected ? 1.6 : 1.0,
            0.55,
            selected ? 14 : 6,
          );
          this.text(
            NOTE_NAMES[k],
            kx + keyCellW * 0.5,
            keyRowY + 13,
            selected ? 13.5 : 12,
            selected ? [1, 1, 1, a] : [0.82, 0.87, 0.95, (isAccidental ? 0.72 : 0.9) * a],
            { align: 'center', bold: selected || !isAccidental },
          );
          if (settings.keyDrawerOpen) {
            this.hits.push({
              id: kid,
              x: kx,
              y: keyRowY,
              w: keyCellW,
              h: keyCellH,
              kind: 'button',
              onClick: () => actions.onSetRootKey(k),
            });
          }
        }

        // 7 Scale Pills
        this.text('SCALE / MODE', panelX + 20, panelY + 92, 9.5, [textMuted[0], textMuted[1], textMuted[2], 0.8 * a], {
          bold: true,
          tracking: 1.2,
        });
        const scaleGap = 6;
        const scaleW = (panelW - 40 - scaleGap * (SCALES.length - 1)) / SCALES.length;
        const scaleH = 34;
        const scaleY = panelY + 110;
        for (let si = 0; si < SCALES.length; si++) {
          const sc = SCALES[si];
          const sx = panelX + 20 + si * (scaleW + scaleGap);
          const selected = settings.scale === sc.id;
          const sid = `scale_${sc.id}`;
          const hov = this.animHover(sid, this.hoverId === sid, dt);
          this.glassBox(
            sx,
            scaleY,
            scaleW,
            scaleH,
            17,
            selected ? [pCol[0] * 0.34 + 0.06, pCol[1] * 0.34 + 0.06, pCol[2] * 0.34 + 0.09, 0.9 * a] : [0.045, 0.052, 0.088, 0.65 * a],
            [pCol[0], pCol[1], pCol[2], ((selected ? 0.9 : 0.16) + hov * 0.5) * a],
            selected ? 1.4 : 1.0,
            0.52,
            selected ? 12 : 5,
          );
          this.text(sc.shortLabel, sx + scaleW * 0.5, scaleY + 10, 11.2, selected ? [1, 1, 1, a] : [0.78, 0.83, 0.92, 0.85 * a], {
            align: 'center',
            bold: selected,
          });
          if (settings.keyDrawerOpen) {
            this.hits.push({
              id: sid,
              x: sx,
              y: scaleY,
              w: scaleW,
              h: scaleH,
              kind: 'button',
              onClick: () => actions.onSetScale(sc.id),
            });
          }
        }

        // Bottom row inside drawer: Octave (-1, 0, +1) + String Count (8, 12, 16) + Quick hint
        const row3Y = panelY + 162;
        this.text('OCTAVE', panelX + 20, row3Y + 10, 9.5, [textMuted[0], textMuted[1], textMuted[2], 0.82 * a], { bold: true, tracking: 1.1 });
        let ox = panelX + 82;
        for (const oct of [-1, 0, 1]) {
          const oid = `oct_${oct}`;
          const sel = settings.octaveShift === oct;
          const hov = this.animHover(oid, this.hoverId === oid, dt);
          const ow = 42;
          this.glassBox(
            ox,
            row3Y,
            ow,
            34,
            17,
            sel ? [sCol[0] * 0.34 + 0.06, sCol[1] * 0.34 + 0.06, sCol[2] * 0.34 + 0.09, 0.9 * a] : [0.045, 0.052, 0.088, 0.65 * a],
            [sCol[0], sCol[1], sCol[2], ((sel ? 0.88 : 0.16) + hov * 0.5) * a],
            1.2,
            0.5,
            8,
          );
          const lbl = oct > 0 ? '+1' : String(oct);
          this.text(lbl, ox + ow * 0.5, row3Y + 9.5, 11.5, sel ? [1, 1, 1, a] : [0.78, 0.84, 0.92, 0.85 * a], { align: 'center', bold: sel });
          if (settings.keyDrawerOpen) {
            this.hits.push({ id: oid, x: ox, y: row3Y, w: ow, h: 34, kind: 'button', onClick: () => actions.onSetOctave(oct) });
          }
          ox += ow + 6;
        }

        this.text('STRINGS', panelX + 244, row3Y + 10, 9.5, [textMuted[0], textMuted[1], textMuted[2], 0.82 * a], { bold: true, tracking: 1.1 });
        let scx = panelX + 312;
        for (const cnt of [8, 12, 16]) {
          const cid = `scnt_${cnt}`;
          const sel = settings.stringCount === cnt;
          const hov = this.animHover(cid, this.hoverId === cid, dt);
          const cw = 44;
          this.glassBox(
            scx,
            row3Y,
            cw,
            34,
            17,
            sel ? [aCol[0] * 0.32 + 0.06, aCol[1] * 0.32 + 0.06, aCol[2] * 0.32 + 0.09, 0.9 * a] : [0.045, 0.052, 0.088, 0.65 * a],
            [aCol[0], aCol[1], aCol[2], ((sel ? 0.88 : 0.16) + hov * 0.5) * a],
            1.2,
            0.5,
            8,
          );
          this.text(String(cnt), scx + cw * 0.5, row3Y + 9.5, 11.5, sel ? [1, 1, 1, a] : [0.78, 0.84, 0.92, 0.85 * a], { align: 'center', bold: sel });
          if (settings.keyDrawerOpen) {
            this.hits.push({ id: cid, x: scx, y: row3Y, w: cw, h: 34, kind: 'button', onClick: () => actions.onSetStringCount(cnt) });
          }
          scx += cw + 6;
        }

        // Done / close pill
        const closeW = 74;
        const closeX = panelX + panelW - 20 - closeW;
        const closeHov = this.animHover('drawer_close', this.hoverId === 'drawer_close', dt);
        this.glassBox(closeX, row3Y, closeW, 34, 17, glassBright, [pCol[0], pCol[1], pCol[2], (0.28 + closeHov * 0.55) * a], 1.1, 0.5, 8);
        this.text('DONE', closeX + closeW * 0.5, row3Y + 10, 10.5, [1, 1, 1, 0.9 * a], { align: 'center', bold: true, tracking: 0.8 });
        if (settings.keyDrawerOpen) {
          this.hits.push({ id: 'drawer_close', x: closeX, y: row3Y, w: closeW, h: 34, kind: 'button', onClick: actions.onToggleKeyDrawer });
        }
      }
    }

    // -------------------------------------------------------------------------
    // E. Welcome Sanctuary Title Card (Pure GPU Liquid Glass, ZERO HTML!)
    // -------------------------------------------------------------------------
    if (this.welcomeAnim > 0.02) {
      const a = this.welcomeAnim;
      const cardW = Math.min(cssW - 36, 510);
      const cardH = 264;
      const cardX = (cssW - cardW) * 0.5;
      const cardY = (cssH - cardH) * 0.5 - (1 - a) * 24;

      this.glassBox(
        cardX,
        cardY,
        cardW,
        cardH,
        28,
        [0.022, 0.026, 0.052, 0.82 * a],
        [pCol[0], pCol[1], pCol[2], 0.52 * a],
        1.5,
        0.86,
        36,
      );

      this.text('\u2726  WEFT WEBGPU  •  MEDIAPIPE HANDS  \u2726', cssW * 0.5, cardY + 26, 10, [aCol[0] * 0.55 + 0.45, aCol[1] * 0.55 + 0.45, aCol[2] * 0.55 + 0.45, 0.88 * a], {
        align: 'center',
        bold: true,
        tracking: 1.8,
      });

      this.text('MAGICSYNTH', cssW * 0.5, cardY + 52, 34, [1, 1, 1, 0.98 * a], {
        align: 'center',
        bold: true,
        tracking: 4.5,
      });

      this.text('Sweep fingers to strum strings  •  Pinch a string to bend pitch', cssW * 0.5, cardY + 104, 12.2, [0.80, 0.86, 0.96, 0.88 * a], {
        align: 'center',
      });
      this.text('Flash hand signs (Peace, Horns, Palm, Three, Shaka) to play chords', cssW * 0.5, cardY + 124, 12.2, [0.70, 0.78, 0.90, 0.78 * a], {
        align: 'center',
      });

      // Primary glowing CTA button
      const ctaW = Math.min(cardW - 60, 290);
      const ctaH = 48;
      const ctaX = (cssW - ctaW) * 0.5;
      const ctaY = cardY + 162;
      const ctaHov = this.animHover('start_cam', this.hoverId === 'start_cam', dt);

      this.glassBox(
        ctaX,
        ctaY,
        ctaW,
        ctaH,
        24,
        [pCol[0] * 0.42 + 0.08, pCol[1] * 0.42 + 0.08, pCol[2] * 0.42 + 0.12, 0.92 * a],
        [aCol[0] * 0.5 + pCol[0] * 0.5, aCol[1] * 0.5 + pCol[1] * 0.5, aCol[2] * 0.5 + pCol[2] * 0.5, (0.8 + ctaHov * 0.45) * a],
        1.6,
        0.55,
        22,
      );
      this.text('BEGIN WITH WEBCAM', cssW * 0.5, ctaY + 15, 13.5, [1, 1, 1, a], {
        align: 'center',
        bold: true,
        tracking: 1.5,
      });

      // Secondary subtle mouse/keyboard play option
      const secW = 210;
      const secH = 30;
      const secX = (cssW - secW) * 0.5;
      const secY = ctaY + 58;
      const secHov = this.animHover('start_nocam', this.hoverId === 'start_nocam', dt);
      this.text('or play with mouse & keyboard', cssW * 0.5, secY + 6, 11.5, [0.75 + secHov * 0.25, 0.82 + secHov * 0.18, 0.95, (0.65 + secHov * 0.35) * a], {
        align: 'center',
      });

      if (!settings.started) {
        this.hits.push({ id: 'start_cam', x: ctaX, y: ctaY, w: ctaW, h: ctaH, kind: 'button', onClick: actions.onStartWithCamera });
        this.hits.push({ id: 'start_nocam', x: secX, y: secY, w: secW, h: secH, kind: 'button', onClick: actions.onStartNoCamera });
        blockedBelowY = 0; // Welcome modal covers interaction
      }
    }

    // Status toast while MediaPipe is loading or if camera is unavailable
    if (
      settings.started &&
      (trackerState === 'loading' || trackerState === 'denied' || trackerState === 'error') &&
      !settings.keyDrawerOpen
    ) {
      const isLoad = trackerState === 'loading';
      const tw = this.atlas.measureWidth(trackerMsg, 11, false, 0.3) + 32;
      this.glassBox(
        (cssW - tw) * 0.5,
        topY + 46,
        tw,
        26,
        13,
        isLoad ? [0.04, 0.06, 0.12, 0.78] : [0.08, 0.04, 0.06, 0.72],
        isLoad ? [pCol[0], pCol[1], pCol[2], 0.5] : [0.95, 0.5, 0.55, 0.35],
        1.0,
        0.55,
        10,
      );
      this.text(
        trackerMsg,
        cssW * 0.5,
        topY + 52,
        11,
        isLoad ? [0.88, 0.94, 1.0, 0.95] : [0.95, 0.8, 0.82, 0.9],
        { align: 'center' },
      );
    }

    // Mid-air fingertip UI cursor indicator when pointing at the Liquid Glass dock!
    if (handCursor) {
      const cCol: [number, number, number, number] = handCursor.pinching
        ? [aCol[0] * 1.4, aCol[1] * 1.4, aCol[2] * 1.4, 1.0]
        : [pCol[0] * 1.2 + 0.3, pCol[1] * 1.2 + 0.3, pCol[2] * 1.2 + 0.3, 0.92];
      this.ring(handCursor.x, handCursor.y, handCursor.pinching ? 10 : 15, handCursor.pinching ? 2.6 : 1.8, cCol, 0.85);
    }

    const overUi = !settings.started || !!mouseHit || !!this.activeSliderId || (settings.keyDrawerOpen && pointer.cssY > blockedBelowY * cssH);
    return { primCount: this.count, overUi, blockedBelowY, handCursor };
  }

  private hitTestFrom(list: HitRect[], px: number, py: number): HitRect | null {
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i];
      if (px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h) return h;
    }
    return null;
  }
}

