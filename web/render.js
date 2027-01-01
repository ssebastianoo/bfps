// WebGL 2 renderer: arena, train, plane, players, targets, sniper pickups, ink splats, particles, gun and film grain.

import { onTrack } from './net.js'

const FOV = 1.2217305 // FOV_Y in src/player.blood
const MAX_PIXEL_RATIO = 2
const TOUCH_PIXEL_RATIO = 1.5 // phones have many pixels and slow GPUs
const MEDIUM_PIXEL_RATIO = 1
const LOW_PIXEL_RATIO = 0.6
// The fisheye bends a wider picture, whose middle is stretched: it is drawn this much bigger, within limits.
const FISHEYE_SCALE = { low: 1.25, medium: 1.5, high: 2 }
const FISHEYE_PIXELS = 8e6
const TOUCH_FISHEYE_PIXELS = 3e6
const FISHEYE_BEND = 0.4 // 1 is a normal lens, 0.5 keeps shapes round
const FISHEYE_LIMIT = 1.38 // radians from the middle to the corner; a flat picture cannot reach 90 degrees
const GUN_FOV = 1.1
const PLAYERS = 50
const PLAYER_FLOATS = 22
const SNIPER = 19 // in a player record: more than 0 while holding a sniper
const PLANE = 21 // more than 0 in the plane
const FIGURE_FLOATS = 15
const PLANE_AT = [168, 0, 38] // PLANE_AT in src/plane.blood
// The hangar's platform, from HANGAR in src/plane.blood: x, y, z and size of the lamps on its edge and on the pillars behind.
const PLATFORM = [146, 182]
const PLATFORM_LAMPS = [
  ...Array.from({ length: 18 }, (_, i) => [PLATFORM[0] + 1 + i * 2, 0.5, 19.95, 0.28]),
  ...[155.3, 164.3, 173.3].map((x) => [x, 2.3, 21.95, 1.1]),
]
const PICKUPS = 16 // room for more than net.js sends
const PICKUP_FLOATS = 4
const PLANES = 4 // more than there are
const SPLATS = 1024
// These must match src/train.blood.
export const TRACK_Z = 18
export const TRACK_X = -18
const TRAIN_CARS = 5
const CAR_LENGTH = 11
const CAR_PITCH = 11.8
export const TRAIN_LENGTH = CAR_PITCH * TRAIN_CARS
const TRACK_END = 380 // beyond the fog, also for those who ride out of the arena
const SPLAT_FLOATS = 16
const DROPLETS = 2560
const OWN_TRACERS = 8
const TRACERS = 136 // the first OWN_TRACERS are for the local player only
const STREAK_FLOATS = 8
const TRACER_SECONDS = 0.09
const SNIPER_TRACER_SECONDS = 0.22
const FLASH_SECONDS = 0.05
const SPAWN_SAFE_SECONDS = 2 // SPAWN_SAFE_TICKS in src/match.blood
const GRAVITY = 14
// Joints of a figure in metres; shoulders and neck are above the hip.
const HIP = 0.9
const NECK = 0.6
const SHOULDER = 0.5
const THIGH = 0.45
const SHIN = 0.41
const SOLE = 0.04
// Crouching lowers the hip and moves it back, so the body stays over the feet.
const CROUCH_HIP = 0.37
const CROUCH_BACK = 0.12

// Colours are display values, written as they should look on screen.
const COMMON = `#version 300 es
precision highp float;
const vec3 SKY = vec3(10.0 / 255.0);
const vec3 RED = vec3(0.863, 0.122, 0.227);
uniform vec3 eye;
float fog(vec3 p) { return smoothstep(6.0, 60.0, distance(p, eye)); }
// Targets and tracers stay visible for longer than the arena.
float far_fog(vec3 p) { return smoothstep(15.0, 105.0, distance(p, eye)); }
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
`

// Corners of a [-1, 1] square drawn as a four-vertex strip.
const CORNER = `
vec2 corner() { return vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; }
`

// Light line along the border of a face, at least a pixel wide.
const EDGE = `
float edge(vec2 uv, vec2 size, float width) {
  vec2 d = min(uv, size - uv);
  vec2 w = fwidth(uv);
  vec2 line = 1.0 - smoothstep(vec2(width), vec2(width) + w * 1.3, d);
  return max(line.x, line.y);
}
`

const WORLD = [`
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec4 face;
uniform mat4 camera;
uniform float shift; // along the track, for the train
uniform bool turned; // onto the second track
out vec3 v_position;
out vec3 v_normal;
out vec4 v_face;
void main() {
  v_position = position + vec3(shift, 0.0, 0.0);
  v_normal = normal;
  if (turned) {
    // A little higher, or the rails would flicker where they cross.
    v_position = vec3(${TRACK_X}.0 - v_position.z + ${TRACK_Z}.0, v_position.y + 0.004, v_position.x);
    v_normal = vec3(-normal.z, normal.y, normal.x);
  }
  v_face = face;
  gl_Position = camera * vec4(v_position, 1.0);
}`, `${EDGE}
in vec3 v_position;
in vec3 v_normal;
in vec4 v_face;
uniform float flash;
out vec4 color;

// Antialiased lines every "size" metres, faded out where they would shimmer.
float grid(vec2 p, float size, float width) {
  p /= size;
  vec2 w = fwidth(p);
  vec2 d = abs(fract(p - 0.5) - 0.5);
  vec2 line = 1.0 - smoothstep(vec2(width / size), vec2(width / size) + w * 1.3, d);
  line *= 1.0 - smoothstep(0.12, 0.4, w);
  return max(line.x, line.y);
}

void main() {
  vec3 n = normalize(v_normal);
  vec3 to_eye = eye - v_position;
  float d2 = dot(to_eye, to_eye);
  float lamp = (0.35 + 0.65 * max(dot(n, to_eye) / sqrt(d2), 0.0)) / (1.0 + d2 * 0.012);
  bool ground = n.y > 0.5 && v_position.y < 0.01;

  vec3 lit;
  if (ground) {
    lit = SKY + 0.022 * lamp;
    lit += 0.055 * grid(v_position.xz, 1.0, 0.008) + 0.085 * grid(v_position.xz, 10.0, 0.02);
  } else {
    float tone = n.y > 0.5 ? 0.14 : abs(n.x) > abs(n.z) ? 0.1 : 0.07;
    lit = vec3(tone, tone, tone * 1.04) + 0.06 * lamp;
    lit = mix(lit, vec3(0.46), edge(v_face.xy, v_face.zw, 0.012) * 0.8);
  }
  lit += RED * flash * 0.16 * lamp;
  color = vec4(mix(lit, SKY, fog(v_position)), 1.0);
}`]

const TARGET = [`
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec4 sphere;
layout(location = 3) in vec4 state; // health, alive, hit flash, seconds since spawn
uniform mat4 camera;
out vec3 v_position;
out vec3 v_normal;
out float v_flash;
void main() {
  // Grows past full size and settles back.
  float t = min(state.w / 0.35, 1.0) - 1.0;
  float pop = 1.0 + 2.7 * t * t * t + 1.7 * t * t;
  vec3 squash = vec3(1.0 + 0.12 * state.z, 1.0 - 0.1 * state.z, 1.0 + 0.12 * state.z);
  v_position = sphere.xyz + position * squash * sphere.w * pop * step(0.5, state.y);
  v_normal = normal / squash;
  v_flash = state.z;
  gl_Position = camera * vec4(v_position, 1.0);
}`, `
in vec3 v_position;
in vec3 v_normal;
in float v_flash;
out vec4 color;
void main() {
  vec3 n = normalize(v_normal);
  vec3 v = normalize(eye - v_position);
  vec3 right = normalize(vec3(v.z, 0.0, -v.x));
  vec3 light = normalize(v * 0.6 - right * 0.55 + vec3(0.0, 0.75, 0.0));
  float diffuse = max(dot(n, light), 0.0);
  float shine = pow(max(dot(n, normalize(light + v)), 0.0), 90.0);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 lit = RED * (0.42 + 0.68 * diffuse) + vec3(1.0, 0.35, 0.4) * rim * 0.45 + shine * 0.85;
  lit = mix(lit, vec3(1.0, 0.95, 0.92), v_flash * 0.9);
  color = vec4(mix(lit, SKY, far_fog(v_position)), 1.0);
}`]

const GLOW = [`${CORNER}
layout(location = 2) in vec4 sphere;
layout(location = 3) in vec4 state;
uniform mat4 camera;
out vec2 v_uv;
out float v_strength;
void main() {
  v_uv = corner();
  vec3 v = normalize(eye - sphere.xyz);
  vec3 right = normalize(vec3(v.z, 0.0, -v.x));
  vec3 p = sphere.xyz + (right * v_uv.x + cross(v, right) * v_uv.y) * sphere.w * 2.6 * step(0.5, state.y);
  v_strength = (0.3 + 0.5 * state.z) * min(state.w / 0.35, 1.0) * (1.0 - far_fog(sphere.xyz));
  gl_Position = camera * vec4(p, 1.0);
}`, `
in vec2 v_uv;
in float v_strength;
uniform vec3 tint;
out vec4 color;
void main() {
  float d = max(1.0 - length(v_uv), 0.0);
  color = vec4(tint * d * d * v_strength, 0.0);
}`]

const SPLAT = [`${CORNER}
layout(location = 0) in vec4 centre; // w: radius
layout(location = 1) in vec4 normal; // w: birth time
layout(location = 2) in vec4 axis;   // w: seed
layout(location = 3) in vec4 bounds; // metres to the face's border: -x, -y, +x, +y
uniform mat4 camera;
uniform float time;
out vec3 v_position;
out vec2 v_uv;
flat out float v_seed;
flat out float v_age;
flat out vec4 v_drops[10]; // direction from the centre 2, distance, radius
void main() {
  v_age = time - normal.w;
  v_seed = axis.w;
  for (int i = 0; i < 10; i++) {
    float n = float(i) + 1.0;
    float a = 6.2832 * hash(v_seed * 17.0 + n);
    float far = 0.28 + 0.56 * hash(v_seed * 31.0 + n * 2.3);
    v_drops[i] = vec4(cos(a), sin(a), far, mix(0.1, 0.03, far) * (0.6 + 0.9 * hash(v_seed * 53.0 + n * 3.7)));
  }
  vec2 offset = clamp(corner() * centre.w, -bounds.xy, bounds.zw);
  v_uv = offset / centre.w / (1.0 - 0.6 * exp(-v_age * 35.0));
  v_position = centre.xyz + axis.xyz * offset.x + cross(normal.xyz, axis.xyz) * offset.y + normal.xyz * 0.003;
  gl_Position = camera * vec4(v_position, 1.0);
}`, `
in vec3 v_position;
in vec2 v_uv;
flat in float v_seed;
flat in float v_age;
flat in vec4 v_drops[10];
out vec4 color;
void main() {
  // Metaballs: a wobbly core with drops thrown out of it.
  float angle = atan(v_uv.y, v_uv.x);
  float wobble = 1.0 + 0.13 * sin(angle * 3.0 + v_seed * 40.0) + 0.09 * sin(angle * 7.0 + v_seed * 90.0);
  float core = 0.3 * wobble;
  float field = core * core / max(dot(v_uv, v_uv), 1e-4);
  for (int i = 0; i < 10; i++) {
    vec4 drop = v_drops[i];
    vec2 p = v_uv - drop.xy * drop.z;
    // Stretched away from the centre.
    p = vec2(dot(p, drop.xy) * 0.62, p.x * drop.y - p.y * drop.x);
    field += drop.w * drop.w / max(dot(p, p), 1e-5);
  }
  float d = inversesqrt(field);
  float w = fwidth(d) + 0.01;
  float cover = 1.0 - smoothstep(1.0 - w, 1.0 + w, d);
  // The quad ends before the field does.
  cover *= 1.0 - smoothstep(0.92, 1.0, length(v_uv));
  if (cover < 0.004) discard;
  vec3 ink = RED * mix(0.62, 0.8, smoothstep(0.35, 0.95, d)) * (1.0 + 0.5 * exp(-v_age * 6.0));
  color = vec4(mix(ink, SKY, fog(v_position)) * cover, cover);
}`]

