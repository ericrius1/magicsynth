// MagicSynth — Hand-Tracked WebGPU Musical Instrument (Weft + MediaPipe Hands + Procedural Web Audio)
// Zero HTML UI: the entire instrument, cosmic sanctuary, webcam aura & Liquid Glass controls live on the WebGPU canvas.
import { WebGPUUnavailable } from '@ericrius1/weft';
import type {
  AppSettings,
  CamMode,
  ChordGestureId,
  GestureChordDef,
  KeyPalette,
  RecentNote,
  ScaleId,
  VoiceId,
} from './types';
import {
  buildChimeOrbs,
  buildGestureChords,
  buildStringTunings,
  detectChordName,
  getKeyPalette,
  NOTE_NAMES,
  SCALES,
  VOICES,
} from './music';
import { MagicSynthAudio } from './audio/synth';
import { HandTracker } from './hands/tracker';
import { InstrumentSim } from './sim/strings';
import { MagicRenderEngine } from './render/engine';
import { GpuUi, type UiActions, type UiPointerState } from './ui/gpuUi';

const KEYBOARD_STRINGS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'", 'z', 'x', 'c', 'v', 'b'];

function lerpPalette(cur: KeyPalette, target: KeyPalette, alpha: number) {
  const lerp3 = (a: [number, number, number], b: [number, number, number]) => {
    a[0] += (b[0] - a[0]) * alpha;
    a[1] += (b[1] - a[1]) * alpha;
    a[2] += (b[2] - a[2]) * alpha;
  };
  lerp3(cur.primary, target.primary);
  lerp3(cur.secondary, target.secondary);
  lerp3(cur.deep, target.deep);
  lerp3(cur.accent, target.accent);
}

function clonePalette(p: KeyPalette): KeyPalette {
  return {
    primary: [...p.primary],
    secondary: [...p.secondary],
    deep: [...p.deep],
    accent: [...p.accent],
  };
}

function drawCanvasFallback(canvas: HTMLCanvasElement, message: string) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
  canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
  ctx.scale(dpr, dpr);
  const g = ctx.createRadialGradient(
    window.innerWidth * 0.5, window.innerHeight * 0.45, 40,
    window.innerWidth * 0.5, window.innerHeight * 0.5, Math.max(window.innerWidth, window.innerHeight) * 0.7,
  );
  g.addColorStop(0, '#141b33');
  g.addColorStop(1, '#04060d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.fillStyle = '#eef4ff';
  ctx.textAlign = 'center';
  ctx.font = '700 28px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('MAGICSYNTH', window.innerWidth * 0.5, window.innerHeight * 0.45);
  ctx.fillStyle = '#9bb0d4';
  ctx.font = '500 15px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(message, window.innerWidth * 0.5, window.innerHeight * 0.45 + 36);
}

