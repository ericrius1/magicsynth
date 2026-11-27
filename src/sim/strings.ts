// Real-time Physical String Simulation, Multi-Fingertip Pluck Crossing, Pinch Bending,
// Sympathetic Resonance, Chime Orbs & GPU Particle/Field Impulse Emission
import type {
  ChimeOrb,
  GestureChordDef,
  PluckEvent,
  StringSimState,
  StringTuning,
  TrackedHand,
} from '../types';

export const STRING_TOP_Y = 0.215;
export const STRING_BOTTOM_Y = 0.862;

export interface ParticleSpawn {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  g: number;
  b: number;
  size: number;
  life: number;
  kind: number; // 0 = pluck spark, 2 = orb burst
}

export interface Shockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  color: [number, number, number];
  life: number;
  maxLife: number;
}

export interface SimCallbacks {
  onPluck: (ev: PluckEvent) => void;
  onBend: (stringIndex: number, semitones: number, pressure: number) => void;
  onOrb: (orb: ChimeOrb, velocity: number) => void;
}

export class InstrumentSim {
  strings: StringSimState[] = [];
  orbs: ChimeOrb[] = [];
  shockwaves: Shockwave[] = [];
  spawnQueue: ParticleSpawn[] = [];
  hoveredString = -1;

  private prevMouseX = -1;
  private prevMouseY = -1;
  private mouseWasDown = false;
  private mouseBentString = -1;
  private scheduledPlucks: Array<{
    atSec: number;
    stringIndex: number;
    velocity: number;
    pluckY: number;
    dir: number;
  }> = [];

  setTunings(tunings: StringTuning[], orbs: ChimeOrb[]) {
    const oldByIdx = this.strings;
    this.strings = tunings.map((tuning, i) => {
      const prev = oldByIdx[i];
      return {
        index: i,
        xNorm: tuning.xNorm,
        disp: prev ? prev.disp * 0.4 : 0,
        vel: prev ? prev.vel * 0.4 : 0,
        phase: prev ? prev.phase : i * 0.7,
        energy: prev ? prev.energy * 0.4 : 0,
        pluckY: prev ? prev.pluckY : 0.5,
        sincePluck: prev ? prev.sincePluck : 10,
        bendX: 0,
        bendY: 0.5,
        bendAmount: 0,
        bentByHand: -1,
        bendSemitones: 0,
        flash: 0.25, // subtle shimmer pulse when key/scale changes!
        lastPluckTime: -10,
        tuning,
      };
    });
    this.orbs = orbs.map((o) => ({ ...o }));
    this.scheduledPlucks.length = 0;
  }

  /**
   * Activates a hand-gesture chord directly on the harp's real strings — rolling across the chord's
   * exact string indices with luminous sparks, shockwaves, and synced upper orb pulse!
   */
  triggerGestureChord(
    chord: GestureChordDef,
    nowSec: number,
    cb: SimCallbacks,
    opts: { velocity?: number; pluckY?: number; reverse?: boolean } = {},
  ) {
    const baseVel = opts.velocity ?? 0.72;
    const baseY = opts.pluckY ?? 0.44;
    const indices = opts.reverse ? [...chord.stringIndices].reverse() : chord.stringIndices;

    // Clear older pending plucks for the same strings so rapid gesture switches feel crisp
    this.scheduledPlucks = this.scheduledPlucks.filter((p) => !indices.includes(p.stringIndex));

    const rollStep = 0.032; // silky 32ms harp-chord roll
    for (let k = 0; k < indices.length; k++) {
      const sIdx = indices[k];
      const yOff = Math.max(0.16, Math.min(0.78, baseY + (k - (indices.length - 1) * 0.5) * 0.045));
      const vel = Math.max(0.45, Math.min(0.95, baseVel - k * 0.035));
      if (k === 0) {
        // Pluck the anchor string immediately with zero latency!
        const s = this.strings[sIdx];
        if (s) s.lastPluckTime = -10;
        this.pluckIndex(sIdx, vel, yOff, opts.reverse ? -1 : 1, nowSec, cb);
      } else {
        this.scheduledPlucks.push({
          atSec: nowSec + k * rollStep,
          stringIndex: sIdx,
          velocity: vel,
          pluckY: yOff,
          dir: opts.reverse ? -1 : 1,
        });
      }
    }

    // Sympathetically pulse the matching upper crystal orb
    const orb = this.orbs[chord.chordIndex];
    if (orb) {
      orb.energy = Math.max(orb.energy, 1.35);
      this.shockwaves.push({
        x: orb.xNorm,
        y: orb.yNorm,
        radius: 0.02,
        maxRadius: 0.13,
        color: orb.color,
        life: 0.65,
        maxLife: 0.65,
      });
    }
  }

