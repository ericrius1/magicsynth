// MagicSynth music theory: scales, voices, jewel palettes, string tunings, chime orbs & chord naming.
import type {
  ChimeOrb,
  ChordGestureId,
  GestureChordDef,
  KeyPalette,
  NoteName,
  RecentNote,
  ScaleDef,
  ScaleId,
  StringTuning,
  VoiceDef,
  VoiceId,
} from './types';

type RGB = [number, number, number];

// ---------------------------------------------------------------------------
// Static definitions
// ---------------------------------------------------------------------------

export const NOTE_NAMES: readonly NoteName[] = [
  'C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B',
];

export const SCALES: readonly ScaleDef[] = [
  { id: 'pentatonic', label: 'Major Pentatonic', shortLabel: 'Penta', intervals: [0, 2, 4, 7, 9], mood: 'Open Sky Serenity' },
  { id: 'major', label: 'Ionian Major', shortLabel: 'Major', intervals: [0, 2, 4, 5, 7, 9, 11], mood: 'Radiant Dawn' },
  { id: 'minor', label: 'Aeolian Minor', shortLabel: 'Minor', intervals: [0, 2, 3, 5, 7, 8, 10], mood: 'Moonlit Longing' },
  { id: 'dorian', label: 'Dorian', shortLabel: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10], mood: 'Twilight Soul' },
  { id: 'lydian', label: 'Lydian', shortLabel: 'Lydian', intervals: [0, 2, 4, 6, 7, 9, 11], mood: 'Starlit Wonder' },
  { id: 'hirajoshi', label: 'Hirajoshi', shortLabel: 'Hira', intervals: [0, 2, 3, 7, 8], mood: 'Sakura Temple' },
  { id: 'mixolydian', label: 'Mixolydian', shortLabel: 'Mixo', intervals: [0, 2, 4, 5, 7, 9, 10], mood: 'Golden Wanderer' },
];

