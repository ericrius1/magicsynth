// Cosmic Sound Sanctuary Backdrop + Velvet Aurora Caustics + Bioluminescent Webcam Aura
#include "weft/frame"
#include "weft/fullscreen"

struct BackdropUniforms {
  deepColor: vec4f,      // rgb = sanctuary base, w = camMode (0=off, 1=aura, 2=mirror)
  primaryColor: vec4f,   // rgb = key primary, w = camReady (0 or 1)
  secondaryColor: vec4f, // rgb = key secondary, w = audioLevel (0..1)
  accentColor: vec4f,    // rgb = warm accent, w = camAspect
  fieldDims: vec2f,      // (256, 160)
  stringCount: f32,
  palmGlow: f32,         // 0..1 harmonic pad glow
  hand0: vec4f,          // xy = palm UV, z = openness, w = active
  hand1: vec4f,          // xy = palm UV, z = openness, w = active
}

@group(1) @binding(0) var<uniform> bg: BackdropUniforms;
@group(1) @binding(1) var<storage, read> fieldBuf: array<vec4f>;
@group(1) @binding(2) var camTex: texture_2d<f32>;

fn hash21(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn noise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2f(1.0, 0.0)), u.x),
    mix(hash21(i + vec2f(0.0, 1.0)), hash21(i + vec2f(1.0, 1.0)), u.x),
    u.y
  );
}