async function boot() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;

  let engine: MagicRenderEngine;
  try {
    engine = await MagicRenderEngine.create(canvas);
  } catch (err) {
    const msg = err instanceof WebGPUUnavailable
      ? 'WebGPU is required — open in Chrome, Arc, Edge, or Safari 26+ on macOS/iOS.'
      : `WebGPU startup failed: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[MagicSynth]', err);
    drawCanvasFallback(canvas, msg);
    return;
  }

  engine.kit.device.lost.then((info) => {
    console.warn('[MagicSynth] GPU device lost:', info.message);
    if (info.reason !== 'destroyed') location.reload();
  });

  const audio = new MagicSynthAudio();
  const tracker = new HandTracker();
  const sim = new InstrumentSim();
  const ui = new GpuUi(engine.fontAtlas);

  // Start downloading & compiling MediaPipe WASM + HandLandmarker immediately in background!
  tracker.preload();

  const settings: AppSettings = {
    rootKey: 2, // D — immediately luminous & celestial!
    scale: 'pentatonic',
    voice: 'harp',
    octaveShift: 0,
    stringCount: 12,
    camMode: 'aura',
    reverbMix: 0.48,
    shimmer: 0.42,
    droneEnabled: false,
    muted: false,
    keyDrawerOpen: false,
    legendOpen: true,
    started: false,
  };

  let targetPalette = getKeyPalette(settings.rootKey, settings.scale);
  const currentPalette = clonePalette(targetPalette);
  const recentNotes: RecentNote[] = [];
  let gestureChords: GestureChordDef[] = [];
  let chordLabel = `${NOTE_NAMES[settings.rootKey]} ${SCALES[0].label}`;
  let lockedChordUntil = 0;

  const rebuildInstrument = () => {
    targetPalette = getKeyPalette(settings.rootKey, settings.scale);
    const tunings = buildStringTunings(
      settings.rootKey,
      settings.scale,
      settings.stringCount,
      settings.octaveShift,
      settings.voice,
    );
    const orbs = buildChimeOrbs(settings.rootKey, settings.scale, settings.octaveShift);
    gestureChords = buildGestureChords(tunings, orbs);
    recentNotes.length = 0;
    lockedChordUntil = 0;
    sim.setTunings(tunings, orbs);
    audio.setVoice(settings.voice);
    chordLabel = `${NOTE_NAMES[settings.rootKey]} ${(SCALES.find((s) => s.id === settings.scale) ?? SCALES[0]).label}`;
  };
  rebuildInstrument();

  // Pointer input tracking directly on the WebGPU canvas
  const pointer: UiPointerState = {
    cssX: -1000,
    cssY: -1000,
    down: false,
    justPressed: false,
    justReleased: false,
  };
  let pendingPress = false;
  let pendingRelease = false;

  const updatePointerPos = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    pointer.cssX = e.clientX - rect.left;
    pointer.cssY = e.clientY - rect.top;
  };

  canvas.addEventListener('pointerdown', (e) => {
    updatePointerPos(e);
    pointer.down = true;
    pendingPress = true;
    canvas.setPointerCapture?.(e.pointerId);
    // Unlock Web Audio SYNCHRONOUSLY inside the user gesture (critical for Safari & Chrome autoplay!)
    void audio.unlock();
    // If still on welcome screen, let synchronous user gesture trigger camera/start cleanly too
    if (!settings.started) {
      const [cssW, cssH] = engine.kit.size.css;
      const cardY = (cssH - 264) * 0.5;
      const secY = cardY + 220;
      const clickedNoCam =
        Math.abs(pointer.cssX - cssW * 0.5) < 115 &&
        pointer.cssY >= secY - 4 &&
        pointer.cssY <= secY + 34;
      void unlockAndBegin(!clickedNoCam);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    updatePointerPos(e);
  });
  const endPointer = (e: PointerEvent) => {
    updatePointerPos(e);
    pointer.down = false;
    pendingRelease = true;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  const unlockAndBegin = async (withCam: boolean) => {
    if (settings.started) return;
    settings.started = true;
    // Start camera immediately inside the synchronous gesture call stack (before any await!)
    if (withCam) {
      void tracker.start();
    }
    await audio.unlock();
    audio.setVoice(settings.voice);
    audio.setMuted(settings.muted);
    // Gentle luminous welcome arpeggio sweep!
    const sweep = [0, 2, 4, 7];
    sweep.forEach((idx, k) => {
      setTimeout(() => {
        if (idx < sim.strings.length) {
          sim.pluckIndex(idx, 0.42, 0.45 - k * 0.05, 1, engine.kit.time + k * 0.001, simCb);
        }
      }, k * 75);
    });
  };

  const simCb = {
    onPluck: (ev: Parameters<MagicSynthAudio['pluck']>[0]) => {
      audio.pluck(ev);
      const s = sim.strings[ev.stringIndex];
      if (s) {
        recentNotes.push({
          midi: ev.midi,
          name: s.tuning.noteName,
          time: engine.kit.time,
          velocity: ev.velocity,
        });
        if (recentNotes.length > 24) recentNotes.shift();
      }
    },
    onBend: (stringIndex: number, semitones: number, pressure: number) => {
      audio.setStringBend(stringIndex, semitones, pressure);
    },
    onOrb: (orb: Parameters<MagicSynthAudio['triggerChordOrb']>[0], velocity: number) => {
      audio.triggerChordOrb(orb, velocity);
      chordLabel = orb.chordName;
      for (const midi of orb.midiNotes) {
        recentNotes.push({ midi, name: orb.chordName, time: engine.kit.time, velocity });
      }
      while (recentNotes.length > 24) recentNotes.shift();
    },
  };

  const actions: UiActions = {
    onStartWithCamera: () => void unlockAndBegin(true),
    onStartNoCamera: () => void unlockAndBegin(false),
    onToggleCamera: () => {
      if (tracker.state === 'idle' || tracker.state === 'denied' || tracker.state === 'error') {
        void tracker.start();
      } else if (tracker.state === 'ready') {
        actions.onCycleCamMode();
      }
    },
    onSetRootKey: (k) => {
      settings.rootKey = ((k % 12) + 12) % 12;
      rebuildInstrument();
    },
    onStepRootKey: (delta) => {
      settings.rootKey = ((settings.rootKey + delta) % 12 + 12) % 12;
      rebuildInstrument();
    },
    onSetScale: (scale: ScaleId) => {
      settings.scale = scale;
      rebuildInstrument();
    },
    onSetVoice: (voice: VoiceId) => {
      settings.voice = voice;
      rebuildInstrument();
    },
    onSetOctave: (oct: number) => {
      settings.octaveShift = Math.max(-1, Math.min(1, oct));
      rebuildInstrument();
    },
    onSetStringCount: (count: number) => {
      settings.stringCount = count;
      rebuildInstrument();
    },
    onCycleCamMode: () => {
      const order: CamMode[] = ['aura', 'mirror', 'off'];
      settings.camMode = order[(order.indexOf(settings.camMode) + 1) % order.length];
    },
    onToggleDrone: () => {
      settings.droneEnabled = !settings.droneEnabled;
    },
    onToggleMute: () => {
      settings.muted = !settings.muted;
      audio.setMuted(settings.muted);
    },
    onToggleKeyDrawer: () => {
      settings.keyDrawerOpen = !settings.keyDrawerOpen;
    },
    onToggleLegend: () => {
      settings.legendOpen = !settings.legendOpen;
    },
    onTriggerGestureChord: (id: ChordGestureId) => {
      const chord = gestureChords.find((g) => g.id === id);
      if (!chord) return;
      ui.flashGesture(id);
      chordLabel = `${chord.chordName}  ·  ${chord.name}`;
      lockedChordUntil = engine.kit.time + 1.6;
      sim.triggerGestureChord(chord, engine.kit.time, simCb, { velocity: 0.74 });
    },
    onSetReverb: (v: number) => {
      settings.reverbMix = Math.max(0, Math.min(1, v));
    },
    onSetShimmer: (v: number) => {
      settings.shimmer = Math.max(0, Math.min(1, v));
    },
  };

  // Expressive Keyboard Shortcuts (in addition to MediaPipe Hands & Mouse!)
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();
    if (!settings.started) {
      if (key === 'enter' || key === ' ') {
        e.preventDefault();
        void unlockAndBegin(true);
      }
      return;
    }

    const sIdx = KEYBOARD_STRINGS.indexOf(key);
    if (sIdx >= 0 && sIdx < sim.strings.length) {
      sim.pluckIndex(sIdx, 0.72, 0.45 + (Math.random() - 0.5) * 0.16, 1, engine.kit.time, simCb);
      return;
    }
    if (key >= '1' && key <= '5') {
      const oi = Number(key) - 1;
      const gc = gestureChords[oi];
      if (gc) {
        actions.onTriggerGestureChord(gc.id);
      }
      return;
    }
    if (key === '[') actions.onStepRootKey(-1);
    else if (key === ']') actions.onStepRootKey(1);
    else if (key === 'k') actions.onToggleKeyDrawer();
    else if (key === 'm') actions.onToggleMute();
    else if (key === 'c') actions.onCycleCamMode();
    else if (key === 'v') {
      const idx = VOICES.findIndex((v) => v.id === settings.voice);
      actions.onSetVoice(VOICES[(idx + 1) % VOICES.length].id);
    } else if (key === ' ') {
      e.preventDefault();
      actions.onToggleDrone();
    } else if (key === 'escape' && settings.keyDrawerOpen) {
      settings.keyDrawerOpen = false;
    }
  });

  // Smoothed FPS & modulation state
  let fpsFrames = 0;
  let fpsAccum = 0;
  let renderFps = 60;
  let smoothPalmGlow = 0;
  let nextWelcomeBreath = 0.6;

  engine.kit.loop(({ time, dt }) => {
    fpsFrames++;
    fpsAccum += dt;
    if (fpsAccum >= 0.5) {
      renderFps = Math.round(fpsFrames / fpsAccum);
      fpsFrames = 0;
      fpsAccum = 0;
    }

    pointer.justPressed = pendingPress;
    pointer.justReleased = pendingRelease;
    pendingPress = false;
    pendingRelease = false;

    const [cssW, cssH] = engine.kit.size.css;
    const screenAspect = cssW / Math.max(cssH, 1);

    // 1. Update MediaPipe Hand Tracking & upload fresh webcam frame to GPU
    const newVideoFrame = tracker.update(time, dt, screenAspect);
    if (newVideoFrame && tracker.videoElement && settings.camMode !== 'off') {
      engine.uploadCameraFrame(tracker.videoElement);
    }

    // 2. Smooth harmonic palette transitions when changing key or scale
    lerpPalette(currentPalette, targetPalette, Math.min(1, dt * 6.5));

    // 3. Fire Hand-Gesture Chords across the harp's real strings & collect held-chord string highlights!
    const heldChordStrings = new Set<number>();
    if (settings.started) {
      for (const hand of tracker.hands) {
        if (!hand.active) continue;
        if (hand.stableGesture !== 'none' && hand.stableGesture !== 'fist') {
          const gc = gestureChords.find((g) => g.id === hand.stableGesture);
          if (gc) {
            for (const sIdx of gc.stringIndices) heldChordStrings.add(sIdx);
            if (hand.gestureJustActivated) {
              ui.flashGesture(gc.id);
              chordLabel = `${gc.chordName}  ·  ${gc.name}`;
              lockedChordUntil = time + 1.6;
              const pluckY = Math.max(0.22, Math.min(0.76, hand.palmY));
              sim.triggerGestureChord(gc, time, simCb, {
                velocity: 0.74,
                pluckY,
                reverse: hand.handedness === 'Left',
              });
            }
          }
        }
      }
    }

    // 4. Build Pure-GPU Liquid Glass UI & resolve mouse + mid-air hand pinch clicks
    const audioLevel = audio.getMasterLevel();
    const uiRes = ui.build(
      cssW,
      cssH,
      dt,
      settings,
      currentPalette,
      sim.strings,
      sim.orbs,
      gestureChords,
      tracker.hands,
      chordLabel,
      audioLevel,
      tracker.state,
      tracker.statusMessage,
      tracker.trackingFps,
      renderFps,
      pointer,
      actions,
    );

    // 5. Step Physical String Simulation, Pluck Crossings, Pinch Bends & Chime Orbs
    const mouseNorm = {
      x: pointer.cssX / Math.max(cssW, 1),
      y: pointer.cssY / Math.max(cssH, 1),
      down: pointer.down,
      overUi: uiRes.overUi,
    };

    if (settings.started) {
      sim.update(dt, time, tracker.hands, mouseNorm, screenAspect, uiRes.blockedBelowY, simCb, heldChordStrings);
    } else {
      // Gentle living welcome sanctuary shimmer on the strings before user clicks Begin
      sim.update(dt, time, [], { x: -1, y: -1, down: false, overUi: true }, screenAspect, 0, simCb);
      if (time > nextWelcomeBreath) {
        nextWelcomeBreath = time + 0.55 + Math.random() * 0.7;
        const idx = Math.floor(Math.random() * sim.strings.length);
        const s = sim.strings[idx];
        if (s) {
          s.vel += (Math.random() > 0.5 ? 1 : -1) * 0.012;
          s.energy = Math.min(1.0, s.energy + 0.45);
          s.flash = 0.5;
          s.pluckY = 0.3 + Math.random() * 0.4;
          s.sincePluck = 0;
        }
      }
    }

    // Emit stardust trails from moving fingertips
    for (const hand of tracker.hands) {
      if (!hand.active) continue;
      const col = hand.id === 0 ? currentPalette.primary : currentPalette.secondary;
      for (const tip of hand.tips) {
        const spd = Math.hypot(tip.vx, tip.vy);
        sim.emitFingertipTrail(tip.x, tip.y, tip.vx, tip.vy, col, spd);
      }
    }

    // 5. Update Expressive Audio Modulation (palm openness swells pad, palm height sweeps shimmer!)
    let handCount = 0;
    let openSum = 0;
    let heightSum = 0;
    let panSum = 0;
    let velSum = 0;
    for (const hand of tracker.hands) {
      if (!hand.active) continue;
      handCount++;
      openSum += hand.palmOpen;
      heightSum += 1 - Math.max(0, Math.min(1, hand.palmY));
      panSum += (hand.palmX - 0.5) * 2;
      velSum += hand.velocity;
    }
    const palmOpenness = handCount > 0 ? openSum / handCount : 0;
    const palmHeight = handCount > 0 ? heightSum / handCount : 0.5;
    const palmPan = handCount > 0 ? panSum / handCount : 0;
    const targetPalmGlow = settings.droneEnabled ? Math.max(0.45, palmOpenness) : palmOpenness * (handCount > 0 ? 1 : 0);
    smoothPalmGlow += (targetPalmGlow - smoothPalmGlow) * Math.min(1, dt * 6);

    const scaleDef = SCALES.find((s) => s.id === settings.scale) ?? SCALES[0];
    audio.updateModulation(
      {
        palmOpenness,
        palmHeight,
        palmPan,
        handCount,
        motionEnergy: Math.min(1, velSum * 0.45),
        reverbMix: settings.reverbMix,
        shimmer: settings.shimmer,
        droneEnabled: settings.droneEnabled,
        rootMidi: 48 + settings.rootKey + settings.octaveShift * 12,
        scaleIntervals: scaleDef.intervals,
      },
      dt,
    );

    // Prune recent notes older than 2.2s and update live chord indicator
    while (recentNotes.length && time - recentNotes[0].time > 2.2) recentNotes.shift();
    if (recentNotes.length > 0 && time >= lockedChordUntil) {
      const detected = detectChordName(recentNotes, settings.rootKey, settings.scale);
      if (detected) chordLabel = detected;
    }

    // 6. Render the entire Weft WebGPU Frame!
    engine.render({
      time,
      dt,
      settings,
      palette: currentPalette,
      audioLevel,
      palmGlow: smoothPalmGlow,
      strings: sim.strings,
      orbs: sim.orbs,
      hands: tracker.hands,
      shockwaves: sim.shockwaves,
      spawns: sim.spawnQueue,
      hoveredString: sim.hoveredString,
      uiData: ui.bufferData,
      uiCount: uiRes.primCount,
      camReady: tracker.videoReady,
      camAspect: tracker.camWidth / Math.max(tracker.camHeight, 1),
    });
  });

  // Expose debug handle for live console inspection
  Object.assign(window, { magicsynth: { engine, audio, tracker, sim, settings, actions } });
}

void boot();
