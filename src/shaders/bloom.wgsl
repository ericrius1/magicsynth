// 5-Level Energy-Conserving HDR Bloom (CoD:AW 13-tap Karis downsample + 9-tap tent upsample)
#include "weft/frame"
#include "weft/fullscreen"

struct BloomUniforms {
  first: f32,
  threshold: f32,
  weight: f32,
  pad: f32,
}

@group(1) @binding(0) var<uniform> bu: BloomUniforms;
@group(1) @binding(1) var src: texture_2d<f32>;

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn karis(c: vec3f) -> f32 {
  return 1.0 / (1.0 + luma(c) * 0.25);
}

@fragment fn fs_down(i: FullscreenOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src, 0));
  let uv = i.uv;
  let a = textureSampleLevel(src, samp_linear, uv + t * vec2f(-2.0, -2.0), 0.0).rgb;
  let b = textureSampleLevel(src, samp_linear, uv + t * vec2f( 0.0, -2.0), 0.0).rgb;
  let c = textureSampleLevel(src, samp_linear, uv + t * vec2f( 2.0, -2.0), 0.0).rgb;
  let d = textureSampleLevel(src, samp_linear, uv + t * vec2f(-2.0,  0.0), 0.0).rgb;
  let e = textureSampleLevel(src, samp_linear, uv, 0.0).rgb;
  let f = textureSampleLevel(src, samp_linear, uv + t * vec2f( 2.0,  0.0), 0.0).rgb;
  let g = textureSampleLevel(src, samp_linear, uv + t * vec2f(-2.0,  2.0), 0.0).rgb;
  let h = textureSampleLevel(src, samp_linear, uv + t * vec2f( 0.0,  2.0), 0.0).rgb;
  let k = textureSampleLevel(src, samp_linear, uv + t * vec2f( 2.0,  2.0), 0.0).rgb;
  let j = textureSampleLevel(src, samp_linear, uv + t * vec2f(-1.0, -1.0), 0.0).rgb;
  let l = textureSampleLevel(src, samp_linear, uv + t * vec2f( 1.0, -1.0), 0.0).rgb;
  let m = textureSampleLevel(src, samp_linear, uv + t * vec2f(-1.0,  1.0), 0.0).rgb;
  let n = textureSampleLevel(src, samp_linear, uv + t * vec2f( 1.0,  1.0), 0.0).rgb;

  var o = e * 0.125 + (a + c + g + k) * 0.03125 + (b + d + f + h) * 0.0625 + (j + l + m + n) * 0.125;
  if (bu.first > 0.5) {
    o = o * karis(o);
    let lum = luma(o);
    let knee = bu.threshold * 0.5;
    let soft = clamp(lum - bu.threshold + knee, 0.0, 2.0 * knee);
    let contrib = max(lum - bu.threshold, soft * soft / max(4.0 * knee, 1e-4)) / max(lum, 1e-4);
    o *= contrib;
  }
  return vec4f(max(o, vec3f(0.0)), 1.0);
}

@fragment fn fs_up(i: FullscreenOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src, 0));
  let uv = i.uv;
  var s = textureSampleLevel(src, samp_linear, uv + t * vec2f(-1.0, -1.0), 0.0).rgb;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f( 0.0, -1.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f( 1.0, -1.0), 0.0).rgb;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f(-1.0,  0.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp_linear, uv, 0.0).rgb * 4.0;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f( 1.0,  0.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f(-1.0,  1.0), 0.0).rgb;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f( 0.0,  1.0), 0.0).rgb * 2.0;
  s += textureSampleLevel(src, samp_linear, uv + t * vec2f( 1.0,  1.0), 0.0).rgb;
  return vec4f((s / 16.0) * bu.weight, 1.0);
}