fn fbm(p0: vec2f) -> f32 {
  var p = p0;
  var s = 0.0;
  var a = 0.5;
  let m = mat2x2f(0.8, 0.6, -0.6, 0.8);
  for (var k = 0; k < 4; k = k + 1) {
    s += a * noise2(p);
    p = m * p * 2.03 + vec2f(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}

fn sampleField(uv: vec2f) -> vec4f {
  let dims = bg.fieldDims;
  let fc = clamp(uv * dims - 0.5, vec2f(0.0), dims - vec2f(1.001));
  let i0 = vec2i(fc);
  let i1 = min(i0 + vec2i(1, 1), vec2i(dims) - vec2i(1, 1));
  let f = fract(fc);
  let w = i32(dims.x);
  let a = fieldBuf[u32(i0.y * w + i0.x)];
  let b = fieldBuf[u32(i0.y * w + i1.x)];
  let c = fieldBuf[u32(i1.y * w + i0.x)];
  let d = fieldBuf[u32(i1.y * w + i1.x)];
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn coverCamUV(uv: vec2f, screenAspect: f32, camAspect: f32) -> vec2f {
  var p = vec2f(1.0 - uv.x, uv.y) - 0.5;
  if (screenAspect > camAspect) {
    p.y *= camAspect / max(screenAspect, 1e-4);
  } else {
    p.x *= screenAspect / max(camAspect, 1e-4);
  }
  return p + 0.5;
}

fn srgbToLin(c: vec3f) -> vec3f {
  return pow(max(c, vec3f(0.0)), vec3f(2.2));
}

@fragment fn fs(i: FullscreenOut) -> @location(0) vec4f {
  let uv = i.uv;
  let t = frame.time;
  let centered = (uv - 0.5) * vec2f(frame.aspect, 1.0);
  let radial = length(centered);

  // 1. Deep velvet obsidian-cosmos sanctuary so glowing jewel strings pop with drama!
  let warp = vec2f(
    fbm(centered * 1.35 + vec2f(t * 0.038, -t * 0.024)),
    fbm(centered * 1.35 + vec2f(-t * 0.03 + 4.1, t * 0.034 + 2.3))
  );
  let neb = fbm(centered * 1.9 + warp * 1.15 + vec2f(0.0, t * 0.018));
  let neb2 = fbm(centered * 3.1 - warp * 0.85 - vec2f(t * 0.025, 0.0));

  var col = bg.deepColor.rgb * (0.28 + 0.45 * (1.0 - smoothstep(0.0, 1.08, radial)));
  let auroraWave = smoothstep(0.36, 0.86, neb) * (0.25 + 0.25 * sin(uv.x * 3.8 + t * 0.22 + warp.y * 2.5));
  col += mix(bg.primaryColor.rgb, bg.secondaryColor.rgb, neb2) * auroraWave * (0.14 + bg.secondaryColor.w * 0.16 + bg.palmGlow * 0.16);

  // Subtle celestial crown halo arching behind the 5 Chime Orbs
  let crown = exp(-length((uv - vec2f(0.5, 0.11)) * vec2f(frame.aspect * 0.48, 2.2)) * 2.5);
  col += mix(bg.secondaryColor.rgb, bg.accentColor.rgb, 0.45) * crown * (0.09 + bg.palmGlow * 0.12);

  // 2. Delicate multi-scale cosmic starfield
  let starGrid = floor(uv * vec2f(150.0 * frame.aspect, 150.0));
  let starHash = hash21(starGrid);
  if (starHash > 0.9925) {
    let cellUV = fract(uv * vec2f(150.0 * frame.aspect, 150.0)) - 0.5;
    let twinkle = 0.45 + 0.55 * sin(t * (1.5 + starHash * 3.5) + starHash * 60.0);
    let starMask = exp(-dot(cellUV, cellUV) * 46.0) * twinkle;
    col += mix(vec3f(0.85, 0.92, 1.0), bg.accentColor.rgb, fract(starHash * 73.1)) * starMask * 0.42;
  }

  // 3. Delicate harp bridge filaments (top and bottom resonant rails)
  let topBarY = 0.215;
  let botBarY = 0.862;
  let topRail = exp(-abs(uv.y - topBarY) * 420.0);
  let botRail = exp(-abs(uv.y - botBarY) * 420.0);
  let railMask = smoothstep(0.05, 0.11, uv.x) * smoothstep(0.95, 0.89, uv.x);
  let railCol = mix(bg.primaryColor.rgb, bg.accentColor.rgb, 0.45);
  col += railCol * (topRail + botRail) * railMask * (0.18 + bg.secondaryColor.w * 0.18);

  // Subtle harmonic midpoint horizon silk (octave line at y = 0.538)
  let midLine = exp(-abs(uv.y - 0.538) * 520.0) * railMask;
  col += bg.secondaryColor.rgb * midLine * (0.045 + bg.secondaryColor.w * 0.06);

  // 4. GPU 2D Wave & Silk Aurora Resonance Field (subtle luminous caustics, never muddy)
  let eps = 1.0 / bg.fieldDims;
  let fC = sampleField(uv);
  let fR = sampleField(uv + vec2f(eps.x, 0.0));
  let fU = sampleField(uv + vec2f(0.0, eps.y));
  let grad = vec2f(fR.x - fC.x, fU.x - fC.x);
  let slope = length(grad);
  let caustic = pow(clamp(slope * 2.4, 0.0, 1.0), 1.65);
  let mist = 1.0 - exp(-fC.z * 0.75);
  let fieldTint = mix(bg.primaryColor.rgb, bg.accentColor.rgb, clamp(fC.w, 0.0, 1.0));
  let fieldTint2 = mix(fieldTint, bg.secondaryColor.rgb, 0.38 + 0.28 * sin(fC.x * 3.0 + t * 0.7));
  col += fieldTint2 * (mist * 0.16 + caustic * 0.24);

  // 5. Bioluminescent Webcam Aura / Cinema Mirror (woven directly into the shader world!)
  let camMode = bg.deepColor.w;
  let camReady = bg.primaryColor.w;
  if (camReady > 0.5 && camMode > 0.5) {
    let cuv = coverCamUV(uv, frame.aspect, bg.accentColor.w);
    let inBounds = step(0.0, cuv.x) * step(cuv.x, 1.0) * step(0.0, cuv.y) * step(cuv.y, 1.0);
    let refractUV = clamp(cuv + grad * 0.015, vec2f(0.002), vec2f(0.998));
    let camRaw = textureSampleLevel(camTex, samp_linear, refractUV, 0.0).rgb;
    let camLin = srgbToLin(camRaw);
    let lum = dot(camLin, vec3f(0.2126, 0.7152, 0.0722));
    let vig = 1.0 - smoothstep(0.28, 0.90, length((uv - vec2f(0.5, 0.54)) * vec2f(1.15, 1.05)));

    if (camMode < 1.5) {
      // AURA MODE: dreamy bioluminescent contour silhouette
      let dx = vec2f(1.0 / 480.0, 0.0);
      let dy = vec2f(0.0, 1.0 / 320.0);
      let lL = dot(textureSampleLevel(camTex, samp_linear, refractUV - dx, 0.0).rgb, vec3f(0.3, 0.6, 0.1));
      let lR = dot(textureSampleLevel(camTex, samp_linear, refractUV + dx, 0.0).rgb, vec3f(0.3, 0.6, 0.1));
      let lD = dot(textureSampleLevel(camTex, samp_linear, refractUV - dy, 0.0).rgb, vec3f(0.3, 0.6, 0.1));
      let lU = dot(textureSampleLevel(camTex, samp_linear, refractUV + dy, 0.0).rgb, vec3f(0.3, 0.6, 0.1));
      let edge = smoothstep(0.05, 0.28, length(vec2f(lR - lL, lU - lD)));

      let presenceTint = mix(bg.deepColor.rgb * 1.4, bg.secondaryColor.rgb, 0.42);
      let silhouette = mix(camLin * 0.26, presenceTint * (0.22 + lum * 0.85), 0.75);
      let edgeColor = mix(bg.primaryColor.rgb, bg.accentColor.rgb, 0.45 + 0.45 * sin(uv.x * 4.5 - t * 0.75 + edge * 2.5));
      col += (silhouette * 0.36 + edgeColor * edge * (0.58 + bg.secondaryColor.w * 0.45)) * vig * inBounds;
    } else {
      // MIRROR MODE: atmospheric color-graded cinema reflection
      let graded = mix(vec3f(lum), camLin, 0.74) * mix(vec3f(0.84, 0.90, 1.04), bg.primaryColor.rgb + 0.68, 0.22);
      col = mix(col, graded * 0.56 + col * 0.55, 0.66 * vig * inBounds);
    }
  }

  // 6. Subtle palm warmth halos in the background nebula
  if (bg.hand0.w > 0.5) {
    let d0 = length((uv - bg.hand0.xy) * vec2f(frame.aspect, 1.0));
    let glow0 = exp(-d0 * d0 * (28.0 - bg.hand0.z * 14.0)) * (0.14 + bg.hand0.z * 0.22);
    col += mix(bg.primaryColor.rgb, bg.accentColor.rgb, 0.4) * glow0;
  }
  if (bg.hand1.w > 0.5) {
    let d1 = length((uv - bg.hand1.xy) * vec2f(frame.aspect, 1.0));
    let glow1 = exp(-d1 * d1 * (28.0 - bg.hand1.z * 14.0)) * (0.14 + bg.hand1.z * 0.22);
    col += mix(bg.secondaryColor.rgb, bg.accentColor.rgb, 0.45) * glow1;
  }

  return vec4f(max(col, vec3f(0.0)), 1.0);
}
