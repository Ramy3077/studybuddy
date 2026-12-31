// A relief sheet in the Swiss manner: tints by height, light from one side, violet shade, brown contours, and a
// sea ruled with lines that follow the coast. One surface is drawn, land and sea together, so nothing is painted twice.
import { RELIEF } from './field.js';
import { FIRM, SEA } from '../model/track.js';

export const RINGS = 5;

const COMMON = `#version 300 es
precision highp float; precision highp sampler2D;
uniform mat4 uView; uniform vec4 uBox; uniform sampler2D uH, uLit, uGrain;
`;

export const SHEET = [
  `${COMMON}
in vec2 aP; out vec2 vW; uniform float uWide;
void main(){ // the middle is the land; uWide draws the open sea around it
  vec2 uv = uWide > 0.0 ? (aP - 0.5) * uWide + 0.5 : aP;
  vW = uBox.xy + uv * uBox.zw;
  float h = uWide > 0.0 ? -1.0 : max(textureLod(uH, aP, 0.0).r, 0.0);
  gl_Position = uView * vec4(vW.x, uWide > 0.0 ? -0.004 : h, vW.y, 1.0);
}`,
  `${COMMON}
in vec2 vW; out vec4 o;
uniform vec3 uSun, uSunC, uShade, uEye, uInk, uMark, uSeaA, uSeaB, uSeaC; uniform vec4 uPick;
uniform float uTime, uNight, uGhost, uTurn, uDash; uniform vec4 uRing[${RINGS}];
const float BED = -0.58;
float rule(float v, float w){ float f = max(fwidth(v), 1e-5); return 1.0 - smoothstep(w, w + 1.0, abs(fract(v - 0.5) - 0.5) / f); }
float edge(float v, float w){ float f = max(fwidth(v), 1e-5); return 1.0 - smoothstep(w, w + 1.0, abs(v) / f); }
void main(){
  vec2 uv = (vW - uBox.xy) / uBox.zw;
  bool in01 = uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0;
  vec4 T = texture(uH, clamp(uv, 0.0, 1.0)), L = texture(uLit, clamp(uv, 0.0, 1.0));
  float h = in01 ? T.r : BED, unsure = in01 ? T.b : 0.0, sh = in01 ? L.b : 1.0, ao = in01 ? L.a : 1.0;
  vec3 g1 = texture(uGrain, vW * 0.37).rgb, g2 = texture(uGrain, vW * 1.9 + 0.31).rgb, g3 = texture(uGrain, vW * 6.3 + 0.7).rgb;
  vec2 slope = in01 ? L.rg * 2.0 - 1.0 : vec2(0.0);
  float dash = step(0.0, sin((vW.x * 0.8 + vW.y) * uDash * 1.6)); // for a coast nobody has surveyed properly

  // ---- land ----
  float up = smoothstep(0.0, 0.16, h), rec = h / ${RELIEF.toFixed(3)} + ${SEA.toFixed(3)};
  vec2 nx = slope + ((g2.gb - 0.5) * 0.34 + (g3.gb - 0.5) * 0.20) * up;
  vec3 n = normalize(vec3(nx.x, sqrt(max(0.05, 1.0 - dot(nx, nx))), nx.y));
  float r = rec + (g2.r - 0.5) * 0.05;
  vec3 c = mix(vec3(0.64, 0.76, 0.58), vec3(0.76, 0.82, 0.60), smoothstep(${SEA.toFixed(3)}, 0.52, r));
  c = mix(c, vec3(0.94, 0.88, 0.64), smoothstep(0.50, 0.68, r));
  c = mix(c, vec3(0.96, 0.80, 0.65), smoothstep(0.66, 0.78, r));
  c = mix(c, vec3(1.0, 0.965, 0.93), smoothstep(0.76, 0.90, r));
  c *= 0.93 + 0.14 * g3.r;
  c = mix(c, vec3(0.86, 0.87, 0.84), unsure * 0.62); // little tested: the sheet is left pale
  float d = dot(n, uSun), lit = smoothstep(0.02, 0.84, d) * mix(0.30, 1.0, sh);
  vec3 land = c * mix(uShade, uSunC, lit) * mix(1.0, ao, 0.75);
  float each = rule(rec * 10.0, 0.10) * smoothstep(0.012, 0.05, h), firm = edge(rec - ${FIRM.toFixed(3)}, 0.55);
  float seen = mix(1.0, dash, smoothstep(0.45, 0.75, unsure));
  land = mix(land, mix(vec3(0.42, 0.22, 0.12), vec3(0.78, 0.66, 0.55), uNight), (each * 0.34 + firm * 0.42) * seen);

  // ---- sea ----
  float depth = clamp(h / BED, 0.0, 1.0);
  vec3 sea = mix(uSeaA, uSeaB, smoothstep(0.0, 0.42, depth + (g1.r - 0.5) * 0.10)); sea = mix(sea, uSeaC, smoothstep(0.38, 1.0, depth + (g1.r - 0.5) * 0.22));
  sea *= mix(1.0, 0.86 + 0.17 * smoothstep(-0.25, 0.85, dot(normalize(vec3(slope.x, 0.9, slope.y)), uSun)), smoothstep(1.0, 0.5, depth)); // drowned ground still shows
  sea *= mix(0.80, 1.0, sh);
  // Lines ruled along the coast, a little apart, coming in. They thin out to open water.
  float q = pow(-log(max(1.0 - depth, 0.004)), 0.72), run = q * 7.5 + uTime * 0.13 * uTurn + (g1.r - 0.5) * 0.8;
  float fw = max(fwidth(q * 7.5), 1e-4), ruled = (1.0 - smoothstep(0.35, 1.35, abs(fract(run) - 0.5) / fw)) * smoothstep(0.42, 0.18, fw);
  float reachy = smoothstep(1.55, 0.10, q) * smoothstep(0.012, 0.05, q);
  sea = mix(sea, mix(vec3(1.0), vec3(0.62, 0.86, 0.90), uNight), ruled * reachy * mix(0.62, 0.34, uNight));
  // Swell, and the sun or moon on it.
  vec2 t1 = vW * 0.55 + uTime * vec2(0.011, 0.007), t2 = vW * 1.7 - uTime * vec2(0.013, 0.019);
  vec2 w = (texture(uGrain, t1).gb - 0.5) * 0.30 + (texture(uGrain, t2).gb - 0.5) * 0.26;
  float ring = 0.0;
  for (int i = 0; i < ${RINGS}; i++) { vec4 z = uRing[i]; if (z.w <= 0.0) continue; vec2 v = vW - z.xy; float l = length(v), f = exp(-pow((l - z.z) / 0.055, 2.0)) * z.w; w += v / max(l, 0.01) * f * 0.5; ring += f; }
  vec3 wn = normalize(vec3(w.x, 1.0, w.y)), V = normalize(uEye - vec3(vW.x, 0.0, vW.y));
  float glint = pow(max(0.0, dot(wn, normalize(uSun + V))), 90.0), sheen = dot(w, uSun.xz);
  sea += uSunC * (glint * 0.30 * sh) + sheen * mix(0.16, 0.07, uNight) + ring * mix(0.20, 0.13, uNight);
  // Meridians and parallels, one unit apart, only on open water.
  vec2 grid = abs(fract(vW / 1.5 - 0.5) - 0.5) / max(fwidth(vW / 1.5), vec2(1e-5));
  sea = mix(sea, uInk, (1.0 - smoothstep(0.0, 1.0, min(grid.x, grid.y))) * 0.13 * smoothstep(0.3, 1.3, q));

  // ---- the two together ----
  float fh = max(fwidth(h), 1e-5);
  vec3 col = mix(sea, land, smoothstep(-0.7, 0.7, h / fh));
  col = mix(col, mix(vec3(0.10, 0.27, 0.36), vec3(0.72, 0.88, 0.92), uNight), edge(h, 0.45) * 0.85 * seen * float(in01));
  if (uPick.w > 0.0) { float l = length(vW - uPick.xy); col += uSunC * 0.10 * smoothstep(0.55, 0.0, l) * uPick.w * smoothstep(0.0, 0.05, h); }
  // Seen from far off a whole coast is shorter than a dash, and dashes would line up into stripes: there it is a thin, whole line.
  float trail = mix(0.6, step(0.0, sin((vW.x + vW.y * 0.8) * uDash)), smoothstep(9.0, 14.0, uDash));
  if (uGhost > 0.0 && in01) col = mix(col, uMark, edge(T.g, mix(0.4, 0.75, smoothstep(9.0, 14.0, uDash))) * trail * uGhost);
  o = vec4(col + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0, 1.0);
}`,
] as const;

