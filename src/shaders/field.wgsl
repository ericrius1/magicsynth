// 2D Harmonic Resonance & Silk Aurora Field (ping-pong storage buffer, 256 x 160)
// x = wave height, y = wave velocity, z = glowing harmonic mist energy, w = palette tint blend (0..1)
#include "weft/frame"

struct FieldParams {
  dims: vec2u,
  damping: f32,
  speed: f32,
  energyDecay: f32,
  audioLevel: f32,
  impulseCount: u32,
  pad: u32,
}

struct FieldImpulse {
  pos: vec2f,
  radius: f32,
  strength: f32,
  endPos: vec2f,
  tint: f32,
  kind: u32,
}

@group(1) @binding(0) var<uniform> fp: FieldParams;
@group(1) @binding(1) var<storage, read> prev: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> next: array<vec4f>;
@group(1) @binding(3) var<storage, read> impulses: array<FieldImpulse>;

fn idxAt(x: i32, y: i32, w: i32, h: i32) -> u32 {
  let cx = clamp(x, 0, w - 1);
  let cy = clamp(y, 0, h - 1);
  return u32(cy * w + cx);
}

fn distToSegment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let ab = b - a;
  let lenSq = max(dot(ab, ab), 1e-6);
  let t = clamp(dot(p - a, ab) / lenSq, 0.0, 1.0);
  return length(p - (a + ab * t));
}

fn softClamp(x: f32, limit: f32) -> f32 {
  return limit * tanh(x / max(limit, 1e-4));
}

@compute @workgroup_size(8, 8)
fn step(@builtin(global_invocation_id) id: vec3u) {
  let w = i32(fp.dims.x);
  let h = i32(fp.dims.y);
  let x = i32(id.x);
  let y = i32(id.y);
  if (x >= w || y >= h) { return; }

  let cIdx = u32(y * w + x);
  let c = prev[cIdx];
  let l = prev[idxAt(x - 1, y, w, h)];
  let r = prev[idxAt(x + 1, y, w, h)];
  let u = prev[idxAt(x, y - 1, w, h)];
  let d = prev[idxAt(x, y + 1, w, h)];

  // Smooth isotropic 2D wave with strong edge absorption so waves never bounce harshly
  let avg = (l + r + u + d) * 0.25;
  let lap = avg.x - c.x;

  let uv = (vec2f(f32(x), f32(y)) + 0.5) / vec2f(f32(w), f32(h));
  let edgeDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let edgeAbsorb = smoothstep(0.0, 0.08, edgeDist);
  let damp = fp.damping * (0.86 + 0.14 * edgeAbsorb);

  var vel = (c.y + lap * fp.speed) * damp;
  var height = (mix(c.x, avg.x, 0.04) + vel) * (0.975 + 0.017 * edgeAbsorb);

  // Silky diffusing aurora mist that drifts softly upward and clears cleanly
  let below = prev[idxAt(x, min(y + 1, h - 1), w, h)];
  var energy = mix(c.z, avg.z * 0.72 + below.z * 0.28, 0.32) * fp.energyDecay * (0.9 + 0.1 * edgeAbsorb);
  var tint = mix(c.w, avg.w, 0.18);

  let aspect = vec2f(frame.aspect, 1.0);
  let p = uv * aspect;

  let count = min(fp.impulseCount, 48u);
  for (var i = 0u; i < count; i = i + 1u) {
    let imp = impulses[i];
    var dist = 10.0;
    if (imp.kind == 1u) {
      dist = distToSegment(p, imp.pos * aspect, imp.endPos * aspect);
    } else {
      dist = length(p - imp.pos * aspect);
    }
    let rad = max(imp.radius, 0.008);
    if (dist < rad * 3.2) {
      let fall = exp(-(dist * dist) / (rad * rad));
      if (imp.kind == 2u) {
        let ring = exp(-pow((dist - rad * 0.75) / (rad * 0.55), 2.0));
        vel += ring * imp.strength * 0.16;
        energy += (fall * 0.14 + ring * 0.18) * abs(imp.strength);
      } else {
        vel += fall * imp.strength * 0.11;
        energy += fall * abs(imp.strength) * 0.14;
      }
      tint = mix(tint, imp.tint, clamp(fall * 0.65, 0.0, 1.0));
    }
  }

  height = softClamp(height, 1.2);
  vel = softClamp(vel, 0.8);
  energy = softClamp(max(energy, 0.0), 1.35);

  next[cIdx] = vec4f(height, vel, energy, tint);
}
