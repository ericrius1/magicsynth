// Final HDR Scene + Bloom Composite (Vivid Jewel Tone Map + Liquid Retina XDR HDR Peak + Display P3)
#include "weft/frame"
#include "weft/fullscreen"
#include "weft/output"

struct PostUniforms {
  exposure: f32,
  bloomAmount: f32,
  vignette: f32,
  saturation: f32,
  audioPulse: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}

@group(1) @binding(0) var<uniform> post: PostUniforms;
@group(1) @binding(1) var hdrTex: texture_2d<f32>;
@group(1) @binding(2) var bloomTex: texture_2d<f32>;

override HDR: bool = false;
override P3: bool = false;
const PEAK = 3.2;

fn hash21(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// Vivid jewel tone map: keeps saturated colors lush as they brighten, gently lifting cores toward incandescent white
fn vividMap(c: vec3f) -> vec3f {
  let m = max(max(c.r, c.g), max(c.b, 1e-6));
  let mt = m * (1.0 + m / 8.0) / (1.0 + m);
  var d = c * (mt / m);
  d = mix(d, vec3f(min(mt, 1.0)), smoothstep(1.35, 5.5, m) * 0.42);
  return clamp(d, vec3f(0.0), vec3f(1.0));
}

@fragment fn fs(i: FullscreenOut) -> @location(0) vec4f {
  let uv = i.uv;
  let base = textureSampleLevel(hdrTex, samp_linear, uv, 0.0).rgb;
  let bloom = textureSampleLevel(bloomTex, samp_linear, uv, 0.0).rgb;

  var c = (base + bloom * post.bloomAmount) * post.exposure;

  // Vivid linear-to-display mapping with extended HDR headroom on Liquid Retina XDR
  var m = vividMap(c);
  if (HDR) {
    let over = max(c - vec3f(1.15), vec3f(0.0));
    m += (PEAK - 1.0) * over / (over + vec3f(PEAK - 1.0));
  }

  // Subtle saturation lift
  let lum = dot(m, vec3f(0.2126, 0.7152, 0.0722));
  m = max(mix(vec3f(lum), m, post.saturation), vec3f(0.0));

  // Gentle cinema vignette framing the instrument sanctuary
  let q = uv - 0.5;
  m *= 1.0 - post.vignette * smoothstep(0.24, 0.88, dot(q, q) * 2.1);

  // Subtle 8-bit/10-bit anti-banding dither in dark space
  let dither = (hash21(i.pos.xy + fract(frame.time) * 19.3) - 0.5) / 255.0;
  let encoded = canvasEncode(m, P3) + dither;
  return vec4f(encoded, 1.0);
}