  /** Trigger a string directly (from keyboard shortcut or auto-demo shimmer) */
  pluckIndex(
    idx: number,
    velocity: number,
    pluckY: number,
    dir: number,
    nowSec: number,
    cb: SimCallbacks,
  ) {
    const s = this.strings[idx];
    if (!s) return;
    if (nowSec - s.lastPluckTime < 0.055) return;

    const v = Math.max(0.12, Math.min(1.0, velocity));
    const py = Math.max(0.06, Math.min(0.94, pluckY));
    s.lastPluckTime = nowSec;
    s.pluckY = py;
    s.sincePluck = 0;
    s.vel += dir * (0.016 + v * 0.036);
    s.disp += dir * (0.004 + v * 0.014);
    s.energy = Math.min(1.8, s.energy * 0.55 + 0.38 + v * 0.92);
    s.flash = Math.min(1.8, s.flash * 0.4 + 0.6 + v * 0.95);

    const screenY = STRING_TOP_Y + py * (STRING_BOTTOM_Y - STRING_TOP_Y);
    this.emitStringBurst(s.xNorm, screenY, s.tuning.color, v, dir);
    this.shockwaves.push({
      x: s.xNorm,
      y: screenY,
      radius: 0.008,
      maxRadius: 0.065 + v * 0.085,
      color: s.tuning.color,
      life: 0.52 + v * 0.28,
      maxLife: 0.52 + v * 0.28,
    });

    // Sympathetic resonance: softly excite octave & fifth harmonic neighbors!
    const rootMod = s.tuning.midi % 12;
    for (const other of this.strings) {
      if (other.index === s.index) continue;
      const diff = Math.abs(other.tuning.midi - s.tuning.midi);
      if (diff === 12 || diff === 7 || (other.tuning.midi % 12) === rootMod) {
        other.energy = Math.min(1.4, other.energy + v * 0.14);
        other.vel += dir * v * 0.004;
      }
    }

    const pan = (s.xNorm - 0.5) * 1.45;
    cb.onPluck({
      stringIndex: s.index,
      midi: s.tuning.midi,
      freq: s.tuning.freq,
      velocity: v,
      pluckY: py,
      pan: Math.max(-0.85, Math.min(0.85, pan)),
      isBass: s.tuning.isBass,
    });
  }

  private emitStringBurst(
    x: number,
    y: number,
    color: [number, number, number],
    velocity: number,
    dir: number,
  ) {
    const count = Math.round(18 + velocity * 34);
    for (let i = 0; i < count; i++) {
      const ang = (Math.random() - 0.5) * Math.PI * 1.4 + (dir >= 0 ? 0 : Math.PI);
      const spd = (0.04 + Math.random() * 0.22) * (0.45 + velocity * 0.85);
      const bright = 1.15 + Math.random() * 1.45;
      this.spawnQueue.push({
        x: x + (Math.random() - 0.5) * 0.006,
        y: y + (Math.random() - 0.5) * 0.025,
        vx: Math.cos(ang) * spd * 0.85,
        vy: Math.sin(ang) * spd - 0.035,
        r: color[0] * bright,
        g: color[1] * bright,
        b: color[2] * bright,
        size: 2.2 + Math.random() * 4.5 * (0.6 + velocity * 0.6),
        life: 0.65 + Math.random() * 1.15,
        kind: 0,
      });
    }
  }

