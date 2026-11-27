// 32,768 GPU Harmonic Spark & Stardust Particles (compute simulation + additive HDR streaks)
#include "weft/frame"

struct Particle {
  pos: vec2f,      // screen UV (0..1)
  vel: vec2f,      // screen UV / sec
  color: vec4f,    // linear HDR rgb, w = size (px)
  life: f32,       // remaining life (sec)
  maxLife: f32,    // initial life
  seed: f32,       // sparkle phase
  kind: f32,       // 0 = spark, 1 = ambient mote, 2 = orb burst
}

struct ParticleParams {
  dt: f32,
  time: f32,
  audioLevel: f32,
  spawnCount: u32,
  spawnCursor: u32,
  maxCount: u32,
  hand0Active: f32,
  hand1Active: f32,
  hand0: vec4f,    // xy palm UV, z openness, w velocity
  hand1: vec4f,    // xy palm UV, z openness, w velocity
  paletteA: vec4f, // primary color
  paletteB: vec4f, // secondary color
}

struct SpawnParticle {
  pos: vec2f,
  vel: vec2f,
  color: vec4f,
  life: f32,
  kind: f32,
  pad0: f32,
  pad1: f32,
}

@group(1) @binding(0) var<uniform> pp: ParticleParams;
@group(1) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(1) @binding(2) var<storage, read> spawns: array<SpawnParticle>;

fn hash11(p: f32) -> f32 {
  var x = fract(p * 0.1031);
  x *= x + 33.33;
  x *= x + x;
  return fract(x);
}

fn curlFlow(p: vec2f, t: f32) -> vec2f {
  let e = 0.02;
  let a = sin(p.x * 6.2 + t * 0.45) * cos(p.y * 5.7 - t * 0.38)
        + 0.5 * sin(p.x * 13.1 - p.y * 9.3 + t * 0.7);
  let ax = sin((p.x + e) * 6.2 + t * 0.45) * cos(p.y * 5.7 - t * 0.38)
         + 0.5 * sin((p.x + e) * 13.1 - p.y * 9.3 + t * 0.7);
  let ay = sin(p.x * 6.2 + t * 0.45) * cos((p.y + e) * 5.7 - t * 0.38)
         + 0.5 * sin(p.x * 13.1 - (p.y + e) * 9.3 + t * 0.7);
  return vec2f((ay - a) / e, -(ax - a) / e) * 0.018;
}

@compute @workgroup_size(64)
fn inject(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= pp.spawnCount) { return; }
  // Reserve first 1536 slots for persistent ambient sanctuary stardust
  let poolStart = 1536u;
  let poolLen = pp.maxCount - poolStart;
  let dst = poolStart + ((pp.spawnCursor + i) % poolLen);
  let s = spawns[i];
  var pt: Particle;
  pt.pos = s.pos;
  pt.vel = s.vel;
  pt.color = s.color;
  pt.life = s.life;
  pt.maxLife = max(s.life, 0.05);
  pt.seed = hash11(f32(dst) * 0.37 + pp.time * 13.7);
  pt.kind = s.kind;
  particles[dst] = pt;
}