// ---------------------------------------------------------------------------
// Color helpers (all palette math happens in linear RGB)
// ---------------------------------------------------------------------------

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hex(h: string): RGB {
  const v = parseInt(h.replace('#', ''), 16);
  return [
    srgbToLinear(((v >> 16) & 255) / 255),
    srgbToLinear(((v >> 8) & 255) / 255),
    srgbToLinear((v & 255) / 255),
  ];
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function scale(a: RGB, s: number): RGB {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function normMax(a: RGB, target: number): RGB {
  const m = Math.max(a[0], a[1], a[2], 1e-6);
  return scale(a, target / m);
}

function round3(a: RGB): RGB {
  return [Math.round(a[0] * 1000) / 1000, Math.round(a[1] * 1000) / 1000, Math.round(a[2] * 1000) / 1000];
}

function gradient(stops: RGB[], t: number): RGB {
  if (stops.length === 1) return stops[0];
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  // smoothstep between stops for a silky, banding-free gradient
  const s = f * f * (3 - 2 * f);
  return mix(stops[i], stops[i + 1], s);
}

const GOLD_WHITE = hex('#ffe4b8');
const STARLIGHT = hex('#f4f1ff');

export const VOICES: readonly VoiceDef[] = [
  { id: 'harp', label: 'Celestial Harp', shortLabel: 'Harp', accent: round3(normMax(hex('#ffd58a'), 1.0)) },
  { id: 'koto', label: 'Koto Sawari', shortLabel: 'Koto', accent: round3(normMax(hex('#ff86b8'), 1.0)) },
  { id: 'nebula', label: 'Nebula Synth', shortLabel: 'Nebula', accent: round3(normMax(hex('#a37bff'), 1.0)) },
  { id: 'bells', label: 'Glass Bells', shortLabel: 'Bells', accent: round3(normMax(hex('#72e4ff'), 1.0)) },
  { id: 'bassharp', label: 'Bass + Harp', shortLabel: 'Bass·Harp', accent: round3(normMax(hex('#ffab52'), 1.0)) },
];

/**
 * Jewel hue wheel ordered around the circle of fifths (index = fifths from C).
 * Continuous: amber → citrine → jade → teal → cyan → sapphire → indigo → violet → orchid → sakura → ruby → rose-gold.
 * The yellow-green band is skipped on purpose (no neon greens), and every stop is saturated (no browns).
 */
const FIFTHS_WHEEL: RGB[] = [
  hex('#ffb44a'), // C  molten amber
  hex('#ffd77a'), // G  citrine gold
  hex('#46e2a6'), // D  emerald jade
  hex('#3cdad2'), // A  aqua teal
  hex('#5ccaff'), // E  celestial cyan
  hex('#4f86ff'), // B  sapphire
  hex('#6d6aff'), // F# indigo
  hex('#9c6cff'), // C# aurora violet
  hex('#c975ff'), // Ab orchid amethyst
  hex('#ff7cc2'), // Eb sakura rose
  hex('#ff6f90'), // Bb ruby rose
  hex('#ff9474'), // F  rose gold coral
].map((c) => normMax(c, 1));

interface MoodTint {
  tint: RGB;
  amt: number;
  step: number;
  bright: number;
}

const SCALE_MOOD: Record<ScaleId, MoodTint> = {
  pentatonic: { tint: hex('#c4ecff'), amt: 0.1, step: 4, bright: 1.0 },
  major: { tint: hex('#ffe2a4'), amt: 0.12, step: 3, bright: 1.05 },
  minor: { tint: hex('#6a7dff'), amt: 0.2, step: 7, bright: 0.9 },
  dorian: { tint: hex('#55d8d0'), amt: 0.15, step: 5, bright: 0.95 },
  lydian: { tint: hex('#ddd0ff'), amt: 0.17, step: 2, bright: 1.1 },
  hirajoshi: { tint: hex('#ff9ccb'), amt: 0.22, step: 9, bright: 0.95 },
  mixolydian: { tint: hex('#ffb274'), amt: 0.15, step: 10, bright: 1.0 },
};

const DEEP_NAVY: RGB = [0.0045, 0.0065, 0.028];

// ---------------------------------------------------------------------------
// Pitch helpers
// ---------------------------------------------------------------------------

const mod12 = (n: number): number => ((Math.round(n) % 12) + 12) % 12;

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): { noteName: string; fullName: string; octave: number } {
  const m = Math.round(midi);
  const noteName = NOTE_NAMES[mod12(m)];
  const octave = Math.floor(m / 12) - 1;
  return { noteName, fullName: `${noteName}${octave}`, octave };
}

function scaleDef(id: ScaleId): ScaleDef {
  return SCALES.find((s) => s.id === id) ?? SCALES[0];
}

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

export function getKeyPalette(rootKey: number, scaleId: ScaleId): KeyPalette {
  const mood = SCALE_MOOD[scaleId] ?? SCALE_MOOD.pentatonic;
  const cof = (mod12(rootKey) * 7) % 12;
  const base = FIFTHS_WHEEL[cof];
  const partner = FIFTHS_WHEEL[(cof + mood.step) % 12];
  const neighbor = FIFTHS_WHEEL[(cof + 11) % 12];

  const primary = normMax(mix(base, mood.tint, mood.amt), mood.bright);
  const secondary = normMax(mix(partner, mood.tint, Math.min(0.5, mood.amt * 1.4)), mood.bright * 0.86);
  const accent = normMax(mix(GOLD_WHITE, neighbor, 0.24), 1.12);
  const glow = mix(primary, secondary, 0.5);
  const deep: RGB = [
    DEEP_NAVY[0] + glow[0] * 0.03,
    DEEP_NAVY[1] + glow[1] * 0.03,
    DEEP_NAVY[2] + glow[2] * 0.035,
  ];

  return {
    primary: round3(primary),
    secondary: round3(secondary),
    deep: [Math.round(deep[0] * 10000) / 10000, Math.round(deep[1] * 10000) / 10000, Math.round(deep[2] * 10000) / 10000],
    accent: round3(accent),
  };
}

// ---------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------

function pickThird(iv: number[]): number {
  if (iv.includes(4)) return 4;
  if (iv.includes(3)) return 3;
  if (iv.includes(2)) return 2;
  return 5;
}

export function buildStringTunings(
  rootKey: number,
  scaleId: ScaleId,
  stringCount: number,
  octaveShift: number,
  voice: VoiceId,
): StringTuning[] {
  const iv = scaleDef(scaleId).intervals;
  const len = iv.length;
  const n = Math.max(1, Math.round(stringCount));
  const rk = mod12(rootKey);
  const shift = Math.round(octaveShift) * 12;
  const pal = getKeyPalette(rk, scaleId);

  const stops: RGB[] = [
    normMax(pal.secondary, 0.92),
    normMax(mix(pal.secondary, pal.primary, 0.55), 0.96),
    normMax(pal.primary, 1.0),
    normMax(mix(pal.primary, pal.accent, 0.42), 1.04),
  ];

  interface Raw { midi: number; interval: number; degree: number; isBass: boolean }
  const raw: Raw[] = [];
  let bassCount = 0;

  if (voice === 'bassharp' && n >= 5) {
    bassCount = n >= 12 ? 4 : 3;
    let trebleRoot = 60 + rk;
    if (trebleRoot > 66) trebleRoot -= 12;
    const bassRoot = trebleRoot - 24;
    const third = pickThird(iv);
    const bassOffsets = bassCount === 4 ? [0, third, 7, 12] : [0, 7, 12];
    for (const off of bassOffsets) {
      const interval = off % 12;
      const d = iv.indexOf(interval);
      raw.push({ midi: bassRoot + off + shift, interval, degree: d < 0 ? 0 : d, isBass: true });
    }
    const treble: Raw[] = [];
    for (let k = 0; k < n - bassCount; k++) {
      const deg = k % len;
      treble.push({ midi: trebleRoot + Math.floor(k / len) * 12 + iv[deg] + shift, interval: iv[deg], degree: deg, isBass: false });
    }
    // keep the shimmer register singing but never piercing
    const top = treble.length ? treble[treble.length - 1].midi : 0;
    const fix = top > 98 ? -12 : 0;
    for (const t of treble) raw.push({ ...t, midi: t.midi + fix });
  } else {
    let base = 48 + rk;
    if (base > 55) base -= 12;
    for (let k = 0; k < n; k++) {
      const deg = k % len;
      raw.push({ midi: base + Math.floor(k / len) * 12 + iv[deg] + shift, interval: iv[deg], degree: deg, isBass: false });
    }
    const top = raw[raw.length - 1].midi;
    if (top > 100) for (const r of raw) r.midi -= 12;
    if (raw[0].midi < 28) for (const r of raw) r.midi += 12;
  }

  const gap = bassCount > 0 ? 0.7 : 0;
  const span = Math.max(1, n - 1 + gap);
  const trebleN = n - bassCount;

  return raw.map((r, i) => {
    const slot = i + (bassCount > 0 && i >= bassCount ? gap : 0);
    const xNorm = n === 1 ? 0.5 : 0.09 + 0.82 * (slot / span);
    const isRoot = r.degree === 0;
    const isFifth = r.interval === 7;
    let color: RGB;
    if (r.isBass) {
      // deep molten gold-ember bass strings, slightly brighter toward the treble
      const tb = bassCount > 1 ? i / (bassCount - 1) : 0;
      color = normMax(mix(mix(pal.accent, pal.primary, 0.28), pal.secondary, 0.18 * (1 - tb)), 0.9 + 0.08 * tb);
    } else {
      const ti = bassCount > 0 ? i - bassCount : i;
      const tn = bassCount > 0 ? trebleN : n;
      color = gradient(stops, tn > 1 ? ti / (tn - 1) : 0.5);
    }
    if (isRoot) color = scale(mix(color, GOLD_WHITE, 0.34), 1.14);
    else if (isFifth) color = scale(mix(color, STARLIGHT, 0.08), 1.05);
    const nm = midiToNoteName(r.midi);
    return {
      index: i,
      midi: r.midi,
      freq: midiToFreq(r.midi),
      noteName: nm.noteName,
      fullName: nm.fullName,
      octave: nm.octave,
      degree: r.degree,
      isRoot,
      isFifth,
      isBass: r.isBass,
      color: round3(color),
      xNorm,
    };
  });
}

// ---------------------------------------------------------------------------
// Chord naming
// ---------------------------------------------------------------------------

interface ChordTemplate {
  suffix: string;
  tones: number[];
  /** Whether the perfect fifth may be omitted */
  fifthOptional: boolean;
}

const tpl = (suffix: string, tones: number[], fifthOptional = true): ChordTemplate => ({ suffix, tones, fifthOptional });

const TEMPLATES: ChordTemplate[] = [
  tpl('5', [0, 7], false),
  tpl('', [0, 4, 7]),
  tpl('m', [0, 3, 7]),
  tpl('sus2', [0, 2, 7]),
  tpl('sus4', [0, 5, 7], false),
  tpl('dim', [0, 3, 6], false),
  tpl('aug', [0, 4, 8], false),
  tpl('6', [0, 4, 7, 9]),
  tpl('m6', [0, 3, 7, 9]),
  tpl('maj7', [0, 4, 7, 11]),
  tpl('7', [0, 4, 7, 10]),
  tpl('m7', [0, 3, 7, 10]),
  tpl('mMaj7', [0, 3, 7, 11]),
  tpl('m7b5', [0, 3, 6, 10], false),
  tpl('dim7', [0, 3, 6, 9], false),
  tpl('7sus4', [0, 5, 7, 10]),
  tpl('add9', [0, 2, 4, 7]),
  tpl('madd9', [0, 2, 3, 7]),
  tpl('add11', [0, 4, 5, 7], false),
  tpl('6/9', [0, 2, 4, 7, 9]),
  tpl('m6/9', [0, 2, 3, 7, 9]),
  tpl('maj9', [0, 2, 4, 7, 11]),
  tpl('9', [0, 2, 4, 7, 10]),
  tpl('m9', [0, 2, 3, 7, 10]),
  tpl('9sus4', [0, 2, 5, 7, 10]),
  tpl('maj7#11', [0, 4, 6, 7, 11]),
  tpl('m11', [0, 2, 3, 5, 7, 10]),
  tpl('maj9#11', [0, 2, 4, 6, 7, 11]),
  tpl('13', [0, 2, 4, 7, 9, 10]),
  tpl('maj13', [0, 2, 4, 7, 9, 11]),
];

/** Returns the suffix for an exact match of the relative interval set (root = 0), or null. */
function matchTemplate(rel: number[]): { t: ChordTemplate; missingFifth: boolean } | null {
  let best: { t: ChordTemplate; missingFifth: boolean } | null = null;
  for (const t of TEMPLATES) {
    let ok = true;
    for (const r of rel) if (!t.tones.includes(r)) { ok = false; break; }
    if (!ok) continue;
    let missing = 0;
    let missingFifth = false;
    for (const tone of t.tones) {
      if (!rel.includes(tone)) {
        if (tone === 7 && t.fifthOptional) missingFifth = true;
        else missing++;
      }
    }
    if (missing > 0) continue;
    if (!best || (best.missingFifth && !missingFifth) || (best.missingFifth === missingFifth && t.tones.length < best.t.tones.length)) {
      best = { t, missingFifth };
    }
  }
  return best;
}

function relSet(pcs: number[], root: number): number[] {
  const out: number[] = [];
  for (const pc of pcs) {
    const r = (pc - root + 12) % 12;
    if (!out.includes(r)) out.push(r);
  }
  return out.sort((a, b) => a - b);
}

function chordNameFor(rootPc: number, rel: number[]): string {
  const m = matchTemplate(rel);
  return `${NOTE_NAMES[rootPc]}${m ? m.t.suffix : ''}`;
}

// ---------------------------------------------------------------------------
// Chime orbs
// ---------------------------------------------------------------------------

type Ext = '7' | '9' | 'add9';
interface OrbPlan { deg: number; ext: Ext; label: string }

const MAJOR_PARENT = [0, 2, 4, 5, 7, 9, 11];
const MINOR_PARENT = [0, 2, 3, 5, 7, 8, 10];

const ORB_PLANS: Record<ScaleId, OrbPlan[]> = {
  pentatonic: [
    { deg: 0, ext: 'add9', label: 'I' },
    { deg: 1, ext: '7', label: 'ii' },
    { deg: 3, ext: 'add9', label: 'IV' },
    { deg: 4, ext: 'add9', label: 'V' },
    { deg: 5, ext: '7', label: 'vi' },
  ],
  major: [
    { deg: 0, ext: '9', label: 'I' },
    { deg: 1, ext: '7', label: 'ii' },
    { deg: 3, ext: '7', label: 'IV' },
    { deg: 4, ext: '9', label: 'V' },
    { deg: 5, ext: '7', label: 'vi' },
  ],
  minor: [
    { deg: 0, ext: '9', label: 'i' },
    { deg: 2, ext: '7', label: 'III' },
    { deg: 3, ext: '7', label: 'iv' },
    { deg: 5, ext: '9', label: 'VI' },
    { deg: 6, ext: 'add9', label: 'VII' },
  ],
  dorian: [
    { deg: 0, ext: '9', label: 'i' },
    { deg: 2, ext: '7', label: 'III' },
    { deg: 3, ext: '9', label: 'IV' },
    { deg: 4, ext: '7', label: 'v' },
    { deg: 6, ext: 'add9', label: 'VII' },
  ],
  lydian: [
    { deg: 0, ext: '9', label: 'I' },
    { deg: 1, ext: 'add9', label: 'II' },
    { deg: 2, ext: '7', label: 'iii' },
    { deg: 4, ext: '7', label: 'V' },
    { deg: 5, ext: '7', label: 'vi' },
  ],
  hirajoshi: [
    { deg: 0, ext: 'add9', label: 'i' },
    { deg: 2, ext: '7', label: 'III' },
    { deg: 3, ext: '7', label: 'iv' },
    { deg: 4, ext: '7', label: 'v' },
    { deg: 5, ext: '9', label: 'VI' },
  ],
  mixolydian: [
    { deg: 0, ext: '9', label: 'I' },
    { deg: 1, ext: '7', label: 'ii' },
    { deg: 3, ext: 'add9', label: 'IV' },
    { deg: 4, ext: '7', label: 'v' },
    { deg: 6, ext: '9', label: 'bVII' },
  ],
};

const ORB_X = [0.22, 0.36, 0.5, 0.64, 0.78];
const ORB_Y = [0.165, 0.135, 0.125, 0.135, 0.165];

function parentScale(id: ScaleId): number[] {
  if (id === 'pentatonic') return MAJOR_PARENT;
  if (id === 'hirajoshi') return MINOR_PARENT;
  return scaleDef(id).intervals;
}

export function buildChimeOrbs(rootKey: number, scaleId: ScaleId, octaveShift: number): ChimeOrb[] {
  const rk = mod12(rootKey);
  const P = parentScale(scaleId);
  const plan = ORB_PLANS[scaleId] ?? ORB_PLANS.pentatonic;
  const pal = getKeyPalette(rk, scaleId);
  const stops: RGB[] = [pal.secondary, mix(pal.secondary, pal.primary, 0.5), pal.primary, mix(pal.primary, pal.accent, 0.5), pal.accent];
  const shift = Math.round(octaveShift) * 12;

  return plan.map((p, i) => {
    const rootIv = P[p.deg % 7];
    const relOf = (step: number): number => (P[(p.deg + step) % 7] - rootIv + 12) % 12;
    const t3 = relOf(2);
    const t5 = relOf(4);
    const t7 = relOf(6);
    const t9 = relOf(1);
    const tones = p.ext === '7' ? [0, t3, t5, t7] : p.ext === '9' ? [0, t3, t7, t9] : [0, t3, t5, t9];
    // open, lush voicing: root low, fifth & sevenths in the middle, third & ninth an octave up
    const voiced = tones
      .map((tone, k) => {
        if (k === 0) return 0;
        if (tone === t3) return t3 + 12;
        if (tone === t9 && (p.ext !== '7')) return t9 + 12;
        return tone;
      })
      .sort((a, b) => a - b);
    const rootPc = (rk + rootIv) % 12;
    let r = 48 + rootPc;
    if (r < 50) r += 12;
    const midiNotes = voiced.map((v) => r + v + shift);
    let color = normMax(gradient(stops, i / (plan.length - 1)), 1.0);
    if (p.deg === 0) color = scale(mix(color, GOLD_WHITE, 0.3), 1.1);
    return {
      index: i,
      label: p.label,
      chordName: chordNameFor(rootPc, relSet(tones, 0)),
      midiNotes,
      color: round3(color),
      xNorm: ORB_X[i],
      yNorm: ORB_Y[i],
      energy: 0,
      cooldown: 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Live chord detection
// ---------------------------------------------------------------------------

/** Window (in the same unit as RecentNote.time — seconds, e.g. performance.now() / 1000). */
const CHORD_WINDOW = 2.2;

const pcWeight = new Float64Array(12);

/**
 * Names what is ringing: a single note → its name, 2+ pitch classes → a clean chord symbol.
 * Weighs notes by velocity & recency, tries every present pitch class as root, prefers the bass,
 * key-diatonic roots and simpler chord symbols. Outlier (weakest) notes are dropped until a chord fits.
 */
export function detectChordName(recentNotes: RecentNote[], rootKey: number, scaleId: ScaleId): string {
  if (!recentNotes || recentNotes.length === 0) return '';
  let latest = -Infinity;
  let latestNote: RecentNote = recentNotes[0];
  for (const n of recentNotes) {
    if (n.time >= latest) { latest = n.time; latestNote = n; }
  }
  pcWeight.fill(0);
  let lowest = Infinity;
  let count = 0;
  for (const n of recentNotes) {
    const age = latest - n.time;
    if (age > CHORD_WINDOW || age < 0) continue;
    const w = Math.max(0.05, n.velocity) * (1 - 0.6 * (age / CHORD_WINDOW));
    pcWeight[mod12(n.midi)] += w;
    if (n.midi < lowest) lowest = n.midi;
    count++;
  }
  const single = latestNote.name || midiToNoteName(latestNote.midi).fullName;
  if (count === 0) return single;

  let pcs: number[] = [];
  for (let pc = 0; pc < 12; pc++) if (pcWeight[pc] > 0) pcs.push(pc);
  if (pcs.length === 1) return single;

  pcs.sort((a, b) => pcWeight[b] - pcWeight[a]);
  if (pcs.length > 6) pcs = pcs.slice(0, 6);

  const rk = mod12(rootKey);
  const scaleIv = scaleDef(scaleId).intervals;
  const bassPc = mod12(lowest);

  while (pcs.length >= 2) {
    let total = 0;
    for (const pc of pcs) total += pcWeight[pc];
    let bestScore = -Infinity;
    let bestName = '';
    for (const root of pcs) {
      const rel = relSet(pcs, root);
      const m = matchTemplate(rel);
      if (!m) continue;
      let score = 10;
      score += (pcWeight[root] / total) * 2;
      if (root === bassPc) score += 1.6;
      if (root === rk) score += 0.6;
      else if (scaleIv.includes((root - rk + 12) % 12)) score += 0.25;
      if (m.missingFifth) score -= 0.8;
      score -= m.t.tones.length * 0.15;
      if (m.t.suffix === '6' || m.t.suffix === 'm6') score -= 0.5; // prefer the relative m7 / maj reading
      if (score > bestScore) {
        bestScore = score;
        bestName = `${NOTE_NAMES[root]}${m.t.suffix}`;
      }
    }
    if (bestName) return bestName;
    // drop the weakest (oldest/softest) pitch class and try again
    pcs.pop();
  }
  return single;
}

// ---------------------------------------------------------------------------
// Hand Gesture → String Chord mappings (5 unmistakable hand signs mapped to
// the actual strings currently on the harp!)
// ---------------------------------------------------------------------------

interface GestureSpec {
  id: ChordGestureId;
  name: string;
  /** [thumb, index, middle, ring, pinky] */
  fingers: [boolean, boolean, boolean, boolean, boolean];
  orbIndex: number;
}

const GESTURE_SPECS: readonly GestureSpec[] = [
  { id: 'palm',  name: 'Open Palm', fingers: [true,  true,  true,  true,  true],  orbIndex: 0 },
  { id: 'peace', name: 'Peace',     fingers: [false, true,  true,  false, false], orbIndex: 2 },
  { id: 'horns', name: 'Horns',     fingers: [false, true,  false, false, true],  orbIndex: 3 },
  { id: 'three', name: 'Three',     fingers: [false, true,  true,  true,  false], orbIndex: 4 },
  { id: 'shaka', name: 'Shaka',     fingers: [true,  false, false, false, true],  orbIndex: 1 },
];

/**
 * Maps each of the 5 iconic hand gestures onto the actual strings of the harp whose pitch classes
 * belong to that diatonic chord (selecting 3–5 nicely spaced strings from low to high so every
 * gesture lights up and strums real strings on screen!).
 */
export function buildGestureChords(tunings: readonly StringTuning[], orbs: readonly ChimeOrb[]): GestureChordDef[] {
  return GESTURE_SPECS.map((spec) => {
    const orb = orbs[spec.orbIndex] ?? orbs[0];
    const chordPcs = new Set(orb.midiNotes.map((m) => mod12(m)));
    const rootPc = mod12(orb.midiNotes[0] ?? 0);

    // Collect every harp string whose pitch class is in this chord
    const matched: number[] = [];
    for (const s of tunings) {
      if (chordPcs.has(mod12(s.midi))) matched.push(s.index);
    }

    // Also accept strings within 1 semitone if a sparse scale (e.g. Pentatonic/Hirajoshi) misses a diatonic chord tone
    if (matched.length < 3) {
      for (const s of tunings) {
        if (matched.includes(s.index)) continue;
        const pc = mod12(s.midi);
        const near = [...chordPcs].some((c) => {
          const d = Math.abs(c - pc);
          return d === 1 || d === 11 || d === 7 || d === 5;
        });
        if (near) matched.push(s.index);
        if (matched.length >= 4) break;
      }
      matched.sort((a, b) => a - b);
    }

    // Pick 3..5 well-balanced strings across the harp (anchor with lowest root if present)
    let picked = matched;
    if (picked.length > 5) {
      const out: number[] = [];
      const firstRoot = picked.find((idx) => mod12(tunings[idx].midi) === rootPc);
      if (firstRoot !== undefined) out.push(firstRoot);
      const step = (picked.length - 1) / 4;
      for (let k = 0; k < 5 && out.length < 5; k++) {
        const cand = picked[Math.round(k * step)];
        if (!out.includes(cand)) out.push(cand);
      }
      picked = out.sort((a, b) => a - b);
    }
    if (picked.length < 3 && tunings.length >= 3) {
      // Fallback: evenly spaced triad across available strings
      const fallback = [0, Math.floor(tunings.length * 0.4), Math.floor(tunings.length * 0.75)];
      for (const f of fallback) {
        if (!picked.includes(f) && f < tunings.length) picked.push(f);
      }
      picked.sort((a, b) => a - b);
    }

    return {
      id: spec.id,
      name: spec.name,
      fingers: spec.fingers,
      chordIndex: spec.orbIndex,
      roman: orb.label,
      chordName: orb.chordName,
      stringIndices: picked,
      midiNotes: orb.midiNotes,
      color: orb.color,
    };
  });
}