  private emitOrbBurst(orb: ChimeOrb, velocity: number) {
    const count = Math.round(42 + velocity * 36);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.25;
      const spd = (0.06 + Math.random() * 0.24) * (0.6 + velocity * 0.6);
      const bright = 1.4 + Math.random() * 1.5;
      this.spawnQueue.push({
        x: orb.xNorm + Math.cos(ang) * 0.012,
        y: orb.yNorm + Math.sin(ang) * 0.018,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 0.02,
        r: orb.color[0] * bright,
        g: orb.color[1] * bright,
        b: orb.color[2] * bright,
        size: 2.8 + Math.random() * 5.2,
        life: 0.85 + Math.random() * 1.25,
        kind: 2,
      });
    }
    this.shockwaves.push({
      x: orb.xNorm,
      y: orb.yNorm,
      radius: 0.024,
      maxRadius: 0.16 + velocity * 0.06,
      color: orb.color,
      life: 0.78,
      maxLife: 0.78,
    });
  }

  emitFingertipTrail(x: number, y: number, vx: number, vy: number, color: [number, number, number], speed: number) {
    if (speed < 0.12) return;
    const n = speed > 0.9 ? 3 : speed > 0.35 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      this.spawnQueue.push({
        x: x + (Math.random() - 0.5) * 0.005,
        y: y + (Math.random() - 0.5) * 0.008,
        vx: vx * 0.06 + (Math.random() - 0.5) * 0.03,
        vy: vy * 0.06 - 0.02 + (Math.random() - 0.5) * 0.03,
        r: color[0] * 1.25,
        g: color[1] * 1.25,
        b: color[2] * 1.25,
        size: 1.8 + Math.random() * 2.6,
        life: 0.35 + Math.random() * 0.45,
        kind: 0,
      });
    }
  }

  update(
    dt: number,
    nowSec: number,
    hands: readonly TrackedHand[],
    mouse: { x: number; y: number; down: boolean; overUi: boolean },
    screenAspect: number,
    uiBlockedY: number,
    cb: SimCallbacks,
    highlightedStringIndices?: ReadonlySet<number>,
  ) {
    this.spawnQueue.length = 0;
    this.hoveredString = -1;

    // 0. Drain any due rolled-chord string plucks triggered by hand gestures!
    for (let i = this.scheduledPlucks.length - 1; i >= 0; i--) {
      const p = this.scheduledPlucks[i];
      if (nowSec >= p.atSec) {
        this.scheduledPlucks.splice(i, 1);
        const s = this.strings[p.stringIndex];
        if (s) s.lastPluckTime = -10;
        this.pluckIndex(p.stringIndex, p.velocity, p.pluckY, p.dir, nowSec, cb);
      }
    }

    // Subtle glowing floor on strings belonging to a currently held hand-gesture chord
    if (highlightedStringIndices && highlightedStringIndices.size > 0) {
      for (const idx of highlightedStringIndices) {
        const s = this.strings[idx];
        if (s && s.energy < 0.24) {
          s.energy += (0.24 - s.energy) * Math.min(1, dt * 8);
        }
      }
    }

    // 1. Hand interaction: Pinch-bending + Multi-fingertip Plucking + Chime Orb strikes
    for (const hand of hands) {
      if (!hand.active) continue;

      // Release any bent string if this hand stopped pinching
      if (hand.pinchJustEnded) {
        for (const s of this.strings) {
          if (s.bentByHand === hand.id) {
            const releaseDir = s.bendX >= 0 ? -1 : 1;
            const pullStrength = Math.min(1, Math.abs(s.bendX) / 0.065);
            s.bentByHand = -1;
            cb.onBend(s.index, 0, 0);
            if (pullStrength > 0.14) {
              // Twang release!
              s.lastPluckTime = -10;
              this.pluckIndex(s.index, 0.38 + pullStrength * 0.62, s.bendY, releaseDir, nowSec, cb);
            }
          }
        }
      }

      // Grab nearest string on deliberate slow pinch start (fast sweeps strum instead of grabbing!)
      if (
        hand.pinchJustStarted &&
        hand.velocity < 0.55 &&
        hand.pinchY > STRING_TOP_Y - 0.03 &&
        hand.pinchY < Math.min(STRING_BOTTOM_Y + 0.03, uiBlockedY)
      ) {
        let bestIdx = -1;
        let bestDist = 0.036;
        for (const s of this.strings) {
          const d = Math.abs(hand.pinchX - (s.xNorm + s.bendX));
          if (d < bestDist) {
            bestDist = d;
            bestIdx = s.index;
          }
        }
        if (bestIdx >= 0) {
          const s = this.strings[bestIdx];
          s.bentByHand = hand.id;
          s.bendY = Math.max(0.08, Math.min(0.92, (hand.pinchY - STRING_TOP_Y) / (STRING_BOTTOM_Y - STRING_TOP_Y)));
          this.pluckIndex(bestIdx, 0.55, s.bendY, 1, nowSec, cb);
        }
      }

      // Maintain continuous bend while pinching
      let handIsBending = false;
      if (hand.pinching) {
        for (const s of this.strings) {
          if (s.bentByHand === hand.id) {
            handIsBending = true;
            const rawDx = hand.pinchX - s.xNorm;
            const clampedDx = Math.max(-0.085, Math.min(0.085, rawDx));
            s.bendX += (clampedDx - s.bendX) * Math.min(1, dt * 26);
            const targetY = Math.max(0.08, Math.min(0.92, (hand.pinchY - STRING_TOP_Y) / (STRING_BOTTOM_Y - STRING_TOP_Y)));
            s.bendY += (targetY - s.bendY) * Math.min(1, dt * 22);
            s.energy = Math.max(s.energy, 0.35 + Math.abs(s.bendX) * 8.0);
            const semitones = (s.bendX / 0.07) * 2.5;
            s.bendSemitones = semitones;
            cb.onBend(s.index, semitones, Math.min(1, Math.abs(s.bendX) / 0.055));
          }
        }
      }

      // Fingertip crossings & touch-entries (all 5 fingertips per hand!)
      const stringTouchPad = 0.012;
      for (const tip of hand.tips) {
        if (handIsBending && (tip.finger === 0 || tip.finger === 1)) continue;
        if (tip.y > uiBlockedY) continue;

        const tipSpeed = Math.hypot(tip.vx, tip.vy);

        // Chime Orb strike check (upper harmonic arc)
        for (const orb of this.orbs) {
          if (orb.cooldown > 0) continue;
          const distNow = Math.hypot((tip.x - orb.xNorm) * screenAspect, tip.y - orb.yNorm);
          const distPrev = Math.hypot((tip.prevX - orb.xNorm) * screenAspect, tip.prevY - orb.yNorm);
          if (distNow < 0.052 && (distPrev >= 0.042 || tipSpeed > 0.35)) {
            orb.cooldown = 0.42;
            const vel = Math.max(0.35, Math.min(1.0, tipSpeed * 0.65 + 0.32));
            orb.energy = 1.45;
            this.emitOrbBurst(orb, vel);
            cb.onOrb(orb, vel);
          }
        }

        // String crossing OR proximity-entry check (works for both fast sweeps AND gentle pokes!)
        if (tip.y >= STRING_TOP_Y - 0.05 && tip.y <= Math.min(STRING_BOTTOM_Y + 0.06, uiBlockedY)) {
          const minX = Math.min(tip.prevX, tip.x);
          const maxX = Math.max(tip.prevX, tip.x);
          const dx = tip.x - tip.prevX;
          const moved = Math.hypot(dx, tip.y - tip.prevY);
          if (moved > 0.0005 && moved < 0.45) {
            const pluckY = Math.max(0.05, Math.min(0.95, (tip.y - STRING_TOP_Y) / (STRING_BOTTOM_Y - STRING_TOP_Y)));
            for (const s of this.strings) {
              if (s.bentByHand >= 0) continue;
              const sx = s.xNorm + s.disp * 0.35;
              const crossed = minX <= sx && sx <= maxX && Math.abs(dx) > 0.0004;
              const entered = Math.abs(tip.x - sx) < stringTouchPad && Math.abs(tip.prevX - sx) >= stringTouchPad;
              if (crossed || entered) {
                const vel = Math.max(0.22, Math.min(1.0, tipSpeed * 0.48 + Math.abs(dx) * 7.0 + 0.16));
                this.pluckIndex(s.index, vel, pluckY, dx >= 0 ? 1 : -1, nowSec, cb);
              }
            }
          }
        }
      }
    }

    // 2. Mouse / Touch strum & click (clicking ANYWHERE in the string field plucks the nearest string!)
    if (!mouse.overUi) {
      const halfSpacing = this.strings.length > 1
        ? Math.max(0.032, (this.strings[this.strings.length - 1].xNorm - this.strings[0].xNorm) / (this.strings.length - 1) * 0.55)
        : 0.08;
      if (mouse.y >= STRING_TOP_Y - 0.04 && mouse.y <= Math.min(STRING_BOTTOM_Y + 0.05, uiBlockedY)) {
        let best = -1;
        let bestD = halfSpacing;
        for (const s of this.strings) {
          const d = Math.abs(mouse.x - s.xNorm);
          if (d < bestD) { bestD = d; best = s.index; }
        }
        this.hoveredString = best;
      }

      if (mouse.down) {
        if (!this.mouseWasDown) {
          let hitOrb = false;
          for (const orb of this.orbs) {
            if (orb.cooldown > 0) continue;
            const d = Math.hypot((mouse.x - orb.xNorm) * screenAspect, mouse.y - orb.yNorm);
            if (d < 0.05) {
              orb.cooldown = 0.35;
              orb.energy = 1.45;
              this.emitOrbBurst(orb, 0.85);
              cb.onOrb(orb, 0.85);
              hitOrb = true;
            }
          }
          if (!hitOrb && this.hoveredString >= 0) {
            const py = Math.max(0.05, Math.min(0.95, (mouse.y - STRING_TOP_Y) / (STRING_BOTTOM_Y - STRING_TOP_Y)));
            this.pluckIndex(this.hoveredString, 0.72, py, 1, nowSec, cb);
          }
        } else if (this.prevMouseX >= 0 && mouse.y >= STRING_TOP_Y - 0.04 && mouse.y <= Math.min(STRING_BOTTOM_Y + 0.05, uiBlockedY)) {
          const minX = Math.min(this.prevMouseX, mouse.x);
          const maxX = Math.max(this.prevMouseX, mouse.x);
          const dx = mouse.x - this.prevMouseX;
          if (Math.abs(dx) > 0.0004 && Math.abs(dx) < 0.45) {
            const py = Math.max(0.05, Math.min(0.95, (mouse.y - STRING_TOP_Y) / (STRING_BOTTOM_Y - STRING_TOP_Y)));
            const speed = Math.abs(dx) / Math.max(dt, 1 / 120);
            for (const s of this.strings) {
              if (minX <= s.xNorm && s.xNorm <= maxX) {
                const vel = Math.max(0.24, Math.min(1.0, speed * 0.42 + 0.22));
                this.pluckIndex(s.index, vel, py, dx >= 0 ? 1 : -1, nowSec, cb);
              }
            }
          }
        }
        this.prevMouseX = mouse.x;
        this.prevMouseY = mouse.y;
        this.mouseWasDown = true;
      } else {
        if (this.mouseBentString >= 0) {
          cb.onBend(this.mouseBentString, 0, 0);
          this.mouseBentString = -1;
        }
        this.mouseWasDown = false;
        this.prevMouseX = mouse.x;
        this.prevMouseY = mouse.y;
      }
    } else {
      this.mouseWasDown = false;
    }

    // 3. Step damped harmonic spring physics for every string
    const subSteps = 2;
    const subDt = Math.min(dt, 0.033) / subSteps;
    for (const s of this.strings) {
      // Higher pitched strings oscillate visibly faster for crisp musical feedback
      const omega = 30.0 + (s.index / Math.max(this.strings.length - 1, 1)) * 28.0;
      const damping = s.tuning.isBass ? 2.1 : 2.9;

      for (let k = 0; k < subSteps; k++) {
        const accel = -omega * omega * s.disp - damping * s.vel;
        s.vel += accel * subDt;
        s.disp += s.vel * subDt;
      }

      // Clamp displacement so strings stay graceful
      s.disp = Math.max(-0.045, Math.min(0.045, s.disp));
      s.phase += omega * dt * 1.15;
      s.sincePluck += dt;
      s.energy *= Math.exp(-dt * (s.tuning.isBass ? 1.15 : 1.55));
      if (s.energy < 0.001) s.energy = 0;
      s.flash *= Math.exp(-dt * 5.8);
      if (s.flash < 0.001) s.flash = 0;

      // Smooth bendAmount toward 1 when held, spring back to 0 when released
      const targetBend = s.bentByHand >= 0 ? 1 : 0;
      s.bendAmount += (targetBend - s.bendAmount) * Math.min(1, dt * (targetBend ? 22 : 16));
      if (s.bentByHand < 0) {
        s.bendX *= Math.exp(-dt * 18);
        s.bendSemitones *= Math.exp(-dt * 18);
      }
    }

    // 4. Step Chime Orbs & Shockwaves
    for (const orb of this.orbs) {
      orb.cooldown = Math.max(0, orb.cooldown - dt);
      orb.energy *= Math.exp(-dt * 2.1);
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      if (sw.life <= 0) {
        this.shockwaves.splice(i, 1);
      } else {
        const p = 1 - sw.life / sw.maxLife;
        sw.radius = sw.maxRadius * (1 - Math.pow(1 - p, 2.4));
      }
    }
  }
}
