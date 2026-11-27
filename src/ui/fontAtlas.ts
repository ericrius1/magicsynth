// High-DPI Retina GPU Font Atlas (rendered off-DOM onto an OffscreenCanvas/detached Canvas2D,
// uploaded once into a Weft Texture — ZERO HTML DOM elements!).
// Supports crisp medium & bold typography + musical glyphs (#, b, sharp, flat, arrows, icons).
import type { Kit, Texture } from '@ericrius1/weft';

export interface GlyphMetric {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  w: number;       // logical glyph width in px at reference fontSize
  h: number;       // logical glyph height in px at reference fontSize
  advance: number; // logical horizontal advance
  yOff: number;    // vertical offset from top of line box
}

const ATLAS_SIZE = 1024;
const BASE_FONT_PX = 42; // high-DPI baked resolution so 11px..36px text looks razor sharp on Retina XDR!
const CHARSET =
  ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789' +
  '.,:;!?+-*/=()[]{}<>|/_~@#%&' +
  '\u00B7\u266F\u266D\u266A\u2022\u25C0\u25B6\u25BC\u25CF\u25CB\u2726\u2727\u221E\u2014\u2013';

export class GpuFontAtlas {
  readonly texture: Texture;
  private regular = new Map<string, GlyphMetric>();
  private bold = new Map<string, GlyphMetric>();

  constructor(kit: Kit) {
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_SIZE;
    canvas.height = ATLAS_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'alphabetic';

    let cursorX = 4;
    let cursorY = 4;
    let rowH = 0;

    const bakeSet = (weight: '500' | '700', target: Map<string, GlyphMetric>) => {
      const font = `${weight} ${BASE_FONT_PX}px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif`;
      ctx.font = font;
      const lineH = Math.ceil(BASE_FONT_PX * 1.28);
      const baseline = Math.ceil(BASE_FONT_PX * 0.96);

      for (const ch of [...CHARSET]) {
        const m = ctx.measureText(ch);
        const adv = Math.max(m.width, ch === ' ' ? BASE_FONT_PX * 0.28 : 4);
        const pad = 4;
        const cellW = Math.ceil(adv + pad * 2);
        const cellH = lineH + 4;

        if (cursorX + cellW + 2 > ATLAS_SIZE) {
          cursorX = 4;
          cursorY += rowH + 2;
          rowH = 0;
        }
        if (cursorY + cellH > ATLAS_SIZE) break;

        if (ch !== ' ') {
          ctx.fillText(ch, cursorX + pad, cursorY + baseline);
        }

        target.set(ch, {
          u0: cursorX / ATLAS_SIZE,
          v0: cursorY / ATLAS_SIZE,
          u1: (cursorX + cellW) / ATLAS_SIZE,
          v1: (cursorY + cellH) / ATLAS_SIZE,
          w: cellW,
          h: cellH,
          advance: adv,
          yOff: -pad,
        });

        cursorX += cellW + 2;
        rowH = Math.max(rowH, cellH);
      }
    };

    bakeSet('500', this.regular);
    cursorX = 4;
    cursorY += rowH + 6;
    rowH = 0;
    bakeSet('700', this.bold);

    const img = ctx.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE);
    this.texture = kit.texture({
      label: 'magicsynth.fontAtlas',
      format: 'rgba8unorm',
      size: [ATLAS_SIZE, ATLAS_SIZE],
      usage: ['sample', 'copy-dst'],
    });
    this.texture.write(img.data);
  }

  glyph(ch: string, bold = false): GlyphMetric {
    const map = bold ? this.bold : this.regular;
    return map.get(ch) ?? map.get('?') ?? map.get(' ')!;
  }

  measureWidth(text: string, fontSize: number, bold = false, letterSpacing = 0): number {
    const scale = fontSize / BASE_FONT_PX;
    const chars = [...text];
    let w = 0;
    for (let i = 0; i < chars.length; i++) {
      w += this.glyph(chars[i], bold).advance * scale;
      if (i < chars.length - 1) w += letterSpacing;
    }
    return w;
  }

  get basePx(): number {
    return BASE_FONT_PX;
  }
}
