# MagicSynth

A hand-tracked WebGPU musical instrument built with [`@ericrius1/weft`](https://github.com/ericrius1/weft) and MediaPipe Hands (`@mediapipe/tasks-vision`), featuring zero HTML UI — every luminous string, particle burst, bioluminescent webcam aura, hand constellation, and Liquid Glass control is rendered on the GPU in WGSL shaders.

**Live:** [ericlevin.dev/jammin](https://ericlevin.dev/jammin/)

## Playing

- **Sweep fingertips across strings** to pluck and strum (all 10 fingertips tracked across both hands, with velocity-sensitive dynamics and pluck-position timbre).
- **Flash hand gestures to strum string chords** (shown in the live **Hand Chords** Liquid Glass legend on the left, dynamically adapting to your active Key & Scale):
  - **Open Palm** (5 fingers) → **I** tonic chord
  - **Peace Sign** (index + middle) → **IV** subdominant chord
  - **Horns** (index + pinky) → **V** dominant chord
  - **Three Fingers** (index + middle + ring) → **vi** relative minor chord
  - **Shaka** (thumb + pinky) → **ii** supertonic chord
  - **Fist** resets so you can pulse the same chord rhythmically; click any legend row to preview it on the strings.
- **Pinch a string** (thumb + index) and pull sideways to bend pitch and add vibrato; release for a bowstring twang.
- **Tap the upper crystal orbs** to roll lush diatonic chord swells.
- **Open and lift your palms** to open the harmonic filter shimmer and swell the formant-filtered aura pad.
- **Point & pinch on the bottom Liquid Glass dock** (or click with mouse) to switch keys, scales, voices, octave, string count, webcam aura mode, drone, space, and shimmer.
- **Mouse & keyboard fallback:** click/drag across strings, press `A S D F G H J K L ; '` to play strings, `1–5` for gesture chords, `[` / `]` to transpose key, `K` for Key & Scale Studio, `V` to cycle voices, `C` to cycle Aura/Mirror/Cosmos, `Space` for Drone, `M` to mute.

## Architecture

- **Weft WebGPU pipeline (`src/render/engine.ts`, `src/shaders/*.wgsl`):**
  - 2D ping-pong wave & aurora resonance field (`field.wgsl`)
  - 32,768 GPU-simulated harmonic sparks & stardust (`particles.wgsl`)
  - Cosmic sanctuary + bioluminescent Sobel webcam aura (`backdrop.wgsl`)
  - Multi-harmonic vibrating plasma/silk strings (`strings.wgsl`)
  - 21-landmark hand constellations, pinch beams, palm mandalas & crystal orbs (`hands.wgsl`)
  - 5-level CoD:AW energy-conserving HDR bloom (`bloom.wgsl`) + Vivid HDR/Display P3 composite (`post.wgsl`)
  - Pure-GPU Liquid Glass UI refracting the live bloom pyramid + Retina GPU font atlas (`ui.wgsl`, `src/ui/`)
- **Procedural Web Audio engine (`src/audio/synth.ts`, `src/audio/reverb.ts`, `src/music.ts`):**
  - 32-voice single-sample fractional-delay Karplus-Strong AudioWorklet (Harp & Koto Sawari) + Nebula Synth + Glass Bells + split Bass·Harp
  - 5.6s hall reverb, octave-up shimmer feedback, stereo dotted-eighth echo, formant-filtered aura pad, and anti-clipping master limiter
  - 12 circle-of-fifths jewel palettes, 7 scales/modes, real-time chord detection

## Development

```bash
npm install
npm run dev
npm run build
```