@compute @workgroup_size(64)
fn step(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= pp.maxCount) { return; }
  var pt = particles[i];
  let dt = clamp(pp.dt, 0.0, 0.05);

  // Ambient sanctuary dust motes (slots 0..1535) always gently drift & recycle
  if (i < 1536u) {
    if (pt.maxLife <= 0.0 || pt.life <= 0.0) {
      let s0 = hash11(f32(i) * 1.13 + pp.time * 0.71);
      let s1 = hash11(f32(i) * 2.79 + pp.time * 0.37);
      let s2 = hash11(f32(i) * 4.17 + pp.time * 0.19);
      pt.pos = vec2f(s0, s1);
      pt.vel = vec2f((s2 - 0.5) * 0.012, -0.008 - s0 * 0.014);
      let col = mix(pp.paletteA.rgb, pp.paletteB.rgb, s2);
      pt.color = vec4f(col * (0.45 + s1 * 0.65), 1.8 + s0 * 2.8);
      pt.maxLife = 4.5 + s2 * 5.0;
      pt.life = pt.maxLife * (0.2 + 0.8 * hash11(f32(i) * 7.31));
      pt.seed = s1 * 6.28318;
      pt.kind = 1.0;
    }
    let flow = curlFlow(pt.pos, pp.time);
    pt.vel = mix(pt.vel, flow + vec2f(0.0, -0.012 - pp.audioLevel * 0.025), dt * 2.2);
    // Gentle swirl around active hands
    if (pp.hand0Active > 0.5) {
      let d0 = pt.pos - pp.hand0.xy;
      let dist = length(d0);
      if (dist < 0.22 && dist > 0.005) {
        let tang = vec2f(-d0.y, d0.x) / dist;
        pt.vel += (tang * 0.14 + (d0 / dist) * 0.05 * (pp.hand0.z - 0.3)) * (1.0 - dist / 0.22) * dt;
      }
    }
    if (pp.hand1Active > 0.5) {
      let d1 = pt.pos - pp.hand1.xy;
      let dist = length(d1);
      if (dist < 0.22 && dist > 0.005) {
        let tang = vec2f(d1.y, -d1.x) / dist;
        pt.vel += (tang * 0.14 + (d1 / dist) * 0.05 * (pp.hand1.z - 0.3)) * (1.0 - dist / 0.22) * dt;
      }
    }
    pt.pos += pt.vel * dt;
    if (pt.pos.y < -0.04) { pt.pos.y = 1.04; }
    if (pt.pos.x < -0.04) { pt.pos.x = 1.04; }
    if (pt.pos.x > 1.04) { pt.pos.x = -0.04; }
    pt.life -= dt;
    particles[i] = pt;
    return;
  }

  if (pt.life <= 0.0) { return; }

  let flow = curlFlow(pt.pos * 1.4, pp.time * 1.3);
  pt.vel += flow * dt * 2.6;
  pt.vel.y -= (0.045 + pp.audioLevel * 0.06) * dt; // luminous buoyancy upward

  // Hand vortex attraction/swirl
  if (pp.hand0Active > 0.5) {
    let d0 = pp.hand0.xy - pt.pos;
    let dist = length(d0);
    if (dist < 0.24 && dist > 0.006) {
      let f = (1.0 - dist / 0.24) * dt;
      let tang = vec2f(-d0.y, d0.x) / dist;
      pt.vel += (tang * 0.35 + (d0 / dist) * (0.28 * pp.hand0.z - 0.08)) * f;
    }
  }
  if (pp.hand1Active > 0.5) {
    let d1 = pp.hand1.xy - pt.pos;
    let dist = length(d1);
    if (dist < 0.24 && dist > 0.006) {
      let f = (1.0 - dist / 0.24) * dt;
      let tang = vec2f(d1.y, -d1.x) / dist;
      pt.vel += (tang * 0.35 + (d1 / dist) * (0.28 * pp.hand1.z - 0.08)) * f;
    }
  }

  let drag = select(0.955, 0.92, pt.kind > 1.5);
  pt.vel *= pow(drag, dt * 60.0);
  pt.pos += pt.vel * dt;
  pt.life -= dt;
  particles[i] = pt;
}

// ------------------------------------------------------------------ Render pass (additive HDR sparks)
@group(1) @binding(3) var<storage, read> renderParticles: array<Particle>;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) color: vec3f,
  @location(2) alpha: f32,
  @location(3) kind: f32,
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let pt = renderParticles[ii];
  var o: VOut;
  if (pt.life <= 0.0 || pt.maxLife <= 0.0) {
    o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    o.local = vec2f(0.0);
    o.color = vec3f(0.0);
    o.alpha = 0.0;
    o.kind = 0.0;
    return o;
  }

  let t = clamp(pt.life / pt.maxLife, 0.0, 1.0);
  // Smooth fade in & exponential tail fade out
  let fadeIn = smoothstep(1.0, 0.90, t);
  let fadeOut = pow(t, 1.35);
  let twinkle = 0.78 + 0.22 * sin(frame.time * 7.5 + pt.seed * 6.28318);
  let alpha = fadeIn * fadeOut * twinkle;

  let c = corners[vi];
  let velPx = pt.vel * frame.res;
  let speed = length(velPx);
  let dir = select(vec2f(1.0, 0.0), velPx / max(speed, 1e-4), speed > 1.5);
  let perp = vec2f(-dir.y, dir.x);

  let baseRadius = pt.color.w * (0.45 + 0.55 * t) * (frame.res.y / 900.0);
  let stretch = select(1.0 + min(speed * 0.008, 4.2), 1.0, pt.kind > 0.5 && pt.kind < 1.5);

  let offsetPx = dir * (c.x * baseRadius * stretch) + perp * (c.y * baseRadius);
  let ndcCenter = vec2f(pt.pos.x * 2.0 - 1.0, 1.0 - pt.pos.y * 2.0);
  let ndcOff = vec2f(offsetPx.x / frame.res.x * 2.0, -offsetPx.y / frame.res.y * 2.0);

  o.pos = vec4f(ndcCenter + ndcOff, 0.0, 1.0);
  o.local = c;
  o.color = pt.color.rgb;
  o.alpha = alpha;
  o.kind = pt.kind;
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  if (i.alpha <= 0.002) { discard; }
  let r2 = dot(i.local, i.local);
  if (r2 >= 1.0) { discard; }

  // Crisp glowing star core + soft dreamy halo
  let r = sqrt(r2);
  let core = exp(-r2 * 14.0);
  let halo = pow(1.0 - r, 2.2) * 0.55;
  // Subtle diamond glint for plucked sparks
  let star = select(exp(-abs(i.local.x) * 8.0) * exp(-abs(i.local.y) * 2.2) * 0.35, 0.0, i.kind > 0.5 && i.kind < 1.5);
  let intensity = (core * 1.45 + halo + star) * i.alpha;

  // Hot white-tinted center melting into jewel color
  let rgb = mix(i.color, i.color * 1.5 + vec3f(0.85, 0.9, 1.0), core * 0.65) * intensity;
  return vec4f(rgb, 0.0); // additive in premultiplied blend
}
