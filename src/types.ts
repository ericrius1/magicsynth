// Shared types across MagicSynth (music theory, audio engine, string physics, MediaPipe hands, Weft GPU rendering & UI)

export type NoteName =
  | 'C' | 'C#' | 'D' | 'Eb' | 'E' | 'F'
  | 'F#' | 'G' | 'Ab' | 'A' | 'Bb' | 'B';

export type ScaleId =
  | 'pentatonic'
  | 'major'
  | 'minor'
  | 'dorian'
  | 'lydian'
  | 'hirajoshi'
  | 'mixolydian';

export type VoiceId =
  | 'harp'
  | 'koto'
  | 'nebula'
  | 'bells'
  | 'bassharp';

export type CamMode = 'aura' | 'mirror' | 'off';

export type HandGestureId =
  | 'none'
  | 'fist'
  | 'palm'
  | 'peace'
  | 'horns'
  | 'three'
  | 'shaka';

export type ChordGestureId = Exclude<HandGestureId, 'none' | 'fist'>;

export interface GestureChordDef {
  id: ChordGestureId;
  name: string;
  /** Extended finger pattern [thumb, index, middle, ring, pinky] */
  fingers: [boolean, boolean, boolean, boolean, boolean];
  chordIndex: number;
  roman: string;
  chordName: string;
  /** Actual harp string indices that compose and light up for this chord */
  stringIndices: number[];
  midiNotes: number[];
  color: [number, number, number];
}

export interface ScaleDef {
  id: ScaleId;
  label: string;
  shortLabel: string;
  intervals: number[];
  mood: string;
}

export interface VoiceDef {
  id: VoiceId;
  label: string;
  shortLabel: string;
  accent: [number, number, number];
}

export interface KeyPalette {
  /** Primary resonant glow color (linear HDR-ready RGB) */
  primary: [number, number, number];
  /** Secondary nebula / harmonic color */
  secondary: [number, number, number];
  /** Deep sanctuary background tint */
  deep: [number, number, number];
  /** Warm sparkle / accent color */
  accent: [number, number, number];
}

export interface StringTuning {
  index: number;
  midi: number;
  freq: number;
  noteName: string;
  fullName: string;
  octave: number;
  degree: number;
  isRoot: boolean;
  isFifth: boolean;
  isBass: boolean;
  /** Linear RGB color for this string */
  color: [number, number, number];
  /** Normalized horizontal center in [0..1] screen space */
  xNorm: number;
}

export interface ChimeOrb {
  index: number;
  label: string;
  chordName: string;
  midiNotes: number[];
  color: [number, number, number];
  xNorm: number;
  yNorm: number;
  energy: number;
  cooldown: number;
}

export interface PluckEvent {
  stringIndex: number;
  midi: number;
  freq: number;
  /** 0.05..1.0 normalized strike velocity */
  velocity: number;
  /** 0..1 normalized Y along the string (0 = top/bright harmonic, 0.5 = warm center, 1 = bottom/deep) */
  pluckY: number;
  /** -1..1 stereo pan */
  pan: number;
  /** Voice override for split instruments */
  isBass?: boolean;
}

export interface SynthModulation {
  /** 0..1 average openness of detected palms (opens filter & harmonic pad) */
  palmOpenness: number;
  /** 0..1 palm height (0 = bottom, 1 = top; sweeps filter cutoff & shimmer) */
  palmHeight: number;
  /** -1..1 stereo bias of hands */
  palmPan: number;
  /** Number of active hands (0..2) */
  handCount: number;
  /** Overall kinetic motion 0..1 */
  motionEnergy: number;
  /** Reverb wet mix 0..1 */
  reverbMix: number;
  /** Shimmer feedback amount 0..1 */
  shimmer: number;
  /** Whether continuous harmonic drone pad is active */
  droneEnabled: boolean;
  /** Current root MIDI note for drone/pad */
  rootMidi: number;
  /** Scale intervals for chord swell voicing */
  scaleIntervals: number[];
}

export interface AppSettings {
  rootKey: number;       // 0..11 (0 = C, 2 = D, ...)
  scale: ScaleId;
  voice: VoiceId;
  octaveShift: number;   // -1, 0, +1
  stringCount: number;   // 8, 12, 16
  camMode: CamMode;
  reverbMix: number;     // 0..1
  shimmer: number;       // 0..1
  droneEnabled: boolean;
  muted: boolean;
  keyDrawerOpen: boolean;
  legendOpen: boolean;
  started: boolean;
}

export interface HandTip {
  /** Normalized screen coords 0..1 (x mirrored, y down) */
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  /** 0=thumb, 1=index, 2=middle, 3=ring, 4=pinky */
  finger: number;
  /** True for index tip during pinch */
  pinching: boolean;
}

export interface TrackedHand {
  id: number;
  handedness: 'Left' | 'Right';
  /** 21 landmarks in normalized screen space [x, y, z] (x mirrored 0..1, y down 0..1) */
  landmarks: Array<[number, number, number]>;
  palmX: number;
  palmY: number;
  palmZ: number;
  /** 0 = closed fist, 1 = wide open hand */
  palmOpen: number;
  /** Normalized pinch distance thumb tip (4) to index tip (8) */
  pinchDist: number;
  pinching: boolean;
  pinchJustStarted: boolean;
  pinchJustEnded: boolean;
  /** Pinch midpoint */
  pinchX: number;
  pinchY: number;
  velocity: number;
  tips: HandTip[];
  active: boolean;
  confidence: number;
  /** Live finger extension flags [thumb, index, middle, ring, pinky] */
  fingersUp: [boolean, boolean, boolean, boolean, boolean];
  /** Instantaneous raw gesture detected on the latest frame */
  gesture: HandGestureId;
  /** Debounced stable gesture (held >= ~95ms) */
  stableGesture: HandGestureId;
  /** Seconds the current raw gesture has been held */
  gestureHoldSec: number;
  /** True on the single frame a chord gesture locks in */
  gestureJustActivated: boolean;
}

export interface StringSimState {
  index: number;
  xNorm: number;
  /** Current lateral wave displacement in normalized screen units */
  disp: number;
  /** Current velocity */
  vel: number;
  /** Standing wave phase */
  phase: number;
  /** Total vibrational energy 0..1+ */
  energy: number;
  /** Normalized Y along string [0..1] where last plucked */
  pluckY: number;
  /** Seconds since last pluck (for traveling pulse) */
  sincePluck: number;
  /** Active pinch-bend displacement in normalized X */
  bendX: number;
  bendY: number;
  /** 0..1 smooth blend of being held/bent */
  bendAmount: number;
  /** Which hand is currently bending this string (-1 if none) */
  bentByHand: number;
  /** Pitch bend in semitones */
  bendSemitones: number;
  /** Instantaneous flash on pluck */
  flash: number;
  /** Last cooldown time */
  lastPluckTime: number;
  /** Tuning info */
  tuning: StringTuning;
}

export interface RecentNote {
  midi: number;
  name: string;
  time: number;
  velocity: number;
}
