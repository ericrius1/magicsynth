// Physically Vibrating Luminous Harmonic Strings (instanced 64-segment silk-plasma ribbons)
// Zero ribbon-edge clipping + compressed jewel HDR so 12-string glissandos stay radiant and razor-crisp!
#include "weft/frame"

struct StringUniforms {
  topY: f32,
  bottomY: f32,
  segments: u32,
  audioLevel: f32,
}

// 16 floats = 64 bytes per string
struct StringGpu {
  xNorm: f32,
  disp: f32,
  phase: f32,
  energy: f32,
  pluckY: f32,
  sincePluck: f32,
  bendX: f32,
  bendY: f32,
  color: vec3f,
  bendAmount: f32,
  flash: f32,
  flags: u32,      // bit 0: root, bit 1: fifth, bit 2: bass, bit 3: hover
  harmonic: f32,
  pad: f32,
}

@group(1) @binding(0) var<uniform> su: StringUniforms;
@group(1) @binding(1) var<storage, read> strings: array<StringGpu>;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,       // x: -1..1 across ribbon half-width, y: 0..1 along string
  @location(1) @interpolate(flat) id: u32,
  @location(2) energy: f32,
  @location(3) pulse: f32,
  @location(4) ribbonPx: f32,
}

fn evalStringX(s: StringGpu, t: f32) -> f32 {
  let env = sin(t * 3.14159265);
  let p = clamp(s.pluckY, 0.08, 0.92);
  let h1 = sin(t * 3.14159265) * sin(p * 3.14159265);
  let h2 = sin(t * 6.28318530) * sin(p * 6.28318530) * 0.44 * cos(s.phase * 1.97 + 0.4);
  let h3 = sin(t * 9.42477796) * sin(p * 9.42477796) * 0.22 * cos(s.phase * 3.03 + 1.1);

  let highDecay = exp(-s.sincePluck * 2.5);
  let vib = s.disp * (h1 + (h2 + h3) * highDecay);

  let waveSpeed = 2.65;
  let dUp = abs((t - p) - s.sincePluck * waveSpeed);
  let dDn = abs((p - t) - s.sincePluck * waveSpeed);
  let crest = (exp(-dUp * dUp * 120.0) + exp(-dDn * dDn * 120.0)) * exp(-s.sincePluck * 3.9) * min(s.energy, 1.3) * 0.011;

  // Pinch-bend bowstring tent curve
  let by = clamp(s.bendY, 0.05, 0.95);
  let tent = select((1.0 - t) / max(1.0 - by, 0.05), t / max(by, 0.05), t < by);
  let smoothTent = pow(clamp(tent, 0.0, 1.0), 1.16);
  let bend = s.bendX * smoothTent * s.bendAmount;

  return s.xNorm + (vib + crest * sign(s.disp + 1e-5)) * env + bend;
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let s = strings[ii];
  let segs = max(su.segments, 8u);
  let segIdx = vi / 6u;
  let cornerIdx = vi % 6u;

  var quadU = array<f32, 6>(-1.0, 1.0, -1.0, -1.0, 1.0, 1.0);
  var quadV = array<f32, 6>(0.0, 0.0, 1.0, 1.0, 0.0, 1.0);

  let u = quadU[cornerIdx];
  let vLocal = quadV[cornerIdx];
  let t0 = f32(segIdx) / f32(segs);
  let t1 = f32(segIdx + 1u) / f32(segs);
  let t = mix(t0, t1, vLocal);

  let xNow = evalStringX(s, t);
  let xPrev = evalStringX(s, max(t - 0.015, 0.0));
  let xNext = evalStringX(s, min(t + 0.015, 1.0));
  let yNow = mix(su.topY, su.bottomY, t);

  let dyPx = (su.bottomY - su.topY) * 0.03 * frame.res.y;
  let dxPx = (xNext - xPrev) * frame.res.x;
  let tang = normalize(vec2f(dxPx, dyPx));
  let normalPx = vec2f(-tang.y, tang.x);

  let isRoot = (s.flags & 1u) != 0u;
  let isBass = (s.flags & 4u) != 0u;
  let scaleH = frame.res.y / 900.0;
  let eVis = 1.0 - exp(-s.energy * 1.15);

  // Generous ribbon width paired with smooth edge window = ZERO visible quad borders!
  let baseHalf = select(26.0, 32.0, isRoot || isBass) * scaleH;
  let halfWidthPx = baseHalf + (eVis * 34.0 + min(s.flash, 1.2) * 24.0 + s.bendAmount * 14.0) * scaleH;

  let centerPx = vec2f(xNow * frame.res.x, yNow * frame.res.y);
  let pPx = centerPx + normalPx * (u * halfWidthPx);
  let ndc = vec2f(pPx.x / frame.res.x * 2.0 - 1.0, 1.0 - pPx.y / frame.res.y * 2.0);

  let speed = 2.25;
  let d1 = abs(abs(t - s.pluckY) - s.sincePluck * speed);
  let pulse = exp(-d1 * d1 * 75.0) * exp(-s.sincePluck * 2.2) * (0.35 + eVis * 1.2);

  var o: VOut;
  o.pos = vec4f(ndc, 0.0, 1.0);
  o.uv = vec2f(u, t);
  o.id = ii;
  o.energy = eVis;
  o.pulse = pulse;
  o.ribbonPx = halfWidthPx;
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let s = strings[i.id];
  let absU = abs(i.uv.x);
  if (absU >= 1.0) { discard; }
  // Smooth radial window guarantees zero visible ribbon border anywhere!
  let edgeFade = pow(1.0 - absU, 2.0);
  let distPx = absU * i.ribbonPx;
  let t = i.uv.y;

  let isRoot = (s.flags & 1u) != 0u;
  let isFifth = (s.flags & 2u) != 0u;
  let isBass = (s.flags & 4u) != 0u;
  let isHover = (s.flags & 8u) != 0u;
  let scaleH = frame.res.y / 900.0;
  let flash = min(s.flash, 1.25);

  // Bass strings are slightly richer/thicker; treble strings are fine diamond silk
  let pitchTaper = mix(1.22, 0.85, clamp(s.xNorm, 0.0, 1.0));
  let baseCore = select(1.15, 1.75, isRoot || isBass) * pitchTaper;
  let coreWidth = (baseCore + i.energy * 1.15 + i.pulse * 1.3 + s.bendAmount * 0.9) * scaleH;
  let core = exp(-pow(distPx / max(coreWidth, 0.45), 2.0));

  let sheathWidth = (3.8 + i.energy * 6.5 + flash * 7.5) * scaleH;
  let sheath = exp(-distPx / max(sheathWidth, 0.8)) * edgeFade;

  let outerHalo = exp(-distPx / max((10.5 + i.energy * 13.0) * scaleH, 1.0)) * edgeFade * (0.10 + i.energy * 0.24 + flash * 0.20);

  // Subtle chromatic dispersion along vibrating filament edges
  let vibEdge = smoothstep(0.12, 0.78, i.energy + s.bendAmount * 0.65);
  let shiftPx = (1.5 + i.energy * 3.2) * scaleH;
  let cR = exp(-pow((distPx - shiftPx) / max(coreWidth * 1.4, 0.7), 2.0));
  let cB = exp(-pow((distPx + shiftPx) / max(coreWidth * 1.4, 0.7), 2.0));
  let chroma = vec3f(cR, core * 0.35, cB) * vibEdge * 0.38 * edgeFade;

  // Crystalline bridge anchor gems at top (t=0) and bottom (t=1)
  let stringH = (su.bottomY - su.topY) * frame.res.y;
  let endDist = min(t, 1.0 - t) * stringH;
  let anchor = exp(-(endDist * endDist + distPx * distPx) / max(22.0 * scaleH * scaleH, 4.0));

  // Subtle octave node jewel at t = 0.5
  let midDist = abs(t - 0.5) * stringH;
  let midJewel = exp(-(midDist * midDist + distPx * distPx) / max(15.0 * scaleH * scaleH, 3.0))
               * (select(0.15, 0.42, isRoot || isFifth) + i.energy * 0.65);

  // Pluck-point incandescent starburst & pinch-bend diamond
  let pluckDist = abs(t - s.pluckY) * stringH;
  let pluckStar = exp(-(pluckDist * pluckDist * 0.09 + distPx * distPx * 0.16) / max(scaleH * scaleH, 0.5)) * flash * 1.45 * edgeFade;

  let bendDist = abs(t - s.bendY) * stringH;
  let bendSpark = exp(-(bendDist * bendDist + distPx * distPx) / max(52.0 * scaleH * scaleH, 8.0)) * s.bendAmount * 1.45;

  let restBright = select(0.55, 0.88, isRoot) + select(0.0, 0.22, isHover);
  let totalBright = restBright + i.energy * 1.55 + flash * 1.7 + i.pulse * 1.45 + s.bendAmount * 1.05;

  let baseCol = s.color;
  let hotCore = mix(baseCol, vec3f(1.0, 0.98, 0.95), clamp(0.38 + i.energy * 0.36 + flash * 0.30 + i.pulse * 0.28, 0.0, 0.88));

  var rgb = hotCore * core * totalBright
          + baseCol * (sheath * (0.36 + i.energy * 0.62 + i.pulse * 0.55) + outerHalo)
          + chroma * (0.65 + baseCol)
          + mix(baseCol, vec3f(1.0, 0.97, 0.90), 0.62) * (anchor * (0.95 + i.energy * 0.7) + midJewel + pluckStar + bendSpark);

  let endClip = smoothstep(0.0, 0.008, t) * smoothstep(1.0, 0.992, t);
  rgb *= max(endClip, anchor);

  if (dot(rgb, vec3f(1.0)) < 0.002) { discard; }
  return vec4f(rgb, 0.0);
}
