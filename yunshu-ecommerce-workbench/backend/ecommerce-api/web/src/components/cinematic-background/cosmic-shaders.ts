/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/

const precision = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`

export const skyVertexSource = `
attribute vec2 a_position;
varying mediump vec2 v_uv;
void main() {
  v_uv = a_position * .5 + .5;
  gl_Position = vec4(a_position, 0., 1.);
}
`

// This expensive volume is baked once, rather than evaluated at display rate.
export const nebulaFragmentSource = `${precision}
varying mediump vec2 v_uv;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), u.x),
             mix(hash(i + vec2(0., 1.)), hash(i + vec2(1.)), u.x), u.y);
}

float fbm(vec2 p) {
  float value = 0.;
  float amplitude = .5;
  mat2 turn = mat2(.8, -.6, .6, .8);
  for (int octave = 0; octave < 6; octave++) {
    value += amplitude * noise(p);
    p = turn * p * 2.03 + vec2(7.1, 13.7);
    amplitude *= .5;
  }
  return value;
}

void main() {
  vec2 p = (v_uv - .5) * vec2(6.4, 4.);
  vec2 warp = vec2(fbm(p * .73 + 17.), fbm(p * .73 - 9.)) - .5;
  vec2 flowing = p + warp * 1.8;
  float wide = fbm(flowing * 1.7);
  float fold = fbm(flowing * 4.2 + wide * 3.1);
  float detail = fbm(flowing * 15. + warp * 9.);
  float filament = fbm(p * 33. + warp * 13.);

  float spine = p.y - .42 * p.x + .20 + warp.y * .58;
  float band = exp(-spine * spine * 1.9);
  float halo = exp(-spine * spine * .32);
  float density = smoothstep(.23, .78, wide * .64 + fold * .36) * band;
  float sculpted = pow(max(.0, density), 1.2);

  // Warped, branching foreground dust cuts through the luminous cloud volume.
  float dustNoise = fbm(p * 3.3 + warp * 5.2 + vec2(21., -8.));
  float dust = smoothstep(.47, .73, dustNoise + fold * .16) * band;
  float veins = smoothstep(.56, .79, fold + filament * .15);
  float occlusion = clamp(dust * .82 + veins * band * .36, .0, .94);

  vec3 cold = mix(vec3(.035, .095, .17), vec3(.31, .53, .61),
                  smoothstep(.25, .78, fold + detail * .15));
  vec2 nucleus = (p - vec2(.95, .25)) * vec2(.66, 1.45);
  float warmCore = exp(-dot(nucleus, nucleus) * 1.2);
  vec3 hot = mix(vec3(.24, .22, .20), vec3(.72, .55, .35), detail);

  vec3 color = vec3(.0025, .005, .012);
  color += vec3(.012, .024, .046) * halo;
  color += cold * sculpted * (1.12 + detail * .58);
  color += hot * warmCore * pow(density, 1.3) * .68;
  color += vec3(.15, .24, .31) * pow(max(.0, filament - .38), 2.) * band * .8;
  color *= 1. - occlusion;
  color += vec3(.018, .028, .042) * halo * (1. - dust) * .4;
  gl_FragColor = vec4(color, 1.);
}
`

export const skyFragmentSource = `${precision}
uniform sampler2D u_nebula;
uniform vec2 u_resolution;
uniform float u_scale;
uniform float u_time;
varying mediump vec2 v_uv;

// Cloud motion: two evolving curl scales deform the volume independently.
// These rates are noise-domain units/s; amplitudes are bounded texture UVs.
const float CLOUD_FLOW_RATE = .055;
const float CLOUD_CURL_AMOUNT = .016;
const float CLOUD_FILAMENT_AMOUNT = .004;
const float CLOUD_FRAME_SCALE = .68;
const float CLOUD_CAMERA_SPEED = 1.35; // CSS px/s, independent of canvas DPR.

// Meteor timing is separate from cloud and star motion. Only one trail exists.
const float METEOR_INTERVAL = 15.;
const float METEOR_FIRST_DELAY = 2.5;
const float METEOR_BURN_TIME = 1.15;
const float METEOR_DISSIPATE_TIME = 2.1;

float hash(float p) { return fract(sin(p * 127.1 + 311.7) * 43758.5453); }

float flowHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// Returns value plus analytic x/y derivatives. Curl requires no extra samples,
// finite differences, noise texture, or per-frame six-octave volume rebuild.
vec3 flowNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6. - 15.) + 10.);
  vec2 derivative = 30. * f * f * (f - 1.) * (f - 1.);
  float a = flowHash(cell);
  float b = flowHash(cell + vec2(1., 0.));
  float c = flowHash(cell + vec2(0., 1.));
  float d = flowHash(cell + vec2(1.));
  float crossTerm = a - b - c + d;
  float value = a + (b - a) * u.x + (c - a) * u.y + crossTerm * u.x * u.y;
  vec2 gradient = derivative * vec2(b - a + crossTerm * u.y,
                                   c - a + crossTerm * u.x);
  return vec3(value, gradient);
}

void main() {
  float aspect = u_resolution.x / u_resolution.y;
  vec2 cover = vec2(min(1., aspect / 1.6), min(1., 1.6 / aspect));
  vec2 cssSize = u_resolution / u_scale;
  vec2 q = (v_uv - .5) * cover * CLOUD_FRAME_SCALE + .5;
  // A constant-speed camera orbit stays inside the baked volume indefinitely.
  // Camera translation and local cloud evolution remain separate motions.
  float radius = min(100., min(cssSize.x / cover.x, cssSize.y / cover.y) * .16);
  float angle = u_time * CLOUD_CAMERA_SPEED / radius;
  vec2 camera = vec2(sin(angle), cos(angle)) * radius / cssSize * cover * CLOUD_FRAME_SCALE;

  // Large vortices roll the cloud bodies; a separately advected potential
  // shears finer strands. Rotated analytic gradients produce curling flow.
  float flowTime = u_time * CLOUD_FLOW_RATE;
  vec3 body = flowNoise(q * vec2(5.3, 3.7) + vec2(flowTime, -flowTime * .74));
  vec2 curl = vec2(body.z, -body.y);
  vec3 strand = flowNoise(q * vec2(13., 9.) + curl * .36
                         + vec2(-flowTime * .43, flowTime * .59) + 12.3);
  vec2 fineCurl = vec2(strand.z, -strand.y);
  vec2 volumeUV = q + camera + curl * CLOUD_CURL_AMOUNT
                  + fineCurl * CLOUD_FILAMENT_AMOUNT;
  vec2 veilUV = q * .96 + .02 - camera * .35 - curl * .008 + fineCurl * .007;
  vec3 volume = texture2D(u_nebula, volumeUV).rgb;
  vec3 veil = texture2D(u_nebula, veilUV).rgb;
  vec3 filaments = texture2D(u_nebula, volumeUV + fineCurl * .0045).rgb;

  // Differential advection reveals and veils dust filaments. Local density
  // changes lighting slowly; no global pulsing, cloth waves, or exposure flash.
  float veilWeight = .17 + (body.x - .5) * .12;
  vec3 color = volume * .97 + veil * veilWeight;
  color += max(filaments - volume, vec3(0.)) * .18;
  float extinction = smoothstep(.48, .77, body.x * .76 + strand.x * .24);
  color *= (1. + (body.x - .5) * .18 + (strand.x - .5) * .10)
           * (1. - extinction * .12);

  float eventTime = u_time + METEOR_INTERVAL - METEOR_FIRST_DELAY;
  float phase = mod(eventTime, METEOR_INTERVAL);
  if (phase < METEOR_DISSIPATE_TIME) {
    float event = floor(eventTime / METEOR_INTERVAL);
    float seed = hash(event + 7.);
    vec2 p = (v_uv - .5) * vec2(aspect, 1.);
    vec2 direction = normalize(vec2(-.88, -.38 - seed * .16));
    vec2 start = vec2(aspect * (.18 + seed * .22), .34 + hash(event + 3.) * .1);
    // A mildly decelerating hot head leaves an older, expanding ion wake.
    float flight = min(phase, METEOR_BURN_TIME);
    float afterglow = max(phase - METEOR_BURN_TIME, 0.);
    float travelDistance = flight * .88 - flight * flight * .075;
    vec2 head = start + direction * (travelDistance + afterglow * .13);
    vec2 relative = p - head;
    float along = dot(relative, -direction);
    float signedAcross = relative.x * direction.y - relative.y * direction.x;
    float pixel = 1. / u_resolution.y;
    float tailLength = min(.5, .04 + flight * .52);
    float age = clamp(along / tailLength, 0., 1.);
    float wakeBend = age * age * .0025 * sin(seed * 6.28 + age * 2.5 + phase * .7);
    float across = abs(signedAcross - wakeBend);
    float segment = smoothstep(-pixel * 2., pixel * 2., along)
                    * (1. - smoothstep(tailLength * .72, tailLength, along));
    float taper = exp(-age * 3.8);
    float coreWidth = pixel * mix(.76, .16, age);
    float core = exp(-pow(across / coreWidth, 2.)) * segment * taper;
    float glowWidth = pixel * (2.4 + age * 2.2 + afterglow * 3.);
    float glow = exp(-pow(across / glowWidth, 2.)) * segment * taper * .1;
    vec2 headPixels = relative / pixel;
    float point = exp(-dot(headPixels, headPixels) / 1.6);
    float headGlow = exp(-dot(headPixels, headPixels) / 30.) * .075;
    float ignition = smoothstep(0., .075, phase);
    float headLife = 1. - smoothstep(.82, METEOR_BURN_TIME, phase);
    float wakeLife = exp(-afterglow * 3.8)
                    * (1. - smoothstep(1.55, METEOR_DISSIPATE_TIME, phase));
    vec3 tailColor = mix(vec3(.86, .94, 1.), vec3(.38, .61, .95), age);
    color += tailColor * (core + glow) * ignition * wakeLife * .68;
    color += (vec3(1., .94, .79) * point + vec3(.62, .79, 1.) * headGlow)
             * ignition * headLife * .8;
  }

  float vignette = 1. - smoothstep(.25, .95, length((v_uv - .5) * vec2(.9, 1.)));
  color *= mix(.62, 1., vignette);
  // Filmic shoulder and restrained grain keep faint cloud detail from banding.
  color = 1. - exp(-color * 1.65);
  color = pow(max(color, vec3(0.)), vec3(.86));
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  color += (grain - .5) / 340.;
  gl_FragColor = vec4(max(color, vec3(0.)), 1.);
}
`

export const starsVertexSource = `
precision highp float;
attribute vec2 a_position;
attribute vec4 a_star;
uniform float u_time;
uniform float u_scale;
uniform vec2 u_resolution;
varying mediump vec3 v_color;
varying mediump float v_light;
varying mediump float v_near;
varying mediump float v_focus;