// Round-ended strips facing the camera: droplets and tracers.
const STREAK = [`${CORNER}
layout(location = 0) in vec4 from; // w: half width
layout(location = 1) in vec4 to;   // w: heat
uniform mat4 camera;
out vec3 v_position;
out vec2 v_uv;
flat out float v_length;
flat out float v_heat;
// Never too thin to see; tracers passing close by stay thin.
float width(vec3 p) {
  float d = distance(p, eye);
  return from.w * max(mix(1.0, min(d * 0.25, 1.0), to.w), d * 0.09);
}
// The part of a direction that is seen from the eye.
vec3 across(vec3 way, vec3 v) { return way - v * dot(way, v) + vec3(0.0, 1e-5, 0.0); }
void main() {
  vec2 c = corner();
  vec3 along = to.xyz - from.xyz;
  vec3 middle = (from.xyz + to.xyz) * 0.5;
  vec3 p = c.y < 0.0 ? from.xyz : to.xyz;
  vec3 v = normalize(eye - p);
  vec3 way = normalize(across(along, v));
  // Droplets taper towards the tail.
  float w = width(p) * (c.y < 0.0 ? mix(0.25, 1.0, to.w) : 1.0);
  float seen = mix(length(across(along, normalize(eye - middle))), length(along), to.w);
  v_length = seen / width(middle);
  v_heat = to.w;
  v_uv = vec2(c.x, c.y < 0.0 ? -1.0 : v_length + 1.0);
  v_position = p + (cross(way, v) * c.x + way * c.y) * w;
  gl_Position = camera * vec4(v_position, 1.0);
}`, `
in vec3 v_position;
in vec2 v_uv;
flat in float v_length;
flat in float v_heat;
out vec4 color;
void main() {
  float d = length(vec2(v_uv.x, v_uv.y - clamp(v_uv.y, 0.0, v_length)));
  float w = fwidth(v_uv.x);
  float cover = 1.0 - smoothstep(1.0 - w, 1.0, d);
  // Tracers fade in from the muzzle.
  cover *= mix(1.0, sqrt(clamp(v_uv.y / v_length, 0.0, 1.0)), v_heat);
  // Nothing right in front of the eyes.
  cover *= smoothstep(0.5, 1.5, distance(v_position, eye));
  vec3 lit = RED * (1.05 - 0.35 * d) + v_heat * vec3(0.15, 0.2, 0.18) * (1.0 - d);
  color = vec4(mix(lit, SKY, far_fog(v_position)) * cover, cover);
}`]

// Players. The bones: 0 torso, 1 head, 2 arms and gun, 3 to 5 left thigh, shin and boot, 6 to 8 right.
const FIGURE = [`
layout(location = 0) in vec3 position; // from the bone's joint
layout(location = 1) in vec3 normal;
layout(location = 2) in vec4 face;
layout(location = 3) in float tone;
layout(location = 4) in float bone;
layout(location = 5) in vec4 hip;  // w: yaw
layout(location = 6) in vec4 look; // pitch, torso pitch, leg yaw, hit flash or -1 while protected
layout(location = 7) in vec4 legs; // left thigh and knee, right thigh and knee
layout(location = 8) in vec3 boots; // left and right pitch; z: team, 0 for none, 1 blue, 2 orange
uniform mat4 camera;
out vec3 v_position;
out vec3 v_normal;
out vec4 v_face;
flat out float v_tone;
flat out float v_flash;
flat out float v_team;
mat3 turn(float a) { return mat3(cos(a), 0.0, -sin(a), 0.0, 1.0, 0.0, sin(a), 0.0, cos(a)); }
mat3 tilt(float a) { return mat3(1.0, 0.0, 0.0, 0.0, cos(a), sin(a), 0.0, -sin(a), cos(a)); }
void main() {
  mat3 yaw = turn(hip.w);
  mat3 torso = yaw * tilt(look.y);
  mat3 m = torso;
  vec3 joint = vec3(0.0);
  if (bone > 2.5) {
    bool left = bone < 5.5;
    float part = left ? bone - 3.0 : bone - 6.0;
    vec2 leg = left ? legs.xy : legs.zw;
    mat3 way = turn(hip.w + look.z);
    m = way * tilt(leg.x);
    joint = yaw * vec3(left ? -0.11 : 0.11, 0.0, 0.0);
    if (part > 0.5) {
      joint -= m[1] * ${THIGH};
      m = way * tilt(leg.x - leg.y);
    }
    if (part > 1.5) {
      joint -= m[1] * ${SHIN};
      m = way * tilt(left ? boots.x : boots.y);
    }
  } else if (bone > 1.5) {
    m = yaw * tilt(look.x);
    // Reaches forward when aiming down, so the gun stays clear of the body.
    joint = torso[1] * ${SHOULDER} + yaw[2] * 0.26 * min(sin(look.x), 0.0);
  } else if (bone > 0.5) {
    m = yaw * tilt(look.x * 0.75);
    joint = torso[1] * ${NECK};
  }
  v_position = hip.xyz + joint + m * position;
  v_normal = m * normal;
  v_face = face;
  v_tone = tone;
  v_flash = look.w;
  v_team = boots.z;
  gl_Position = camera * vec4(v_position, 1.0);
}`, `${EDGE}
in vec3 v_position;
in vec3 v_normal;
in vec4 v_face;
flat in float v_tone;
flat in float v_flash;
flat in float v_team;
out vec4 color;
// Tints like TEAMS in web/net.js. Blue is nearly as bright as no team, to be seen as well in the dark;
// orange is brighter than it, for those who cannot tell the colours apart.
const vec3 BLUE = vec3(0.55, 0.95, 1.7);
const vec3 ORANGE = vec3(1.9, 1.25, 0.6);
void main() {
  // Every other pixel: half see-through, without sorting.
  if (v_flash < 0.0 && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) > 0.5) discard;
  vec3 n = normalize(v_normal);
  vec3 v = normalize(eye - v_position);
  float light = 0.38 + 0.75 * max(dot(n, normalize(vec3(-0.5, 0.75, 0.4))), 0.0) + 0.3 * max(dot(n, v), 0.0);
  vec3 lit = vec3(v_tone, v_tone, v_tone * 1.03) * light;
  lit = mix(lit, vec3(0.92), edge(v_face.xy, v_face.zw, 0.003) * 0.8);
  if (v_team > 0.5) {
    // Paler up close, where there is more than enough to see.
    lit *= mix(vec3(1.0), v_team < 1.5 ? BLUE : ORANGE, 0.65 + 0.35 * smoothstep(5.0, 30.0, distance(v_position, eye)));
    lit /= max(1.0, max(lit.r, lit.b)); // keeps the hue of what is too bright
  }
  lit = mix(lit, vec3(1.0), max(v_flash, 0.0) * 0.9);
  color = vec4(mix(lit, SKY, far_fog(v_position)), 1.0);
}`]

const GUN = [`
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec4 face;
layout(location = 3) in float tone;
uniform mat4 projection;
uniform mat4 pose;
out vec3 v_normal;
out vec4 v_face;
out float v_forward;
flat out float v_tone;
void main() {
  v_normal = mat3(pose) * normal;
  v_face = face;
  v_forward = -position.z;
  v_tone = tone;
  gl_Position = projection * pose * vec4(position, 1.0);
}`, `${EDGE}
in vec3 v_normal;
in vec4 v_face;
in float v_forward;
flat in float v_tone;
uniform float flash;
out vec4 color;
void main() {
  vec3 n = normalize(v_normal);
  float light = 0.55 + 0.75 * max(dot(n, normalize(vec3(-0.45, 0.8, 0.4))), 0.0);
  vec3 lit = vec3(v_tone, v_tone, v_tone * 1.03) * light;
  lit = mix(lit, vec3(0.58), edge(v_face.xy, v_face.zw, 0.0006) * 0.75);
  lit += RED * flash * smoothstep(0.1, 0.7, v_forward) * 0.45;
  color = vec4(lit, 1.0);
}`]

const FLASH = [`${CORNER}
uniform mat4 camera;
uniform vec3 muzzle;
uniform vec3 right;
uniform vec3 up;
uniform float flash;
out vec2 v_uv;
out float v_fog;
void main() {
  v_uv = corner();
  v_fog = far_fog(muzzle);
  gl_Position = camera * vec4(muzzle + (right * v_uv.x + up * v_uv.y) * (0.09 + 0.07 * flash), 1.0);
}`, `
in vec2 v_uv;
in float v_fog;
uniform float flash;
uniform float seed;
out vec4 color;
void main() {
  float r = length(v_uv);
  float a = atan(v_uv.y, v_uv.x) + seed * 6.2832;
  float reach = 0.34 + 0.4 * pow(abs(cos(a * 2.5)), 5.0) + 0.14 * sin(a * 3.0 + seed * 30.0);
  float star = 1.0 - smoothstep(reach * 0.55, reach, r);
  float core = 1.0 - smoothstep(0.05, 0.26, r);
  float glow = max(1.0 - r, 0.0);
  vec3 lit = RED * (star + 0.5 * glow * glow) + vec3(1.0, 0.85, 0.8) * core;
  color = vec4(lit, star) * flash * (1.0 - v_fog);
}`]

