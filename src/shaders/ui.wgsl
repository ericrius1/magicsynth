// Pure-GPU Liquid Glass Shader UI (ZERO HTML elements!)
// Renders frosted glass panels (sampling blurred HDR backdrop for real-time refraction & glow),
// iridescent Fresnel rims, glowing active pills, circular key gems, sliders, meters, and crisp Retina GPU typography.
#include "weft/frame"
#include "weft/output"

// kind:
//   0 = Liquid Glass panel / button pill (samples backdrop blur + specular rim + subtle inner shadow)
//   1 = Circular glass gem / key wheel node / dot
//   2 = Slider track + glowing fill bar (extra.x = fill 0..1, extra.y = hover)
//   3 = Crisp Retina GPU Font Atlas glyph
//   4 = Ring / radial progress / audio halo
struct UiPrim {
  pos: vec2f,     // center in CSS pixels (y down)
  half: vec2f,    // half extents in CSS pixels
  color: vec4f,   // linear rgb (tint / text color), a = opacity
  border: vec4f,  // linear rgb border/glow tint, w = active/hover glow (0..1)
  uv: vec4f,      // glyph atlas UV rect (u0, v0, u1, v1)
  extra: vec4f,   // x = radius (or slider fill), y = borderWidth/thickness, z = glassStrength, w = shadowPx
  kind: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
}

struct UiView {
  cssSize: vec2f,
  dpr: f32,
  time: f32,
}

@group(1) @binding(0) var<uniform> uvInfo: UiView;
@group(1) @binding(1) var<storage, read> uiPrims: array<UiPrim>;
@group(1) @binding(2) var fontTex: texture_2d<f32>;
@group(1) @binding(3) var blurBg: texture_2d<f32>;

override P3: bool = false;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,    // CSS pixels from center
  @location(1) screenUV: vec2f, // 0..1 screen UV for real-time frosted glass sampling
  @location(2) glyphUV: vec2f,
  @location(3) @interpolate(flat) id: u32,
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let p = uiPrims[ii];
  let c = corners[vi];
  let margin = select(p.extra.w + 4.0, 0.5, p.kind == 3u);
  let ext = p.half + vec2f(margin);
  let local = c * ext;
  let cssPx = p.pos + local;
  let sUV = cssPx / max(uvInfo.cssSize, vec2f(1.0));

  var o: VOut;
  o.pos = vec4f(sUV.x * 2.0 - 1.0, 1.0 - sUV.y * 2.0, 0.0, 1.0);
  o.local = local;
  o.screenUV = sUV;
  o.glyphUV = mix(p.uv.xy, p.uv.zw, c * 0.5 + 0.5);
  o.id = ii;
  return o;
}

fn sdRoundRect(p: vec2f, b: vec2f, r: f32) -> f32 {
  let cr = min(r, min(b.x, b.y));
  let q = abs(p) - b + vec2f(cr);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - cr;
}