// Independent stellar parallax speeds in CSS px/s: distant, mid, then near.
const float STAR_FAR_SPEED = .42;
const float STAR_MIDDLE_SPEED = 1.85;
const float STAR_NEAR_SPEED = 7.;

void main() {
  float depth = a_star.w;
  float speed = mix(STAR_FAR_SPEED, STAR_MIDDLE_SPEED, step(.5, depth));
  speed = mix(speed, STAR_NEAR_SPEED, step(1., depth));
  float variation = 1. + .12 * sin(dot(a_position, vec2(19.1, 47.7)));
  vec2 drift = vec2(-1., -.2) * u_time * speed * variation * u_scale * 2. / u_resolution;
  // Ten percent of overscan keeps every wrap outside the visible viewport.
  vec2 position = mod(a_position + drift + 1.1, 2.2) - 1.1;
  gl_Position = vec4(position, 0., 1.);
  gl_PointSize = a_star.x * u_scale;
  v_color = mix(vec3(.58, .73, 1.), vec3(1., .84, .62), a_star.z);
  float phase = dot(a_position, vec2(28.7, 71.3));
  v_light = a_star.y * (.97 + .03 * sin(u_time * .32 + phase));
  v_near = step(1., depth);
  v_focus = max(14., a_star.x * a_star.x * 1.6);
}
`

export const starsFragmentSource = `${precision}
varying mediump vec3 v_color;
varying mediump float v_light;
varying mediump float v_near;
varying mediump float v_focus;

void main() {
  vec2 p = gl_PointCoord - .5;
  float radius = dot(p, p);
  float core = exp(-radius * v_focus);
  float halo = exp(-radius * 16.) * .022 * v_near;
  float rays = (exp(-abs(p.x) * 100.) * exp(-abs(p.y) * 13.)
              + exp(-abs(p.y) * 100.) * exp(-abs(p.x) * 13.)) * .045 * v_near;
  float alpha = min(1., core + halo + rays) * v_light;
  gl_FragColor = vec4(v_color, alpha);
}
`