/** Slope, cast shadow and closeness, worked out once per change of the land rather than once per pixel per frame. */
export const LIGHT = [
  `#version 300 es
in vec2 aP; out vec2 vUv; void main(){ vUv = aP; gl_Position = vec4(aP * 2.0 - 1.0, 0.0, 1.0); }`,
  `${COMMON}
in vec2 vUv; out vec4 o; uniform vec2 uTexel; uniform vec3 uSun;
float H(vec2 p){ return texture(uH, p).r; }
void main(){
  vec2 cell = uBox.zw * uTexel; float h = H(vUv), top = max(h, 0.0), lit = 1.0, near = 0.0;
  vec2 g = vec2(H(vUv + vec2(uTexel.x, 0)) - H(vUv - vec2(uTexel.x, 0)), H(vUv + vec2(0, uTexel.y)) - H(vUv - vec2(0, uTexel.y))) / (2.0 * cell);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec2 dir = normalize(uSun.xz); float rise = uSun.y / length(uSun.xz);
  for (int i = 1; i <= 20; i++) { float t = 0.016 * float(i) * (1.0 + float(i) * 0.09); lit = min(lit, 1.0 + 9.0 * (top + rise * t + 0.008 - max(H(vUv + dir * t / uBox.zw), 0.0)) / (t * 3.6 + 0.30)); }
  for (int i = 0; i < 8; i++) { float a = float(i) * 2.39996, r = 0.06 + 0.035 * float(i); near += clamp((H(vUv + vec2(cos(a), sin(a)) * r / uBox.zw) - h) / r, 0.0, 1.3); }
  o = vec4(n.xz * 0.5 + 0.5, smoothstep(0.0, 1.0, lit), exp(-near * 0.15));
}`,
] as const;
