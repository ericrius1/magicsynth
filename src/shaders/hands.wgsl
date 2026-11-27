// Celestial Hand Constellations, Fingertip Halos, Pinch Beams & Floating Chime Orbs (HDR additive/premultiplied)
// Smooth circular radial window guarantees zero visible square quad borders around orbs or halos!
#include "weft/frame"

struct FxPrim {
  a: vec2f,       // center (or line start) in pixel space
  b: vec2f,       // half-size (r, thickness) or line end in pixel space
  color: vec4f,   // linear HDR rgb, w = alpha / intensity
  extra: vec4f,   // x = energy, y = phase/time, z = glowRadiusPx, w = param
  kind: u32,
  flags: u32,
  pad0: u32,
  pad1: u32,
}

@group(1) @binding(0) var<storage, read> fxPrims: array<FxPrim>;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) @interpolate(flat) id: u32,
  @location(2) halfLen: f32,
  @location(3) maxR: f32,
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let p = fxPrims[ii];
  let c = corners[vi];
  var o: VOut;
  o.id = ii;

  if (p.kind == 0u) {
    let d = p.b - p.a;
    let len = length(d);
    let dir = select(vec2f(1.0, 0.0), d / max(len, 1e-4), len > 1e-3);
    let perp = vec2f(-dir.y, dir.x);
    let pad = p.extra.z * 2.6 + p.extra.w + 6.0;
    let halfL = len * 0.5;
    let local = vec2f(c.x * (halfL + pad), c.y * pad);
    let px = (p.a + p.b) * 0.5 + dir * local.x + perp * local.y;
    o.pos = vec4f(px.x / frame.res.x * 2.0 - 1.0, 1.0 - px.y / frame.res.y * 2.0, 0.0, 1.0);
    o.local = local;
    o.halfLen = halfL;
    o.maxR = pad;
    return o;
  }

  let r = p.b.x + p.extra.z * 2.8 + 10.0;
  let local = c * r;
  let px = p.a + local;
  o.pos = vec4f(px.x / frame.res.x * 2.0 - 1.0, 1.0 - px.y / frame.res.y * 2.0, 0.0, 1.0);
  o.local = local;
  o.halfLen = 0.0;
  o.maxR = r;
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let p = fxPrims[i.id];
  let t = frame.time;

  if (p.kind == 0u) {
    let q = vec2f(max(abs(i.local.x) - i.halfLen, 0.0), i.local.y);
    var d = length(q);
    let edgeFade = smoothstep(i.maxR, i.maxR * 0.25, d);
    if (edgeFade <= 0.001) { discard; }
    if (p.flags == 1u) {
      let wave = sin(i.local.x * 0.14 - t * 26.0) * 2.6 * p.extra.x;
      d = length(vec2f(q.x, i.local.y - wave));
    }
    let w = max(p.extra.w, 1.0);
    let core = exp(-pow(d / w, 2.0));
    let halo = exp(-d / max(p.extra.z, 2.0)) * 0.48 * edgeFade;
    let along = 1.0 - 0.22 * pow(clamp(abs(i.local.x) / max(i.halfLen, 1.0), 0.0, 1.0), 2.0);
    let hot = mix(p.color.rgb, vec3f(1.0, 0.98, 0.96), core * 0.65);
    let rgb = hot * (core * 1.4 + halo) * p.color.a * along;
    if (dot(rgb, vec3f(1.0)) < 0.002) { discard; }
    return vec4f(rgb, 0.0);
  }

  let r = length(i.local);
  if (r >= i.maxR) { discard; }
  let rad = max(p.b.x, 1.0);
  let quadFade = pow(clamp(1.0 - r / i.maxR, 0.0, 1.0), 1.8);

  if (p.kind == 1u) {
    // Fingertip glowing energy ring + jewel center
    let thick = max(p.b.y, 1.5);
    let ringD = abs(r - rad);
    let ring = exp(-pow(ringD / thick, 2.0));
    let dotCore = exp(-pow(r / max(rad * 0.34, 1.8), 2.0));
    let halo = exp(-r / max(rad + p.extra.z * 0.65, 4.0)) * 0.32 * quadFade;
    let bright = (ring * (1.2 + p.extra.x * 1.2) + dotCore * (1.1 + p.extra.x * 1.4) + halo) * p.color.a;
    let rgb = mix(p.color.rgb, vec3f(1.0, 0.99, 0.96), (dotCore + ring * 0.5) * 0.58) * bright;
    if (dot(rgb, vec3f(1.0)) < 0.002) { discard; }
    return vec4f(rgb, 0.0);
  }

  if (p.kind == 2u) {
    // Celestial Chime Orb: luminous liquid-crystal harmonic sphere with seamless radial aura!
    let rn = r / rad;
    let outside = max(r - rad, 0.0);
    let eVis = 1.0 - exp(-p.extra.x * 1.2);
    let outerAura = exp(-outside / max(p.extra.z * 0.8, 4.0)) * quadFade * (0.28 + eVis * 0.72);

    var rgb = p.color.rgb * outerAura;
    var alpha = 0.0;

    if (rn < 1.05) {
      let edgeAA = smoothstep(1.05, 0.93, rn);
      let z = sqrt(max(1.0 - min(rn * rn, 1.0), 0.0));
      let fresnel = pow(1.0 - z, 2.1);
      let ang = atan2(i.local.y, i.local.x);
      let swirl = 0.5 + 0.5 * sin(ang * 3.0 + rn * 4.5 - t * 2.0 + p.extra.y);
      let specPos = i.local / rad - vec2f(-0.30, -0.32);
      let spec = exp(-dot(specPos, specPos) * 15.0);

      // Deep jewel-glass interior so crisp chord typography reads clearly on top!
      let glassBody = p.color.rgb * (0.18 + swirl * 0.22 + eVis * 0.68)
                    + mix(p.color.rgb, vec3f(1.0, 0.98, 0.95), 0.65) * (fresnel * (0.95 + eVis * 0.95) + spec * 1.25);
      let rim = exp(-pow((r - rad * 0.96) / 1.7, 2.0)) * (0.82 + eVis * 1.2);
      rgb += (glassBody + mix(p.color.rgb, vec3f(1.0), 0.72) * rim) * edgeAA;
      alpha = edgeAA * 0.62;
    }

    rgb *= p.color.a;
    if (dot(rgb, vec3f(1.0)) < 0.002 && alpha < 0.002) { discard; }
    return vec4f(rgb, alpha * p.color.a);
  }

  if (p.kind == 3u) {
    // Expanding harmonic shockwave ring
    let thick = max(p.b.y, 1.4);
    let d = abs(r - rad);
    let ring = exp(-pow(d / thick, 2.0)) * quadFade;
    let soft = exp(-d / max(thick * 2.8, 3.0)) * 0.28 * quadFade;
    let rgb = mix(p.color.rgb, vec3f(1.0, 0.99, 0.97), ring * 0.45) * (ring + soft) * p.color.a;
    if (dot(rgb, vec3f(1.0)) < 0.002) { discard; }
    return vec4f(rgb, 0.0);
  }

  // kind == 4u: Palm Harmonic Mandala Aura
  let ang = atan2(i.local.y, i.local.x);
  let petals = 0.65 + 0.35 * sin(ang * 6.0 + t * 2.4 * (0.4 + p.extra.x));
  let ring1 = exp(-pow((r - rad * (0.65 + 0.08 * petals)) / 2.2, 2.0)) * quadFade;
  let ring2 = exp(-pow((r - rad * 0.98) / 1.8, 2.0)) * 0.68 * quadFade;
  let core = exp(-r / max(rad * 0.62, 4.0)) * 0.25 * quadFade;
  let rgb = p.color.rgb * (ring1 * 1.05 + ring2 + core) * p.color.a * (0.4 + p.extra.x * 0.95);
  if (dot(rgb, vec3f(1.0)) < 0.002) { discard; }
  return vec4f(rgb, 0.0);
}