fn tonemapGlass(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0.0));
  return x / (vec3f(1.0) + x);
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let p = uiPrims[i.id];
  // Compute SDFs unconditionally before any branch so fwidth stays in uniform control flow
  let cornerRad = select(p.extra.x, p.half.y, p.kind == 2u);
  let dRect = sdRoundRect(i.local, p.half, cornerRad);
  let dCircle = length(i.local) - p.half.x;
  let dRing = abs(length(i.local) - p.half.x + p.extra.y * 0.5) - p.extra.y * 0.5;
  var d = dRect;
  d = select(d, dCircle, p.kind == 1u);
  d = select(d, dRing, p.kind == 4u);
  let aa = max(fwidth(d), 0.5 / max(uvInfo.dpr, 1.0));

  // Sample font & frosted backdrop unconditionally (uniform control flow)
  let glyphA = textureSampleLevel(fontTex, samp_linear, i.glyphUV, 0.0).a;
  let blurSample = textureSampleLevel(blurBg, samp_linear, clamp(i.screenUV, vec2f(0.002), vec2f(0.998)), 0.0).rgb;

  // Kind 3: Crisp Retina GPU Font Glyph
  if (p.kind == 3u) {
    let a = glyphA * p.color.a;
    if (a <= 0.004) { discard; }
    let encoded = canvasEncode(p.color.rgb, P3);
    return vec4f(encoded * a, a);
  }

  // Kind 4: Glowing Ring / Radial Progress
  if (p.kind == 4u) {
    let body = clamp(0.5 - d / aa, 0.0, 1.0);
    let halo = exp(-max(d, 0.0) * 0.35) * p.border.w * 0.55;
    let a = clamp(max(body, halo) * p.color.a, 0.0, 1.0);
    if (a <= 0.003) { discard; }
    let rgb = mix(p.color.rgb, p.border.rgb, 0.35);
    let encoded = canvasEncode(rgb, P3);
    return vec4f(encoded * a, a);
  }

  // Kind 2: Frosted Slider Track + Luminous Fill Bar
  if (p.kind == 2u) {
    let trackMask = clamp(0.5 - dRect / aa, 0.0, 1.0);
    if (trackMask <= 0.003) { discard; }
    let fillT = clamp((i.local.x + p.half.x) / max(p.half.x * 2.0, 1.0), 0.0, 1.0);
    let filled = smoothstep(p.extra.x + 0.02, p.extra.x - 0.02, fillT);
    let bgCol = p.color.rgb * 0.35 + tonemapGlass(blurSample) * 0.25;
    let barCol = mix(p.border.rgb * 0.85, p.border.rgb * 1.45 + vec3f(0.2), fillT);
    var rgb = mix(bgCol, barCol, filled);
    // Crisp glowing thumb bead at fill position
    let thumbX = mix(-p.half.x + p.half.y, p.half.x - p.half.y, p.extra.x);
    let thumbD = length(i.local - vec2f(thumbX, 0.0)) - (p.half.y * 0.82);
    let thumb = clamp(0.5 - thumbD / aa, 0.0, 1.0);
    rgb = mix(rgb, vec3f(1.0, 0.99, 0.97), thumb);
    let a = trackMask * p.color.a;
    let encoded = canvasEncode(rgb, P3);
    return vec4f(encoded * a, a);
  }

  // Kind 0 & 1: Liquid Glass Pill / Panel / Circular Key Gem
  let body = clamp(0.5 - d / aa, 0.0, 1.0);
  let shadowSpread = max(p.extra.w, 1.0);
  let outerWindow = smoothstep(p.extra.w + 3.0, p.extra.w * 0.12, max(d, 0.0));
  // Soft elevation shadow + active outer luminescence (dissolves cleanly to 0 before quad edge)
  let dropShadow = exp(-max(d, 0.0) / (shadowSpread * 0.40)) * outerWindow * (1.0 - body);
  let glowAura = exp(-max(d, 0.0) / max(shadowSpread * 0.52, 2.0)) * outerWindow * p.border.w * 0.46 * (1.0 - body);

  let aBody = body * p.color.a;
  let aShadow = dropShadow * 0.42 * p.color.a * step(2.0, p.extra.w);
  let aTotal = clamp(aBody + aShadow + glowAura, 0.0, 1.0);
  if (aTotal <= 0.003) { discard; }

  // Normalized coords inside widget (-1..1) for glass specular lighting
  let nUV = i.local / max(p.half, vec2f(1.0));
  let topSpec = smoothstep(0.4, -1.0, nUV.y) * 0.16;
  let bottomBounce = smoothstep(-0.2, 1.0, nUV.y) * 0.08 * p.border.w;

  // Frosted refraction tint from the live blurred HDR scene underneath!
  let refracted = tonemapGlass(blurSample * 1.15) * p.extra.z;
  var glass = mix(p.color.rgb, p.color.rgb * 0.65 + refracted * 0.85, clamp(p.extra.z, 0.0, 1.0));
  glass += vec3f(topSpec) + p.border.rgb * (bottomBounce + p.border.w * 0.18);

  // Subtle internal radial sheen on active pills
  let centerSheen = exp(-dot(nUV, nUV) * 1.6) * p.border.w * 0.24;
  glass += p.border.rgb * centerSheen;

  // Iridescent Liquid Glass rim hairline along inner border
  let bw = max(p.extra.y, 1.0);
  let rimBand = smoothstep(bw + aa, bw * 0.25, abs(d + bw * 0.45)) * body;
  let rimAngle = 0.55 + 0.45 * smoothstep(0.6, -0.8, nUV.y + nUV.x * 0.25);
  let rimColor = mix(p.border.rgb, vec3f(0.95, 0.98, 1.0), 0.35 + rimAngle * 0.35);
  glass = mix(glass, rimColor * (0.9 + p.border.w * 0.75), rimBand * (0.38 + p.border.w * 0.52));

  // Combine body over shadow + outer luminous halo
  let outLin = glass * aBody + p.border.rgb * glowAura;
  let encoded = canvasEncode(outLin / max(aTotal, 1e-4), P3);
  return vec4f(encoded * aTotal, aTotal);
}