// Scales what is on screen by 1 +- a little, so the average stays the same.
const GRAIN = [`${CORNER}
void main() { gl_Position = vec4(corner(), 0.0, 1.0); }`, `
uniform float seed;
out vec4 color;
void main() {
  vec3 p = fract(vec3(floor(gl_FragCoord.xy / 1.5).xyx) * 0.1031 + seed);
  p += dot(p, p.yzx + 33.33);
  color = vec4(vec3(0.5 + 0.11 * (fract((p.x + p.y) * p.z) - 0.5)), 1.0);
}`]

// The picture of the wide camera, bent as in bend below, the other way round.
const LENS = [`${CORNER}
out vec2 v_at;
void main() { v_at = corner(); gl_Position = vec4(v_at, 0.0, 1.0); }`, `
in vec2 v_at;
uniform sampler2D picture;
uniform vec2 size; // of the screen, seen from 1 away
uniform float curve;
uniform float reach;
out vec4 color;
void main() {
  float r = max(length(v_at * size), 1e-4);
  vec2 at = v_at * tan(atan(curve * r) / curve) / r / reach;
  color = vec4(texture(picture, at * 0.5 + 0.5).rgb, 1.0);
}`]

function compile(gl, [vertex, fragment]) {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, COMMON + source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(`Shader failed: ${gl.getShaderInfoLog(shader)}`)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(`Shader failed: ${gl.getProgramInfoLog(program)}`)
  const uniforms = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)
    uniforms[name] = gl.getUniformLocation(program, name)
  }
  return { program, uniforms }
}

// The logo's drop turned around its axis: position 3, normal 3. The body is a bit
// smaller than the hit sphere so that the tip barely leaves it.
function dropMesh() {
  const body = 0.82
  const tipRadius = 20 / 158
  const tipHeight = 272.52 / 158
  const joint = Math.asin(80 / 158)
  const rings = []
  const ring = (angle, radius, height) => rings.push([
    Math.cos(angle) * radius * body, (Math.sin(angle) * radius + height - 0.4) * body, Math.cos(angle), Math.sin(angle),
  ])
  for (let i = 0; i <= 6; i++) ring(Math.PI / 2 + (joint - Math.PI / 2) * i / 6, tipRadius, tipHeight)
  for (let i = 0; i <= 20; i++) ring(joint - (joint + Math.PI / 2) * i / 20, 1, 0)

  const out = []
  const sides = 36
  const point = ([r, y, nr, ny], side) => {
    const a = side / sides * 2 * Math.PI
    out.push(r * Math.sin(a), y, r * Math.cos(a), nr * Math.sin(a), ny, nr * Math.cos(a))
  }
  for (let i = 0; i + 1 < rings.length; i++) {
    const [top, bottom] = [rings[i], rings[i + 1]]
    for (let s = 0; s < sides; s++) {
      point(top, s); point(bottom, s); point(bottom, s + 1)
      point(top, s); point(bottom, s + 1); point(top, s + 1)
    }
  }
  return new Float32Array(out)
}

const MUZZLE = [0, 0.047, -0.735]
const SIGHT = 0.15 // how far below the eye the gun is when aiming: its sights end just under the dot
const SNIPER_MUZZLE = [0, 0.047, -1.18]
const SNIPER_SIGHT = 0.135 // the middle of the scope
const SCOPED = 0.7 // aim past which the scope covers the screen and the gun is not drawn
// Must match SNIPER_SHOT_SECONDS in src/weapon.blood.
export const SNIPER_CYCLE = 1.0
const BOLT_Y = 0.05 // the bolt's axis, which its handle turns around
const BOLT_BACK = 0.11 // how far it is pulled

const smooth = (t) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
// 1 at "middle", falling to exactly 0 at "half" either side.
const bump = (t, middle, half) => Math.abs(t - middle) < half ? (1 + Math.cos(Math.PI * (t - middle) / half)) / 2 : 0

// How far the bolt is worked since my last sniper shot: 0 right after it, 1 when it can fire again.
// From the cooldown in the frame, so it keeps time with prediction. Servers without it send none.
export function boltProgress(view) {
  if (!(view[10] > 0 && view[15] > 0 && view[16] > 0)) return 1
  return 1 - Math.min(view[16] / SNIPER_CYCLE, 1)
}

// The bolt is opened at 35% and closed at 90%; the handle turns up before and down after.
export const BOLT_OPEN = 0.35
export const BOLT_CLOSED = 0.9
const boltTurn = (p) => smooth((p - 0.15) / 0.13) - smooth((p - 0.78) / (BOLT_CLOSED - 0.78))
const boltPull = (p) => smooth((p - 0.27) / (BOLT_OPEN - 0.27)) - smooth((p - 0.62) / 0.16)

// Through the scope: a kick at the shot and a jolt as the bolt opens and closes. [yaw, pitch] in radians, 0 when ready.
export function boltJolt(p) {
  if (p >= 1) return [0, 0]
  const kick = Math.exp(-p * SNIPER_CYCLE * 14) * (1 - p)
  const open = bump(p, BOLT_OPEN + 0.03, 0.07)
  const close = bump(p, BOLT_CLOSED + 0.02, 0.06)
  return [0.004 * open - 0.002 * close, 0.018 * kick - 0.004 * open + 0.003 * close]
}
// Where a figure holds its gun, from the shoulders' middle: right, up, forward, and its size.
const HELD = [0.1, -0.1, 0.1, 0.8]

// Collects faceted parts: position 3, normal 3, uv 2, face size 2, tone, bone.
// A side view is four [forward, up, half width] corners, counterclockwise as seen from the right.
function modeller() {
  const out = []
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const scaled = (p, k) => p.map((n) => n * k)
  const unit = (p) => scaled(p, 1 / Math.hypot(...p))

  const model = { out, bone: 0, x: 0, y: 0, f: 0, scale: 1, light: 1 }
  function quad(a, b, c, d, tone) {
    const { bone, x, y, f, scale, light } = model;
    [a, b, c, d] = [a, b, c, d].map((p) => [p[0] * scale + x, p[1] * scale + y, p[2] * scale - f])
    const [u, v] = [sub(b, a), sub(d, a)]
    const n = unit(cross(u, v))
    const [w, h] = [Math.hypot(...u), Math.hypot(...v)]
    for (const [p, s, t] of [[a, 0, 0], [b, w, 0], [c, w, h], [a, 0, 0], [c, w, h], [d, 0, h]]) {
      out.push(...p, ...n, s, t, w, h, tone * light, bone)
    }
  }
  // Two opposite faces, "near" counterclockwise from outside, and the four between them.
  function solid(tone, near, far) {
    quad(...near, tone)
    quad(far[1], far[0], far[3], far[2], tone)
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      quad(near[j], near[i], far[i], far[j], tone)
    }
  }
  model.part = (tone, ...corners) =>
    solid(tone, corners.map(([f, y, w]) => [w, y, -f]), corners.map(([f, y, w]) => [-w, y, -f]))
  model.box = (tone, f0, f1, y0, y1, w0, w1 = w0) =>
    model.part(tone, [f0, y0, w0], [f1, y0, w0], [f1, y1, w1], [f0, y1, w1])
  // A tapered beam between two [right, up, forward] points.
  model.limb = (tone, from, to, r0, r1) => {
    const [a, b] = [from, to].map(([x, y, f]) => [x, y, -f])
    const along = unit(sub(b, a))
    const side = unit(cross(along, Math.abs(along[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]))
    const up = cross(side, along)
    const ring = (p, r) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) =>
      p.map((n, k) => n + (side[k] * s + up[k] * t) * r))
    solid(tone, ring(a, r0), ring(b, r1))
  }
  return model
}

function gunParts({ box, part }) {
  box(0.13, 0, 0.44, 0, 0.07, 0.034)                                                     // receiver
  part(0.16, [0.01, 0.07, 0.034], [0.44, 0.07, 0.034], [0.4, 0.1, 0.02], [0.03, 0.1, 0.02]) // bevelled top
  box(0.5, 0.12, 0.3, 0.026, 0.044, 0.0355)                                              // pale side plate
  part(0.11, [0.44, 0.0, 0.028], [0.57, 0.018, 0.024], [0.57, 0.074, 0.024], [0.44, 0.074, 0.028]) // shroud
  box(0.09, 0.57, 0.65, 0.03, 0.064, 0.015)                                              // barrel
  box(0.14, 0.64, 0.73, 0.018, 0.076, 0.024)                                             // muzzle brake
  part(0.12, [-0.4, -0.07, 0.028], [0, 0, 0.028], [0, 0.066, 0.028], [-0.4, 0.05, 0.028])  // stock
  part(0.1, [-0.06, -0.17, 0.024], [0.03, -0.17, 0.024], [0.09, 0, 0.026], [0.01, 0, 0.026]) // grip
  part(0.1, [0.25, -0.13, 0.02], [0.32, -0.12, 0.02], [0.29, 0, 0.022], [0.2, 0, 0.022]) // magazine
  box(0.12, 0.05, 0.08, 0.1, 0.114, 0.014, 0.011)                                        // rear sight
  part(0.12, [0.48, 0.074, 0.006], [0.54, 0.074, 0.006], [0.54, 0.118, 0.004], [0.52, 0.118, 0.004]) // front sight
}

// Longer, with a scope where the sights were. Grip and hands are where the gun's are.
function sniperParts({ box, part }) {
  box(0.13, 0, 0.42, 0, 0.07, 0.032)                                                     // receiver
  part(0.16, [0.01, 0.07, 0.032], [0.42, 0.07, 0.032], [0.4, 0.09, 0.02], [0.03, 0.09, 0.02]) // bevelled top
  box(0.5, 0.1, 0.26, 0.026, 0.044, 0.0335)                                              // pale side plate
  part(0.11, [0.42, 0.005, 0.03], [0.8, 0.02, 0.024], [0.8, 0.07, 0.024], [0.42, 0.075, 0.03]) // handguard
  box(0.09, 0.8, 1.12, 0.033, 0.061, 0.012)                                              // barrel
  box(0.14, 1.1, 1.18, 0.024, 0.07, 0.02)                                                // muzzle brake
  part(0.12, [-0.46, -0.08, 0.026], [0, 0, 0.028], [0, 0.066, 0.028], [-0.46, 0.06, 0.026]) // stock
  box(0.16, -0.34, -0.06, 0.06, 0.088, 0.022)                                            // cheek rest
  box(0.5, -0.5, -0.46, -0.085, 0.064, 0.03)                                             // pale butt pad
  part(0.1, [-0.06, -0.17, 0.024], [0.03, -0.17, 0.024], [0.09, 0, 0.026], [0.01, 0, 0.026]) // grip
  part(0.1, [0.24, -0.09, 0.02], [0.31, -0.085, 0.02], [0.3, 0, 0.022], [0.22, 0, 0.022]) // magazine
  for (const f of [0.1, 0.32]) box(0.12, f, f + 0.04, 0.09, 0.112, 0.012)                // scope rings
  box(0.2, 0.04, 0.42, 0.112, 0.158, 0.022)                                              // scope tube
  box(0.16, -0.03, 0.05, 0.106, 0.164, 0.03)                                             // eyepiece
  box(0.16, 0.4, 0.5, 0.1, 0.17, 0.034)                                                  // objective
  box(0.5, 0.49, 0.5, 0.1, 0.17, 0.034)                                                  // pale lens ring
}

// The part of the sniper's bolt that moves: its body, inside the receiver until pulled, and the handle on the right.
function boltParts({ limb }) {
  limb(0.24, [0, BOLT_Y, 0.02], [0, BOLT_Y, 0.12], 0.012, 0.012)
  limb(0.16, [0.03, BOLT_Y, 0.075], [0.074, 0.022, 0.075], 0.007, 0.006)
  limb(0.2, [0.07, 0.025, 0.075], [0.09, 0.012, 0.075], 0.013, 0.012) // knob
}

function gunMesh(parts) {
  const model = modeller()
  parts(model)
  return new Float32Array(model.out)
}

// A sniper lying around: a pale one on the figure shader's arm bone, centred on its joint.
function pickupMesh() {
  const model = modeller()
  Object.assign(model, { bone: 2, f: -0.34 * 0.9, scale: 0.9, light: 2.6 })
  sniperParts(model)
  return new Float32Array(model.out)
}

// Turns a model that points forward to point along +X, over the first track.
function alongTrack({ out }) {
  for (let i = 0; i < out.length; i += 12) {
    [out[i], out[i + 2]] = [-out[i + 2], out[i] + TRACK_Z];
    [out[i + 3], out[i + 5]] = [-out[i + 5], out[i + 3]]
  }
  return new Float32Array(out)
}

// The train, with its front at 0: the boxes players bump into, and trim for the eye alone.
function trainMesh(parts) {
  const model = modeller()
  const { box, part } = model
  for (let i = 0; i < parts.length; i += 6) {
    let [x0, y0, z0, x1, y1, z1] = parts.subarray(i, i + 6)
    // The first is the floor under all wagons, which hides no wheels, and the last of the engine its body.
    if (i === 0) y0 = y1 - 0.15
    if (i === 6) y0 = 0.6
    if (i === 12) continue
    model.x = (z0 + z1) / 2 - TRACK_Z
    box(0.1, x0, x1, y0, y1, (z1 - z0) / 2)
  }
  for (let car = 0; car < TRAIN_CARS; car++) {
    const back = -car * CAR_PITCH - CAR_LENGTH
    const at = (f) => back + f
    const wheels = car ? [0.8, 2, 7.9, 9.1] : [1, 2.3, 3.6, 6.4, 7.7, 9]
    for (const f of wheels) {
      for (const x of [-0.75, 0.75]) {
        model.x = x
        box(0.1, at(f), at(f + 1.05), 0.04, car ? 0.45 : 0.6, 0.09)
      }
    }
  }
  const at = (f) => f - CAR_LENGTH
  const nose = (f, y, w) => [at(f), y, w]
  model.x = 0
  part(0.1, nose(9.4, 0.12, 1.4), nose(CAR_LENGTH, 0.12, 0.7), nose(10.6, 0.85, 1.1), nose(9.4, 0.85, 1.4)) // plough
  box(0.1, at(3.7), at(10.5), 0.6, 0.85, 1.4) // walkway
  box(0.1, at(3.7), at(10.5), 0.85, 2.35, 1.05) // body
  part(0.1, nose(3.7, 2.35, 1.05), nose(10.5, 2.35, 1.05), nose(10.3, 2.75, 0.6), nose(3.7, 2.75, 0.6))
  for (const f of [4.4, 6.4]) box(0.1, at(f), at(f + 0.9), 2.75, 3, 0.35) // vents
  box(0.1, at(9), at(9.7), 2.75, 3.3, 0.28) // chimney
  for (const x of [-0.6, 0.6]) {
    model.x = x
    box(0.1, at(10.5), at(10.7), 1.5, 1.9, 0.2) // lamps
  }
  model.x = 0
  box(0.1, at(-0.03), at(0), 1.65, 2.05, 0.2) // BUTTON in src/train.blood, at the end of the passage
  box(0.1, at(-0.08), at(-0.03), 1.76, 1.94, 0.09)
  return alongTrack(model)
}

// Rails and sleepers, flat enough to walk over without noticing.
function trackMesh() {
  const model = modeller()
  for (let f = -TRACK_END; f < TRACK_END; f += 1.5) model.box(0.1, f, f + 0.35, 0, 0.025, 1.25)
  for (const x of [-0.75, 0.75]) {
    model.x = x
    model.box(0.1, -TRACK_END, TRACK_END, 0.03, 0.09, 0.05)
  }
  return alongTrack(model)
}

// The plane on the figure shader's arm bone, open at the top for its pilot. Heights are above the ground it stands on.
const PLANE_PIVOT = 0.9
function planeModel() {
  const model = modeller()
  Object.assign(model, { bone: 2, light: 1 })
  const at = (y) => y - PLANE_PIVOT
  return { model, at, box: (tone, f0, f1, y0, y1, w) => model.box(tone, f0, f1, at(y0), at(y1), w) }
}

function planeMesh() {
  const { model, at, box } = planeModel()
  box(0.22, -0.5, 1.5, 0.45, 1.1, 0.45) // body
  model.part(0.22, [-2.6, at(0.85), 0.12], [-0.5, at(0.45), 0.45], [-0.5, at(1.1), 0.45], [-2.6, at(1.1), 0.12])
  model.part(0.16, [1.5, at(0.45), 0.45], [2.1, at(0.6), 0.28], [2.1, at(1), 0.28], [1.5, at(1.1), 0.45]) // nose
  box(0.4, 2.1, 2.3, 0.72, 0.88, 0.08)
  box(0.3, -0.1, 1, 0.6, 0.7, 2.7) // wings
  box(0.3, -2.6, -2.1, 1, 1.06, 0.95)
  model.part(0.3, [-2.6, at(1.1), 0.03], [-1.9, at(1.1), 0.03], [-2.3, at(1.75), 0.03], [-2.6, at(1.75), 0.03]) // fin
  box(0.4, 0.85, 0.89, 1.1, 1.18, 0.3) // windshield
  for (const x of [-0.6, 0.6]) {
    model.x = x
    box(0.1, 0.55, 1.05, 0, 0.42, 0.07)
    box(0.18, 0.75, 0.85, 0.3, 0.62, 0.03)
  }
  return new Float32Array(model.out)
}

// Only to be seen while it stands.
function propellerMesh() {
  const { model, box } = planeModel()
  box(0.3, 2.18, 2.22, 0.1, 1.5, 0.05)
  return new Float32Array(model.out)
}

// Thigh and knee angles that put the ankle "forward" of and "down" from the hip.
function bendLeg(forward, down) {
  const reach = Math.hypot(forward, down)
  const knee = Math.PI - Math.acos((THIGH ** 2 + SHIN ** 2 - reach ** 2) / (2 * THIGH * SHIN))
  return [Math.atan2(forward, down) + Math.acos((THIGH ** 2 + reach ** 2 - SHIN ** 2) / (2 * THIGH * reach)), knee]
}

function figureMesh(gunParts) {
  const model = modeller()
  const { box, part, limb } = model

  box(0.3, -0.1, 0.1, -0.07, 0.1, 0.15, 0.13)                                                 // hips
  part(0.38, [-0.09, 0.1, 0.125], [0.09, 0.1, 0.125], [0.13, 0.27, 0.19], [-0.12, 0.27, 0.19]) // belly
  part(0.5, [-0.12, 0.27, 0.19], [0.13, 0.27, 0.19], [0.1, 0.52, 0.21], [-0.12, 0.52, 0.21])  // chest
  part(0.55, [-0.12, 0.52, 0.21], [0.1, 0.52, 0.21], [0.05, 0.59, 0.08], [-0.07, 0.59, 0.08]) // collar
  part(0.3, [-0.21, 0.22, 0.1], [-0.12, 0.18, 0.13], [-0.12, 0.5, 0.13], [-0.2, 0.46, 0.1])   // back plate

  model.bone = 1
  box(0.25, -0.05, 0.04, -0.04, 0.05, 0.05)                                                   // neck
  part(0.48, [-0.09, 0.05, 0.075], [0.1, 0.02, 0.05], [0.13, 0.13, 0.095], [-0.12, 0.13, 0.095]) // jaw
  part(0.95, [-0.05, 0.13, 0.099], [0.136, 0.13, 0.099], [0.128, 0.18, 0.099], [-0.03, 0.18, 0.099]) // visor
  box(0.4, -0.12, 0.12, 0.13, 0.18, 0.092)                                                    // behind it
  part(0.55, [-0.12, 0.18, 0.095], [0.128, 0.18, 0.095], [0.06, 0.29, 0.055], [-0.09, 0.29, 0.055]) // crown

  model.bone = 2
  for (const side of [-1, 1]) {
    model.x = side * 0.265
    part(0.6, [-0.08, -0.08, 0.07], [0.08, -0.08, 0.07], [0.06, 0.05, 0.05], [-0.06, 0.05, 0.05]) // shoulder
  }
  model.x = 0
  limb(0.42, [0.27, -0.06, 0], [0.28, -0.29, -0.01], 0.045, 0.04)
  limb(0.5, [0.28, -0.28, -0.03], [0.12, -0.17, 0.15], 0.042, 0.032)
  limb(0.42, [-0.27, -0.06, 0.02], [-0.21, -0.23, 0.18], 0.045, 0.04)
  limb(0.5, [-0.22, -0.23, 0.16], [0.08, -0.11, 0.4], 0.042, 0.032);
  [model.x, model.y, model.f, model.scale] = HELD
  model.light = 0.8
  gunParts(model)
  Object.assign(model, { x: 0, y: 0, f: 0, scale: 1, light: 1 })

  for (const thigh of [3, 6]) {
    model.bone = thigh
    part(0.42, [-0.055, -0.44, 0.052], [0.065, -0.44, 0.052], [0.085, 0.03, 0.08], [-0.085, 0.03, 0.08])
    model.bone = thigh + 1
    part(0.55, [-0.02, -0.07, 0.058], [0.085, -0.05, 0.05], [0.08, 0.06, 0.05], [-0.02, 0.06, 0.058]) // knee
    part(0.45, [-0.045, -0.38, 0.042], [0.045, -0.38, 0.042], [0.06, 0.02, 0.055], [-0.065, 0.02, 0.055])
    model.bone = thigh + 2
    part(0.32, [-0.08, -SOLE, 0.056], [0.15, -SOLE, 0.05], [0.06, 0.05, 0.045], [-0.07, 0.05, 0.05])
  }
  return new Float32Array(model.out)
}

// The arena's triangles as planes with the directions of their uv, to lay splats on.
function arenaFaces(vertices, count) {
  const faces = []
  for (let i = 0; i < count * 10; i += 30) {
    const v = (corner, field) => vertices[i + corner * 10 + field]
    const [u1, v1] = [v(1, 6) - v(0, 6), v(1, 7) - v(0, 7)]
    const [u2, v2] = [v(2, 6) - v(0, 6), v(2, 7) - v(0, 7)]
    const scale = 1 / (u1 * v2 - u2 * v1)
    const u = [0, 1, 2].map((k) => ((v(1, k) - v(0, k)) * v2 - (v(2, k) - v(0, k)) * v1) * scale)
    const w = [0, 1, 2].map((k) => ((v(2, k) - v(0, k)) * u1 - (v(1, k) - v(0, k)) * u2) * scale)
    const corner = [0, 1, 2].map((k) => v(0, k) - u[k] * v(0, 6) - w[k] * v(0, 7))
    faces.push({ corner, normal: [v(0, 3), v(0, 4), v(0, 5)], u, v: w, width: v(0, 8), height: v(0, 9) })
  }
  return faces
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

// Whether a passenger seen from `view` can get off onto the platform. Not near its end: a fast train would take them past it before they are out.
export const isAtPlatform = (view) => Math.abs(view[2] - TRACK_Z) < 3 && view[0] > PLATFORM[0] && view[0] < PLATFORM[1] - 10

/** The zoom that gives a field of view, in degrees across a 16:9 screen as in other games. */
export const fovZoom = (degrees) => Math.tan(FOV / 2) / (Math.tan(degrees * Math.PI / 360) * 9 / 16)

/** A fisheye lens: the same size as `zoom` in the middle, but more fits in towards the edges.
    `reach` is how much wider the camera has to see for it. */
export function createLens(zoom, aspect) {
  const half = Math.tan(FOV / 2) / zoom
  const size = [half * aspect, half]
  const corner = Math.hypot(...size)
  // Bends less where the corners would see too far to the side.
  let curve = FISHEYE_BEND
  while (curve < 1 && Math.atan(curve * corner) / curve > FISHEYE_LIMIT) curve += 0.01
  return { size, curve, reach: Math.tan(Math.atan(curve * corner) / curve) / corner }
}

/** Where on the screen the lens, if there is one, puts what the wide camera has at x, y; all from -1 to 1. */
export function bend(lens, x, y) {
  if (!lens) return [x, y]
  const flat = Math.hypot(x * lens.size[0], y * lens.size[1]) * lens.reach || 1e-4
  const by = Math.tan(lens.curve * Math.atan(flat)) / lens.curve / flat * lens.reach
  return [x * by, y * by]
}

export function createRenderer(canvas, vertices, count, trainParts) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' })
  if (!gl) throw Error('This game needs WebGL 2')

  const [world, figure, target, glow, splat, streak, gun, flashStar, grain, bent] =
    [WORLD, FIGURE, TARGET, GLOW, SPLAT, STREAK, GUN, FLASH, GRAIN, LENS].map((source) => compile(gl, source))
  const worldPrograms = [world, figure, target, glow, splat, streak]

  function buffer(data, usage) {
    const id = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, id)
    gl.bufferData(gl.ARRAY_BUFFER, data, usage)
    return id
  }
  // Float attributes packed in order; [location, size].
  function attributes(id, layout, divisor = 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, id)
    const stride = layout.reduce((sum, [, size]) => sum + size * 4, 0)
    let offset = 0
    for (const [location, size] of layout) {
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset)
      gl.vertexAttribDivisor(location, divisor)
      offset += size * 4
    }
  }
  function vertexArray(...sources) {
    const id = gl.createVertexArray()
    gl.bindVertexArray(id)
    for (const source of sources) attributes(...source)
    return id
  }

  const drop = dropMesh()
  const gunVertices = gunMesh(gunParts)
  const sniperVertices = gunMesh(sniperParts)
  const boltVertices = gunMesh(boltParts)
  const figureVertices = figureMesh(gunParts)
  const sniperFigureVertices = figureMesh(sniperParts)
  const pickupVertices = pickupMesh()
  const trainVertices = trainMesh(trainParts)
  const trackVertices = trackMesh()
  const planeVertices = planeMesh()
  const propellerVertices = propellerMesh()
  const faces = arenaFaces(vertices, count)
  const figures = new Float32Array(PLAYERS * FIGURE_FLOATS)
  const sniperFigures = new Float32Array(PLAYERS * FIGURE_FLOATS) // those holding a sniper, drawn with its mesh
  const pickupFigures = new Float32Array(PICKUPS * FIGURE_FLOATS)
  const planeFigures = new Float32Array(PLANES * FIGURE_FLOATS)
  const LAMPS = 3 + PLATFORM_LAMPS.length
  const pickupGlows = new Float32Array((PICKUPS + LAMPS) * 8) // and the lamps and button of the train, and the platform's lamps
  const splats = new Float32Array(SPLATS * SPLAT_FLOATS)
  const streaks = new Float32Array((DROPLETS + TRACERS) * STREAK_FLOATS)

  const targetBuffer = buffer(10 * 8 * 4, gl.DYNAMIC_DRAW)
  const figureBuffer = buffer(figures, gl.DYNAMIC_DRAW)
  const sniperFigureBuffer = buffer(sniperFigures, gl.DYNAMIC_DRAW)
  const pickupBuffer = buffer(pickupFigures, gl.DYNAMIC_DRAW)
  const planeBuffer = buffer(planeFigures, gl.DYNAMIC_DRAW)
  const pickupGlowBuffer = buffer(pickupGlows, gl.DYNAMIC_DRAW)
  const splatBuffer = buffer(splats, gl.DYNAMIC_DRAW)
  const streakBuffer = buffer(streaks, gl.DYNAMIC_DRAW)
  const targetInstances = [targetBuffer, [[2, 4], [3, 4]], 1]

  const worldArray = vertexArray([buffer(vertices, gl.STATIC_DRAW), [[0, 3], [1, 3], [2, 4]]])
  const modelLayout = [[0, 3], [1, 3], [2, 4], [3, 1], [4, 1]]
  const trainArray = vertexArray([buffer(trainVertices, gl.STATIC_DRAW), modelLayout])
  const trackArray = vertexArray([buffer(trackVertices, gl.STATIC_DRAW), modelLayout])
  const figureLayout = [[5, 4], [6, 4], [7, 4], [8, 3]]
  const figureArray = vertexArray([buffer(figureVertices, gl.STATIC_DRAW), modelLayout], [figureBuffer, figureLayout, 1])
  const sniperFigureArray = vertexArray([buffer(sniperFigureVertices, gl.STATIC_DRAW), modelLayout], [sniperFigureBuffer, figureLayout, 1])
  const pickupArray = vertexArray([buffer(pickupVertices, gl.STATIC_DRAW), modelLayout], [pickupBuffer, figureLayout, 1])
  const planeArray = vertexArray([buffer(planeVertices, gl.STATIC_DRAW), modelLayout], [planeBuffer, figureLayout, 1])
  const propellerArray = vertexArray([buffer(propellerVertices, gl.STATIC_DRAW), modelLayout], [planeBuffer, figureLayout, 1])
  const pickupGlowArray = vertexArray([pickupGlowBuffer, [[2, 4], [3, 4]], 1])
  const targetArray = vertexArray([buffer(drop, gl.STATIC_DRAW), [[0, 3], [1, 3]]], targetInstances)
  const glowArray = vertexArray(targetInstances)
  const splatArray = vertexArray([splatBuffer, [[0, 4], [1, 4], [2, 4], [3, 4]], 1])
  const streakArray = vertexArray([streakBuffer, [[0, 4], [1, 4]], 1])
  const gunArray = vertexArray([buffer(gunVertices, gl.STATIC_DRAW), modelLayout])
  const sniperArray = vertexArray([buffer(sniperVertices, gl.STATIC_DRAW), modelLayout])
  const boltArray = vertexArray([buffer(boltVertices, gl.STATIC_DRAW), modelLayout])
  const emptyArray = vertexArray()

  gl.clearColor(10 / 255, 10 / 255, 10 / 255, 1)
  gl.enable(gl.DEPTH_TEST)
  gl.depthFunc(gl.LEQUAL)
  gl.polygonOffset(-2, -2)

  const droplets = Array.from({ length: DROPLETS }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, age: 1, life: 1 }))
  const tracers = Array.from({ length: TRACERS }, () => ({ from: [0, 0, 0], to: [0, 0, 0], age: 1, life: 1, width: 0 }))
  // What each player's figure needs from one frame to the next.
  const bodies = Array.from({ length: PLAYERS }, () => ({ shown: false, height: HIP, crouch: 0, stride: 0, way: 1, run: 0, air: 0, legYaw: 0, flash: 0, seed: 0, safeUntil: 0, heading: Math.PI / 2 }))
  const projection = new Float32Array(16)
  const pose = new Float32Array(16)
  pose[0] = pose[5] = pose[10] = pose[15] = 1
  const boltPose = new Float32Array(pose) // the bolt, pulled back and turned within the gun
  const muzzle = [0, 0, -1] // in view space, for the gun's projection

  let aspect = 1
  let parkedCount = 0 // planes in the hangar, in sight
  let time = 0
  let nextSplat = 0
  let splatCount = 0
  let nextDroplet = 0
  let nextOwnTracer = 0
  let nextTracer = 0
  let lastSlot = -1
  let recoil = 0
  let sniper = false // my own gun is one
  let lowered = 0 // 1 while reloading
  let flash = 0
  let flashSeed = 0
  let stride = 0
  let bob = 0
  let swayX = 0
  let swayY = 0
  let lastYaw = NaN
  let lastPitch = 0

  // quality is 'low', 'medium' or 'high': how many pixels are drawn, and whether there is grain.
  let grainy = true
  let wideScale = 1 // of the picture for the fisheye
  function resize(touch, quality) {
    const most = { low: LOW_PIXEL_RATIO, medium: MEDIUM_PIXEL_RATIO, high: touch ? TOUCH_PIXEL_RATIO : MAX_PIXEL_RATIO }[quality]
    const ratio = Math.min(devicePixelRatio, most)
    grainy = quality !== 'low'
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio))
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    aspect = width / height
    wideScale = Math.min(FISHEYE_SCALE[quality], Math.sqrt((touch ? TOUCH_FISHEYE_PIXELS : FISHEYE_PIXELS) / (width * height)), mostPixels / Math.max(width, height))
    const focal = 1 / Math.tan(GUN_FOV / 2)
    const [near, far] = [0.02, 5]
    projection[0] = focal / aspect
    projection[5] = focal
    projection[10] = (far + near) / (near - far)
    projection[11] = -1
    projection[14] = 2 * far * near / (near - far)
    return aspect
  }

  // What the world is drawn into for the fisheye, made when it is first on and again when the size changes.
  const mostPixels = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))
  const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic')
  let wide = null
  function widePicture() {
    const width = Math.round(canvas.width * wideScale)
    const height = Math.round(canvas.height * wideScale)
    if (wide?.width === width && wide.height === height) return wide
    dropWide()
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES))
    const store = (attachment, format) => {
      const id = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, id)
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, id)
      return id
    }
    const drawn = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, drawn)
    const stores = [store(gl.COLOR_ATTACHMENT0, gl.RGBA8), store(gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24)]
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    // Towards the edges it is shrunk, and thin lines would flicker without the smaller copies.
    gl.texStorage2D(gl.TEXTURE_2D, 4, gl.RGBA8, width, height)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4)
    const resolved = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, resolved)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    wide = { width, height, drawn, stores, texture, resolved }
    return wide
  }

  function dropWide() {
    if (!wide) return
    for (const id of [wide.drawn, wide.resolved]) gl.deleteFramebuffer(id)
    for (const id of wide.stores) gl.deleteRenderbuffer(id)
    gl.deleteTexture(wide.texture)
    wide = null
  }

  // Puts the wide picture on the screen, bent.
  function drawBent({ size, curve, reach }) {
    const { width, height, drawn, texture, resolved } = wide
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.useProgram(bent.program)
    gl.uniform2fv(bent.uniforms.size, size)
    gl.uniform1f(bent.uniforms.curve, curve)
    gl.uniform1f(bent.uniforms.reach, reach)
    gl.bindVertexArray(emptyArray)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
  }

  // Keeps the splat on the arena face under it.
  function addSplat(x, y, z, nx, ny, nz) {
    const at = nextSplat * SPLAT_FLOATS
    nextSplat = (nextSplat + 1) % SPLATS
    splatCount = Math.min(splatCount + 1, SPLATS)

    let axis = Math.abs(ny) > 0.9 ? [1, 0, 0] : [nz, 0, -nx]
    let bounds = [9, 9, 9, 9]
    for (const { corner, normal, u, v, width, height } of faces) {
      if (dot(normal, [nx, ny, nz]) < 0.99) continue
      const p = [x - corner[0], y - corner[1], z - corner[2]]
      if (Math.abs(dot(p, normal)) > 0.02) continue
      const [s, t] = [dot(p, u), dot(p, v)]
      if (s < -0.01 || t < -0.01 || s > width + 0.01 || t > height + 0.01) continue
      // The shader's second axis is cross(normal, axis), which may point against v.
      const same = dot([ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]], v) > 0
      axis = u
      bounds = same ? [s, t, width - s, height - t] : [s, height - t, width - s, t]
      break
    }

    const radius = 0.3 + 0.35 * Math.random() ** 2
    splats.set([x, y, z, radius, nx, ny, nz, time, ...axis, Math.random(), ...bounds.map((b) => Math.max(b, 0))], at)
    gl.bindBuffer(gl.ARRAY_BUFFER, splatBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, at * 4, splats, at, SPLAT_FLOATS)
  }

  // Height of the highest floor at or below a point.
  function floorUnder(x, y, z) {
    let floor = 0
    for (const { corner, normal, u, v, width, height } of faces) {
      if (normal[1] < 0.99 || corner[1] > y + 0.1 || corner[1] <= floor) continue
      const p = [x - corner[0], 0, z - corner[2]]
      const [s, t] = [dot(p, u), dot(p, v)]
      if (s >= 0 && t >= 0 && s <= width && t <= height) floor = corner[1]
    }
    return floor
  }

  // Droplets fly from around a point, pushed along (dx, dy, dz).
  function burst(amount, x, y, z, dx, dy, dz, spread, speed, size) {
    for (let i = 0; i < amount; i++) {
      const d = droplets[nextDroplet]
      nextDroplet = (nextDroplet + 1) % DROPLETS
      const angle = Math.random() * 2 * Math.PI
      const up = Math.random() * 2 - 1
      const flat = Math.sqrt(1 - up * up)
      const [ox, oy, oz] = [Math.cos(angle) * flat, up, Math.sin(angle) * flat]
      const fast = speed * (0.1 + 0.9 * Math.random())
      d.x = x + ox * spread
      d.y = y + oy * spread
      d.z = z + oz * spread
      d.vx = (ox + dx) * fast
      d.vy = (oy + dy) * fast + 1.5
      d.vz = (oz + dz) * fast
      d.size = size * (0.35 + Math.random() ** 2)
      d.age = 0
      d.life = 0.5 + 0.6 * Math.random()
    }
  }

  function ownMuzzle(view, zoom, lens) {
    const [sy, cy, sp, cp] = [Math.sin(view[3]), Math.cos(view[3]), Math.sin(view[4]), Math.cos(view[4])]
    // Same place on screen, but seen through the world's projection.
    let scale = Math.tan(FOV / 2) / Math.tan(GUN_FOV / 2) / zoom
    if (lens) {
      const r = Math.hypot(muzzle[0], muzzle[1]) * scale / -muzzle[2] || 1e-4
      scale *= Math.tan(Math.atan(lens.curve * r) / lens.curve) / r
    }
    const [x, y, z] = [muzzle[0] * scale, muzzle[1] * scale, muzzle[2]]
    return [
      view[0] + x * cy + y * sy * sp + z * sy * cp,
      view[1] + y * cp - z * sp,
      view[2] - x * sy + y * cy * sp + z * cy * cp,
    ]
  }

  // The torso follows the look a little and leans into a run.
  const torsoPitch = (pitch, { crouch, run, legYaw, way }) =>
    pitch * (0.2 - 0.1 * crouch) - 0.42 * crouch - 0.12 * (1 - crouch) * run * Math.cos(legYaw) * way

  // The figure shader's arm bone, for the muzzle.
  function figureMuzzle(players, slot) {
    const at = slot * PLAYER_FLOATS
    const [yaw, pitch] = [players[at + 6], players[at + 7]]
    const [sp, cp] = [Math.sin(pitch), Math.cos(pitch)]
    const lean = torsoPitch(pitch, bodies[slot])
    const [right, up, forward, scale] = HELD
    const end = players[at + SNIPER] > 0 ? SNIPER_MUZZLE : MUZZLE
    const [y, z] = [up + end[1] * scale, end[2] * scale - forward]
    const back = CROUCH_BACK * bodies[slot].crouch + SHOULDER * Math.sin(lean) + 0.26 * Math.min(sp, 0) + y * sp + z * cp
    return [
      players[at] + right * Math.cos(yaw) + back * Math.sin(yaw),
      players[at + 1] + bodies[slot].height + SHOULDER * Math.cos(lean) + y * cp - z * sp,
      players[at + 2] - right * Math.sin(yaw) + back * Math.cos(yaw),
    ]
  }

  // A sniper's shot is thicker and stays longer.
  function addTracer(own, from, event, heavy) {
    const tracer = tracers[own ? nextOwnTracer : OWN_TRACERS + nextTracer]
    if (own) nextOwnTracer = (nextOwnTracer + 1) % OWN_TRACERS
    else nextTracer = (nextTracer + 1) % (TRACERS - OWN_TRACERS)
    for (let i = 0; i < 3; i++) {
      tracer.from[i] = from[i]
      tracer.to[i] = event[1 + i]
    }
    tracer.age = 0
    tracer.life = heavy ? SNIPER_TRACER_SECONDS : TRACER_SECONDS
    tracer.width = heavy ? 0.032 : 0.016
  }

  function killPlayer(event, players) {
    let [, x, y, z] = event
    const at = event[9] * PLAYER_FLOATS
    let size = 1
    // From the whole body if it is still there, or else around the hit.
    if (players[at + 15] > 0) {
      [x, y, z] = players.subarray(at, at + 3)
      size = 1 - players[at + 16] / 3
    } else y -= 1
    for (const height of [0.4, 0.9, 1.3, 1.6]) burst(34, x, y + height * size, z, 0, 0.25, 0, 0.3, 7, 0.07)
    for (let i = 0; i < 5; i++) {
      const [sx, sz] = [x + (Math.random() - 0.5) * 1.8, z + (Math.random() - 0.5) * 1.8]
      addSplat(sx, floorUnder(sx, y, sz), sz, 0, 1, 0)
    }
  }

  function onEvent(event, { slot, view, players, zoom, lens }) {
    const [kind, x, y, z, nx, ny, nz, , shooter, victim, confirm] = event
    if (kind === 8) {
      if (victim >= 0) {
        bodies[victim].shown = false
        bodies[victim].safeUntil = time + SPAWN_SAFE_SECONDS
      }
      return
    }
    if (kind === 5) {
      burst(10, x, y, z, 0, 0, 0, 0.3, 2.5, 0.03)
      return
    }
    if (kind === 10) return // the pickup is gone from the next frame's list
    if (shooter >= 0 && !confirm) {
      if (shooter === slot) {
        const heavy = view[15] > 0
        recoil = heavy ? 2.2 : 1
        flash = 1
        flashSeed = Math.random()
        addTracer(true, ownMuzzle(view, zoom, lens), event, heavy)
      } else if (players[shooter * PLAYER_FLOATS + 15] > 0) {
        bodies[shooter].flash = 1
        bodies[shooter].seed = Math.random()
        addTracer(false, figureMuzzle(players, shooter), event, players[shooter * PLAYER_FLOATS + SNIPER] > 0)
      }
    }
    if (kind === 1) addSplat(x, y, z, nx, ny, nz)
    if (kind === 3) burst(16, x, y, z, nx * 0.8, ny * 0.8, nz * 0.8, 0.05, 4, 0.045)
    if (kind === 4) burst(64, x - nx * 0.4, y - ny * 0.4, z - nz * 0.4, 0, 0.2, 0, 0.35, 8, 0.06)
    if (kind === 6) burst(22, x, y, z, nx * 0.9, ny * 0.9 + 0.1, nz * 0.9, 0.06, 4.5, 0.05)
    if (kind === 7) killPlayer(event, players)
  }

  // Animates and packs the living players except "slot"; returns how many there are with each gun.
  function updateFigures(players, teams, slot, seconds) {
    let plain = 0
    let heavy = 0
    for (let i = 0; i < PLAYERS; i++) {
      const body = bodies[i]
      const p = i * PLAYER_FLOATS
      if (i === slot || !(players[p + 15] > 0 && players[p + 10] > 0)) {
        body.shown = false
        body.flash = 0
        continue
      }
      const yaw = players[p + 6]
      const [vx, vz] = [players[p + 3], players[p + 5]]
      // Pilots sit in the plane, as if crouching.
      const flying = players[p + PLANE] > 0
      const speed = flying ? 0 : Math.hypot(vx, vz)
      // Legs turn towards the movement, at most sideways; beyond that they run backwards.
      const forward = -vx * Math.sin(yaw) - vz * Math.cos(yaw)
      const left = -vx * Math.cos(yaw) + vz * Math.sin(yaw)
      const way = forward < -0.2 * speed ? -1 : 1
      const legYaw = speed > 0.3 ? Math.max(-1.1, Math.min(1.1, Math.atan2(left * way, forward * way))) : 0
      const [run, air] = [Math.min(speed / 7, 1), players[p + 8] > 0 || flying ? 0 : 1]
      // Rounded, because the legs shorten slowly at first when they bend.
      const crouch = flying ? 1 : Math.sin(players[p + 16] * Math.PI / 2)
      const follow = body.shown ? 1 - Math.exp(-seconds * 14) : 1
      body.shown = true
      body.way = way
      body.crouch = crouch
      body.run += (run - body.run) * follow
      body.air += (air - body.air) * follow
      body.legYaw += (legYaw - body.legYaw) * follow
      body.stride = (body.stride + way * Math.min(speed, 12) * seconds * (1.9 + 3.1 * crouch)) % (2 * Math.PI)

      // Thigh and knee angles: a stance that turns into a run, mixed with a tucked jump.
      const swing = Math.sin(body.stride)
      const lift = Math.cos(body.stride) * way
      const mix = (ground, jump) => ground + (jump - ground) * body.air
      const stance = 0.13 * (1 - body.run)
      const standing = [
        mix(stance + body.run * 0.72 * swing, 0.95),
        mix(stance + body.run * (0.3 + 1.1 * Math.max(lift, 0)), 1.5),
        mix(-stance * 0.6 - body.run * 0.72 * swing, 0.1),
        mix(stance + body.run * (0.3 + 1.1 * Math.max(-lift, 0)), 1),
      ]
      // Crouched: down on the right knee, or short low steps.
      const walk = Math.min(body.run * 7, 1)
      const down = CROUCH_HIP - SOLE
      const ahead = 0.3 + (CROUCH_BACK - 0.3) * walk
      const [leftThigh, leftKnee] = bendLeg(ahead + 0.24 * walk * swing, down - 0.09 * walk * Math.max(lift, 0))
      const [rightThigh, rightKnee] = bendLeg(CROUCH_BACK - 0.24 * walk * swing, down - 0.09 * walk * Math.max(-lift, 0))
      const crouched = [leftThigh, leftKnee, 0.95 + (rightThigh - 0.95) * walk, 2.4 + (rightKnee - 2.4) * walk]
      const legs = standing.map((angle, k) => angle + (crouched[k] - angle) * crouch)
      // The lower foot stands on the ground.
      const leg = (thigh, knee) => THIGH * Math.cos(thigh) + SHIN * Math.cos(thigh - knee) + SOLE
      body.height = mix(Math.max(leg(legs[0], legs[1]), leg(legs[2], legs[3])), HIP + (CROUCH_HIP - HIP) * crouch)

      const sniping = players[p + SNIPER] > 0
      const out = sniping ? sniperFigures : figures
      const at = (sniping ? heavy++ : plain++) * FIGURE_FLOATS
      out[at] = players[p] + Math.sin(yaw) * CROUCH_BACK * crouch
      out[at + 1] = players[p + 1] + body.height + (flying ? 0.35 : 0)
      out[at + 2] = players[p + 2] + Math.cos(yaw) * CROUCH_BACK * crouch
      out[at + 3] = yaw
      out[at + 4] = players[p + 7]
      out[at + 5] = torsoPitch(players[p + 7], body)
      out[at + 6] = body.legYaw
      out[at + 7] = time < body.safeUntil ? -1 : players[p + 14]
      out.set(legs, at + 8)
      // Boots go along with the shins; crouched they are flat, except the one behind the knee.
      out[at + 12] = (legs[0] - legs[1]) * (1 - crouch)
      out[at + 13] = (legs[2] - legs[3]) * (1 - crouch) - 1.2 * (1 - walk) * crouch
      out[at + 14] = teams ? teams[i] + 1 : 0
    }
    return [plain, heavy]
  }

  // The plane in the hangar comes first, then those that fly, my own too; returns how many there are.
  function updatePlanes(players, teams, parked, view) {
    let count = 0
    const put = (x, y, z, yaw, pitch, team) => {
      const at = count++ * FIGURE_FLOATS
      planeFigures.fill(0, at, at + FIGURE_FLOATS)
      planeFigures.set([x, y + PLANE_PIVOT - SHOULDER, z, yaw, pitch], at)
      planeFigures[at + 14] = team + 1
    }
    // Figures are seen farther than walls: from the arena it would give the hangar away.
    if (parked && Math.hypot(PLANE_AT[0] - view[0], PLANE_AT[2] - view[2]) < 60) put(...PLANE_AT, Math.PI / 2, 0, -1)
    parkedCount = count
    for (let i = 0; i < PLAYERS && count < PLANES; i++) {
      const p = i * PLAYER_FLOATS
      const body = bodies[i]
      if (!(players[p + PLANE] > 0 && players[p + 10] > 0)) {
        body.heading = Math.PI / 2
        continue
      }
      // It points where it goes, not where the pilot looks.
      const [vx, vy, vz] = players.subarray(p + 3, p + 6)
      const flat = Math.hypot(vx, vz)
      if (flat > 0.5) body.heading = Math.atan2(-vx, -vz)
      put(players[p], players[p + 1], players[p + 2], body.heading, flat > 0.5 ? Math.atan2(vy, flat) : 0, teams ? teams[i] : -1)
    }
    return count
  }

  // Each present pickup hovers and turns over its spot; returns how many there are.
  function updatePickups(pickups) {
    let count = 0
    for (let i = 0; i < Math.min(pickups.length / PICKUP_FLOATS, PICKUPS); i++) {
      const p = i * PICKUP_FLOATS
      if (pickups[p + 3] !== 1) continue
      const y = pickups[p + 1] + 0.4 + 0.06 * Math.sin(time * 2 + i)
      const pulse = 0.5 + 0.5 * Math.sin(time * 3 + i)
      const at = count * FIGURE_FLOATS
      pickupFigures.fill(0, at, at + FIGURE_FLOATS)
      // The arm bone's joint is a shoulder's height above the hip.
      pickupFigures.set([pickups[p], y - SHOULDER, pickups[p + 2], time * 0.9 + i * 1.7], at)
      pickupFigures[at + 7] = 0.12 * pulse
      pickupGlows.set([pickups[p], y, pickups[p + 2], 0.5, 1, 1, 0.3 * pulse, 1], count * 8)
      count++
    }
    return count
  }

  // The lamps of the train, its button and the platform, after the pickups' glows; returns how many there are of all.
  function addLamps(count, train, rushing, view) {
    // Only for those who are out there: glows are seen farther than walls, and would give the hangar away.
    if (view[0] > 100) {
      for (const [x, y, z, size] of PLATFORM_LAMPS) {
        // A wave of light that runs along with the train.
        const wave = Math.max(0, Math.sin(time * 5 - x * 0.35)) ** 4
        pickupGlows.set([x, y, z, size, 1, 1, 1.2 + 1.6 * wave, 1], count++ * 8)
      }
    }
    if (Number.isNaN(train)) return count
    const { turned, front } = onTrack(train)
    const put = (along, y, side, size, light) => {
      const at = turned ? [TRACK_X + side, y, front + along] : [front + along, y, TRACK_Z + side]
      pickupGlows.set([...at, size, 1, 1, light, 1], count++ * 8)
    }
    for (const side of [-0.6, 0.6]) put(-0.2, 1.7, side, 0.7, 1.4)
    put(-CAR_LENGTH - 0.12, 1.85, 0, rushing ? 0.24 : 0.16, rushing ? 2.4 : 1.2 + 0.4 * Math.sin(time * 4))
    return count
  }

  function resetGun() {
    recoil = lowered = flash = bob = swayX = swayY = lastPitch = 0
    lastYaw = NaN
  }

  function moveGun(view, seconds, aim) {
    const turn = view[3] - lastYaw
    const yaw = Math.atan2(Math.sin(turn), Math.cos(turn)) || 0 // 0 on the first frame
    const pitch = Number.isNaN(lastYaw) ? 0 : view[4] - lastPitch
    lastYaw = view[3]
    lastPitch = view[4]
    if (seconds > 0) {
      const limit = (value) => Math.max(-1, Math.min(1, value))
      const follow = 1 - Math.exp(-seconds * 12)
      swayX += (limit(yaw / seconds * 0.12) - swayX) * follow
      swayY += (limit(pitch / seconds * 0.12) - swayY) * follow
      bob += (Math.min(view[5] / 6, 1.4) * view[6] - bob) * follow
      stride += Math.min(view[5], 12) * seconds * 1.5
      recoil *= Math.exp(-seconds * (sniper ? 8 : 13)) // a heavier gun settles slower
      lowered += ((view[14] > 0.2 ? 1 : 0) - lowered) * follow // back up just before it is done
      flash = Math.max(0, flash - seconds / FLASH_SECONDS)
    }

    const crouch = view[12]
    // Working the bolt: the gun rolls its handle up into view and dips, and is back when it can fire.
    const progress = boltProgress(view)
    const working = progress < 1 ? Math.sin(Math.PI * smooth((progress - 0.06) / 0.9)) : 0
    // Aiming brings the sights in front of the eye and calms everything down.
    const hip = 1 - aim
    const calm = 1 - 0.8 * aim
    const a = (0.1 + crouch * 0.025) * hip - swayX * 0.07 * calm + working * 0.08
    const b = 0.05 * hip - swayY * 0.06 * calm + recoil * 0.1 * calm - lowered * 0.5 + working * 0.07
    const c = working * 0.38 + (bump(progress, BOLT_OPEN + 0.02, 0.05) - bump(progress, BOLT_CLOSED + 0.01, 0.05)) * 0.04
    const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)]
    // Turned by a and b, then rolled by c around the gun's own length.
    const right = [ca, 0, -sa]
    const up = [sa * sb, cb, ca * sb]
    for (let i = 0; i < 3; i++) {
      pose[i] = right[i] * cc + up[i] * sc
      pose[4 + i] = up[i] * cc - right[i] * sc
    }
    pose[8] = sa * cb; pose[9] = -sb; pose[10] = ca * cb
    pose[12] = 0.34 * Math.min(1, aspect / 1.5) * hip + (Math.sin(stride) * bob * 0.008 + swayX * 0.02) * calm - working * 0.05
    pose[13] = -0.32 * hip - (sniper ? SNIPER_SIGHT : SIGHT) * aim + (Math.sin(stride * 2) * bob * 0.006 - swayY * 0.015) * calm - crouch * 0.015 * hip - lowered * 0.1 - working * 0.05
    pose[14] = -0.42 + recoil * 0.055 + working * 0.03
    moveBolt(progress)
    const end = sniper ? SNIPER_MUZZLE : MUZZLE
    for (let i = 0; i < 3; i++) {
      muzzle[i] = pose[i] * end[0] + pose[4 + i] * end[1] + pose[8 + i] * end[2] + pose[12 + i]
    }
  }

  // The bolt in the gun's pose: turned up around its axis, then pulled back along the gun.
  function moveBolt(progress) {
    const turn = boltTurn(progress) * 1.1
    const [s, c] = [Math.sin(turn), Math.cos(turn)]
    const local = [BOLT_Y * s, BOLT_Y * (1 - c), boltPull(progress) * BOLT_BACK]
    for (let i = 0; i < 3; i++) {
      boltPose[i] = pose[i] * c + pose[4 + i] * s
      boltPose[4 + i] = pose[4 + i] * c - pose[i] * s
      boltPose[8 + i] = pose[8 + i]
      boltPose[12 + i] = pose[12 + i] + pose[i] * local[0] + pose[4 + i] * local[1] + pose[8 + i] * local[2]
    }
  }

  // Moves droplets and tracers and packs the live ones; returns how many there are.
  function updateStreaks(seconds) {
    let at = 0
    for (const d of droplets) {
      d.age += seconds
      if (d.age >= d.life) continue
      d.vy -= GRAVITY * seconds
      d.x += d.vx * seconds
      d.y += d.vy * seconds
      d.z += d.vz * seconds
      if (d.y < 0) { d.age = d.life; continue }
      const trail = 0.028
      streaks[at] = d.x - d.vx * trail
      streaks[at + 1] = d.y - d.vy * trail
      streaks[at + 2] = d.z - d.vz * trail
      streaks[at + 3] = d.size * (1 - (d.age / d.life) ** 3)
      streaks[at + 4] = d.x
      streaks[at + 5] = d.y
      streaks[at + 6] = d.z
      streaks[at + 7] = 0
      at += STREAK_FLOATS
    }
    for (const t of tracers) {
      const age = t.age / t.life
      if (age >= 1) continue
      for (let i = 0; i < 3; i++) {
        streaks[at + i] = t.from[i] + (t.to[i] - t.from[i]) * age * age
        streaks[at + 4 + i] = t.to[i]
      }
      streaks[at + 3] = t.width * (1 - age)
      streaks[at + 7] = 1
      at += STREAK_FLOATS
      t.age += seconds // after packing, so that every tracer is drawn at least once
    }
    return at / STREAK_FLOATS
  }

  function drawFlash(matrix, position, right, up, strength, seed) {
    const { uniforms } = flashStar
    gl.uniformMatrix4fv(uniforms.camera, false, matrix)
    gl.uniform3fv(uniforms.muzzle, position)
    gl.uniform3fv(uniforms.right, right)
    gl.uniform3fv(uniforms.up, up)
    gl.uniform1f(uniforms.flash, strength)
    gl.uniform1f(uniforms.seed, seed)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  // pickups may be missing, from a server without them. plane is whether it is in the hangar, train where the front of the train is, rushing whether it goes fast.
  // teams has each player's, -1 for none.
  // With a lens, camera is the wide one.
  function draw({ camera, lens = null, view, players, targets, pickups = [], plane = false, train = NaN, rushing = false, teams = null, slot, seconds, aim }) {
    const step = Math.min(seconds, 0.1)
    const alive = slot >= 0 && view[10] > 0
    if (!alive || slot !== lastSlot) resetGun()
    lastSlot = slot
    sniper = view[15] > 0
    time += step
    const shownFlash = flash
    if (alive) moveGun(view, step, aim)
    const [figureCount, sniperFigureCount] = updateFigures(players, teams, slot, step)
    const pickupCount = updatePickups(pickups)
    const planeCount = updatePlanes(players, teams, plane, view)
    const glowCount = addLamps(pickupCount, train, rushing, view)
    const streakCount = updateStreaks(step)
    const targetCount = Math.min(targets.length >> 3, 10)

    gl.bindBuffer(gl.ARRAY_BUFFER, targetBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, targets, 0, targetCount * 8)
    for (const [id, data, used, floats] of [
      [figureBuffer, figures, figureCount, FIGURE_FLOATS],
      [sniperFigureBuffer, sniperFigures, sniperFigureCount, FIGURE_FLOATS],
      [pickupBuffer, pickupFigures, pickupCount, FIGURE_FLOATS],
      [planeBuffer, planeFigures, planeCount, FIGURE_FLOATS],
      [pickupGlowBuffer, pickupGlows, glowCount, 8],
    ]) {
      if (!used) continue
      gl.bindBuffer(gl.ARRAY_BUFFER, id)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, used * floats)
    }
    if (streakCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, streakBuffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, streaks, 0, streakCount * STREAK_FLOATS)
    }
    for (const { program, uniforms } of worldPrograms) {
      gl.useProgram(program)
      gl.uniformMatrix4fv(uniforms.camera, false, camera)
      gl.uniform3f(uniforms.eye, view[0], view[1], view[2])
    }

    if (lens) {
      const { drawn, width, height } = widePicture()
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawn)
      gl.viewport(0, 0, width, height)
    } else dropWide()

    gl.depthMask(true)
    gl.disable(gl.BLEND)
    gl.enable(gl.CULL_FACE)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    gl.useProgram(world.program)
    gl.uniform1f(world.uniforms.flash, shownFlash)
    gl.uniform1f(world.uniforms.shift, 0)
    gl.uniform1i(world.uniforms.turned, 0)
    gl.bindVertexArray(worldArray)
    gl.drawArrays(gl.TRIANGLES, 0, count)
    gl.bindVertexArray(trackArray)
    for (const turned of [0, 1]) {
      gl.uniform1i(world.uniforms.turned, turned)
      gl.drawArrays(gl.TRIANGLES, 0, trackVertices.length / 12)
    }
    if (!Number.isNaN(train)) {
      const { turned, front } = onTrack(train)
      gl.uniform1i(world.uniforms.turned, turned ? 1 : 0)
      gl.uniform1f(world.uniforms.shift, front)
      gl.bindVertexArray(trainArray)
      gl.drawArrays(gl.TRIANGLES, 0, trainVertices.length / 12)
    }

    gl.useProgram(figure.program)
    gl.bindVertexArray(figureArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, figureVertices.length / 12, figureCount)
    gl.bindVertexArray(sniperFigureArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, sniperFigureVertices.length / 12, sniperFigureCount)
    gl.bindVertexArray(pickupArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, pickupVertices.length / 12, pickupCount)
    gl.bindVertexArray(planeArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, planeVertices.length / 12, planeCount)
    gl.bindVertexArray(propellerArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, propellerVertices.length / 12, parkedCount)

    gl.useProgram(target.program)
    gl.bindVertexArray(targetArray)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, drop.length / 6, targetCount)

    // Everything see-through uses premultiplied alpha; alpha 0 adds light.
    gl.depthMask(false)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    gl.useProgram(splat.program)
    gl.uniform1f(splat.uniforms.time, time)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.bindVertexArray(splatArray)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, splatCount)
    gl.disable(gl.POLYGON_OFFSET_FILL)

    gl.useProgram(glow.program)
    gl.uniform3f(glow.uniforms.tint, 0.863, 0.122, 0.227)
    gl.bindVertexArray(glowArray)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, targetCount)
    // Pickups glow faintly white, to be found in the dark.
    gl.uniform3f(glow.uniforms.tint, 0.6, 0.6, 0.62)
    gl.bindVertexArray(pickupGlowArray)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, glowCount)

    gl.useProgram(streak.program)
    gl.bindVertexArray(streakArray)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, streakCount)

    gl.useProgram(flashStar.program)
    gl.uniform3f(flashStar.uniforms.eye, view[0], view[1], view[2])
    gl.bindVertexArray(emptyArray)
    for (let i = 0; i < PLAYERS; i++) {
      const body = bodies[i]
      if (!body.shown || body.flash <= 0) continue
      const [sy, cy, sp, cp] = [Math.sin(view[3]), Math.cos(view[3]), Math.sin(view[4]), Math.cos(view[4])]
      const from = figureMuzzle(players, i)
      const size = 1.3 + 0.05 * Math.hypot(from[0] - view[0], from[1] - view[1], from[2] - view[2])
      drawFlash(camera, from, [cy * size, 0, -sy * size], [sy * sp * size, cp * size, cy * sp * size], body.flash, body.seed)
      body.flash -= step / FLASH_SECONDS
    }

    // The gun is not bent: only the world is behind the lens.
    if (lens) drawBent(lens)

    // The gun gets a fresh depth buffer, so walls never cut into it. Through the scope it is out of sight.
    if (alive && !(sniper && aim > SCOPED)) {
      gl.depthMask(true)
      gl.disable(gl.BLEND)
      gl.enable(gl.CULL_FACE)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.useProgram(gun.program)
      gl.uniformMatrix4fv(gun.uniforms.projection, false, projection)
      gl.uniformMatrix4fv(gun.uniforms.pose, false, pose)
      gl.uniform1f(gun.uniforms.flash, shownFlash)
      gl.bindVertexArray(sniper ? sniperArray : gunArray)
      gl.drawArrays(gl.TRIANGLES, 0, (sniper ? sniperVertices : gunVertices).length / 12)
      if (sniper) {
        gl.uniformMatrix4fv(gun.uniforms.pose, false, boltPose)
        gl.bindVertexArray(boltArray)
        gl.drawArrays(gl.TRIANGLES, 0, boltVertices.length / 12)
      }

      gl.disable(gl.CULL_FACE)
      gl.enable(gl.BLEND)
      gl.bindVertexArray(emptyArray)
      if (shownFlash > 0) {
        gl.useProgram(flashStar.program)
        gl.uniform3f(flashStar.uniforms.eye, 0, 0, 0)
        drawFlash(projection, muzzle, [1, 0, 0], [0, 1, 0], shownFlash, flashSeed)
      }
    }

    if (!grainy) return
    gl.disable(gl.DEPTH_TEST)
    gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR)
    gl.useProgram(grain.program)
    gl.uniform1f(grain.uniforms.seed, Math.floor(time * 24) * 0.618 % 1)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.enable(gl.DEPTH_TEST)
  }

  return { resize, onEvent, draw }
}
