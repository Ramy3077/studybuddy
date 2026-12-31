'use strict';
/* The land itself. Two parts:
     LandField   recall estimates in, heights out. Plain arithmetic, tested in test/landscape.test.ts.
     LandView    draws a LandField with WebGL2. Draws only when something changes, then stops.
   What each shape means is set down in docs/memory-landscape.md. */

const LAND = {
  SEA: 0.375,       // the shore: the app rounds this to 40% and stops saying "unsure" below it
  TREELINE: 0.675,  // rounds to 70%, where the app starts saying "likely"
  RELIEF: 1.2,      // world units of height per whole unit of recall
  BED: -0.56,       // sea bed. A topic at 0% still rises a little above it: a shoal, not nothing
  REACH: 1.4,       // how far a hill spreads
  SPREAD: 0.82,     // world units per unit of the stored map
};
const elevation = (recall) => (recall - LAND.SEA) * LAND.RELIEF;

/* ---- fixed noise: shape for recognising a place, never information ---- */
function hash2(x, y) { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const a = u * u * u * (u * (u * 6 - 15) + 10), b = v * v * v * (v * (v * 6 - 15) + 10);
  const p = hash2(xi, yi), q = hash2(xi + 1, yi), r = hash2(xi, yi + 1), s = hash2(xi + 1, yi + 1);
  return p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b;
}
const smooth = (t) => t * t * (3 - 2 * t);
/** Ridged noise, 0..1: sharp crests, broad hollows. Used only to cut downwards. */
function ridged(x, y) {
  let s = 0, a = 0.55, f = 1, prev = 1;
  for (let o = 0; o < 4; o++) { const n = 1 - Math.abs(vnoise(x * f, y * f) * 2 - 1); s += n * n * a * prev; prev = n; a *= 0.5; f *= 2.03; }
  return Math.min(1, s);
}

class LandField {
  /** places: [{x, y}] on the stored map, links: [{a, b, strength}] by index. World x is east, z is south. */
  constructor(places, links, detail = 300) {
    const nodes = places.map((p) => ({ x: p.x * LAND.SPREAD, y: p.y * LAND.SPREAD }));
    this.nodes = nodes; this.links = links;
    const xs = nodes.map((n) => n.x), zs = nodes.map((n) => -n.y), pad = LAND.REACH;
    this.x0 = Math.min(...xs) - pad; this.z0 = Math.min(...zs) - pad;
    this.w = Math.max(...xs) + pad - this.x0; this.d = Math.max(...zs) + pad - this.z0;
    this.cell = Math.max(this.w, this.d) / detail;
    this.nx = Math.ceil(this.w / this.cell) + 1; this.nz = Math.ceil(this.d / this.cell) + 1;
    this.w = (this.nx - 1) * this.cell; this.d = (this.nz - 1) * this.cell;
    const n = this.nx * this.nz;
    this.data = new Float32Array(n * 4); // height, ghost height, mist, wear
    this.start = new Uint32Array(n + 1);
    this.cut = new Float32Array(n); this.bed = new Float32Array(n);
    const who = [], weight = []; // hills use index i, ridges use nodes.length + link index
    let k = 0;
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++, k++) {
      this.start[k] = who.length;
      const X = this.x0 + i * this.cell, Z = this.z0 + j * this.cell;
      let near = 9, top = 0, home = nodes[0];
      const away = nodes.map((nd) => { const d = Math.hypot(X - nd.x, Z + nd.y); if (d < near) { near = d; home = nd; } return d; });
      // A summit's height is its own topic's and nobody else's, so other hills give way close to it.
      const yieldTo = (a, b) => { let f = 1; for (let c = 0; c < away.length; c++) if (c !== a && c !== b && away[c] < 0.5) f *= smooth(away[c] / 0.5); return f; };
      // Coastlines wander, summits stay put.
      const warp = 0.34 * Math.min(1, near / 0.45);
      const x = X + warp * (vnoise(X * 1.9 + 7, Z * 1.9 + 3) - 0.5) + warp * 0.45 * (vnoise(X * 5 + 17, Z * 5 + 9) - 0.5);
      const z = Z + warp * (vnoise(X * 1.9 + 31, Z * 1.9 + 57) - 0.5) + warp * 0.45 * (vnoise(X * 5 + 71, Z * 5 + 23) - 0.5);
      nodes.forEach((nd, a) => {
        const d = Math.hypot(x - nd.x, z + nd.y);
        if (d > LAND.REACH) return;
        const s = Math.exp(-(((d / 0.72) ** 1.8) * 0.85)) * yieldTo(a, a);
        if (s < 0.02) return;
        who.push(a); weight.push(s); top = Math.max(top, s);
      });
      links.forEach((l, a) => {
        const A = nodes[l.a], B = nodes[l.b], bx = B.x - A.x, bz = A.y - B.y;
        const t = Math.max(0, Math.min(1, ((x - A.x) * bx + (z + A.y) * bz) / (bx * bx + bz * bz)));
        const d = Math.hypot(x - A.x - t * bx, z + A.y - t * bz);
        const s = (0.5 + 0.34 * l.strength) * (0.84 + 0.16 * Math.sin(Math.PI * t)) * Math.exp(-((d / 0.33) ** 2)) * yieldTo(l.a, l.b);
        if (s < 0.05) return;
        who.push(nodes.length + a); weight.push(s); top = Math.max(top, s * 0.9);
      });
      // Gullies run down from the nearest summit, the way water would.
      const ang = Math.atan2(Z + home.y, X - home.x) + 0.5 * (vnoise(X * 2.4, Z * 2.4) - 0.5), seed = home.x * 3.1 + home.y * 7.7;
      const r = 0.62 * ridged(Math.cos(ang) * 2.1 + seed, Math.sin(ang) * 2.1 + near * 0.9) + 0.38 * ridged(X * 2.6 + 3.7, Z * 2.6 + 11.3);
      this.cut[k] = Math.min(1, 1.45 * (1 - r)) * Math.min(1, 4.6 * top * (1 - top)); // nothing is cut from a summit
      this.bed[k] = 0.05 * (vnoise(X * 1.3, Z * 1.3) - 0.5);
    }
    this.start[n] = who.length;
    this.who = Uint16Array.from(who); this.weight = Float32Array.from(weight);
    this.amp = new Float32Array(nodes.length + links.length); this.amp2 = new Float32Array(this.amp.length);
  }

  /**
   * now/ghost: recall per node, null where there is no estimate. mist: 0..1 per node. wear: 0..1 per node,
   * how much has faded since it was last answered. The ghost is a second shoreline, drawn as a line.
   */
  shape(now, ghost, mist, wear) {
    const { data, start, who, weight, amp, amp2, nodes, links, cut, bed } = this;
    const N = nodes.length;
    const up = (r) => (r == null ? 0 : Math.max(0, elevation(r) - LAND.BED));
    for (let a = 0; a < N; a++) { amp[a] = up(now[a]); amp2[a] = up(ghost[a]); }
    links.forEach((l, i) => { amp[N + i] = Math.min(amp[l.a], amp[l.b]); amp2[N + i] = Math.min(amp2[l.a], amp2[l.b]); });
    for (let k = 0, o = 0; k < cut.length; k++, o += 4) {
      let s = 0, g = 0, m = 0, e = 0, sum = 0;
      for (let q = start[k]; q < start[k + 1]; q++) {
        const a = who[q], w = weight[q];
        let v = w * amp[a]; v *= v; v *= v; s += v * v; // eighth powers: very nearly the highest of them, without a seam
        v = w * amp2[a]; v *= v; v *= v; g += v * v;
        if (a < N) { m += w * mist[a]; e += w * wear[a]; sum += w; }
      }
      s = Math.sqrt(Math.sqrt(Math.sqrt(s))); g = Math.sqrt(Math.sqrt(Math.sqrt(g)));
      e = sum > 0 ? e / Math.max(sum, 0.05) : 0;
      const c = cut[k];
      data[o] = LAND.BED + bed[k] * (1 - Math.min(1, s * 2)) + s * (1 - c * (0.24 + 0.22 * e));
      data[o + 1] = LAND.BED + g * (1 - c * 0.24);
      data[o + 2] = m / Math.max(sum, 0.55);
      data[o + 3] = e;
    }
  }

  /** Height at a world position, bilinear. */
  heightAt(x, z) {
    const u = Math.max(0, Math.min(this.nx - 1.001, (x - this.x0) / this.cell)), v = Math.max(0, Math.min(this.nz - 1.001, (z - this.z0) / this.cell));
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, h = (p, q) => this.data[(q * this.nx + p) * 4];
    return (h(i, j) * (1 - a) + h(i + 1, j) * a) * (1 - b) + (h(i, j + 1) * (1 - a) + h(i + 1, j + 1) * a) * b;
  }
}

/* ============================ light ============================
   What happened is lit by the sun, ending in evening light today. What is estimated is lit by the moon. */
const SKIES = {
  dark: {
    past: { top: [0.050, 0.070, 0.150], low: [0.52, 0.31, 0.24], sun: [1.98, 1.55, 1.10], amb: [0.27, 0.32, 0.46], deep: [0.016, 0.060, 0.095], shoal: [0.10, 0.40, 0.41], mist: [0.90, 0.76, 0.66] },
    est:  { top: [0.016, 0.026, 0.062], low: [0.100, 0.155, 0.265], sun: [0.95, 1.20, 1.70], amb: [0.15, 0.20, 0.33], deep: [0.012, 0.032, 0.066], shoal: [0.10, 0.26, 0.38], mist: [0.42, 0.53, 0.72] },
  },
  light: {
    past: { top: [0.42, 0.62, 0.76], low: [0.98, 0.88, 0.72], sun: [1.75, 1.42, 1.02], amb: [0.55, 0.60, 0.68], deep: [0.10, 0.31, 0.40], shoal: [0.36, 0.70, 0.67], mist: [1.02, 0.98, 0.92] },
    est:  { top: [0.56, 0.62, 0.72], low: [0.86, 0.87, 0.89], sun: [0.72, 0.78, 0.90], amb: [0.62, 0.66, 0.74], deep: [0.36, 0.45, 0.54], shoal: [0.60, 0.71, 0.76], mist: [0.95, 0.96, 0.98] },
  },
};

/** Radius the world curves away with. Drawing and projecting must agree, or pins leave their summits. */
const BEND = 62, FOV = 0.60;
/** Camera tilt: across the land, or down on a big module like a map. */
const TILT = 0.49, MAP_TILT = 0.98;
const RISES = 6; // topics that can shine at once when you come back from revising

const GLSL = `#version 300 es
precision highp float; precision highp sampler2D;
uniform mat4 uVP; uniform vec3 uEye, uFocus; uniform vec4 uBox; uniform float uTime, uEst, uDark, uGhost, uHorizon, uSurge; uniform vec4 uPick;
uniform vec3 uSun, uSunC, uAmb, uTop, uLow, uDeep, uShoal, uMistC, uGlow;
uniform sampler2D uH, uL, uN;
const float R = ${BEND.toFixed(1)};
vec3 bend(vec3 p){ vec2 d = p.xz - uFocus.xz; p.y -= dot(d, d) / (2.0 * R); return p; }
vec2 uvOf(vec2 xz){ return (xz - uBox.xy) / uBox.zw; }
`;
const FRAG = GLSL + `
vec3 haze(vec3 c, vec3 p){ float d = length(p.xz - uFocus.xz); return mix(c, uLow, pow(smoothstep(4.0, 16.0, d), 1.4) * 0.92); }
float was(float g, vec3 p){ // the other shoreline, dashed
  float f = fwidth(g) + 1e-5; return (1.0 - smoothstep(0.7 * f, 1.8 * f, abs(g))) * smoothstep(0.35, 0.5, abs(fract((p.x + p.z * 0.7) * 7.0) - 0.5) + 0.25);
}
/** Sky colour in a direction, without the discs. The sea mirrors the same function, so the two always agree. */
vec3 heaven(vec3 r, float e){
  vec3 c = mix(uLow, uTop, 1.0 - exp(-e * 6.5));
  float g = max(0.0, dot(normalize(r.xz), normalize(uGlow.xz)));
  return c + uSunC * exp(-e * 8.0) * (0.13 * pow(g, 5.0) + 0.16 * pow(g, 60.0));
}
vec3 tone(vec3 c){ // soft shoulder, then a grain too fine to see that keeps dusk from banding
  c = c / (1.0 + max(max(c.r, c.g), c.b) * 0.28) * 1.12;
  return pow(max(c, 0.0), vec3(0.92)) + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 160.0;
}
`;
const SHADERS = {
  light: [`#version 300 es
in vec2 aP; out vec2 vUv; void main(){ vUv = aP * 0.5 + 0.5; gl_Position = vec4(aP, 0.0, 1.0); }`,
  GLSL + `in vec2 vUv; out vec4 o; uniform vec2 uTexel;
float H(vec2 uv){ return texture(uH, uv).r; }
void main(){
  vec2 cell = uBox.zw * uTexel; float h = H(vUv);
  vec2 g = vec2(H(vUv + vec2(uTexel.x, 0)) - H(vUv - vec2(uTexel.x, 0)), H(vUv + vec2(0, uTexel.y)) - H(vUv - vec2(0, uTexel.y))) / (2.0 * cell);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  float top = max(h, 0.0), lit = 1.0; vec2 dir = normalize(uSun.xz); float slope = uSun.y / length(uSun.xz);
  // The further away what casts it, the softer the edge.
  for (int i = 1; i <= 26; i++) { float t = 0.012 * float(i) * (1.0 + float(i) * 0.09); vec2 q = vUv + dir * t / uBox.zw; lit = min(lit, 1.0 + 11.0 * (top + slope * t + 0.006 - max(H(q), 0.0)) / (t * 3.6 + 0.10)); }
  float ao = 0.0;
  for (int i = 0; i < 10; i++) { float a = float(i) * 2.39996, r = 0.05 + 0.028 * float(i); float dh = H(vUv + vec2(cos(a), sin(a)) * r / uBox.zw) - h; ao += clamp(dh / r, 0.0, 1.4); }
  o = vec4(n.xz * 0.5 + 0.5, smoothstep(0.0, 1.0, lit), exp(-ao * 0.17));
}`],
  sky: [`#version 300 es
in vec2 aP; out vec2 vP; void main(){ vP = aP; gl_Position = vec4(aP, 0.99999, 1.0); }`,
  FRAG + `in vec2 vP; out vec4 o; uniform mat4 uInv; uniform vec4 uOrbs; // azimuth and height above the horizon of the sun, then the moon
vec3 toward(vec2 a){ float y = uHorizon + a.y; return vec3(sin(a.x) * sqrt(1.0 - y * y), y, -cos(a.x) * sqrt(1.0 - y * y)); }
void main(){
  vec4 a = uInv * vec4(vP, 1.0, 1.0); vec3 r = normalize(a.xyz / a.w - uEye);
  float e = max(0.0, r.y - uHorizon); vec3 c = heaven(r, e);
  float az = atan(r.x, -r.z);
  // Long thin cloud, lit from below by whatever is up.
  float t = uTime * 0.0012; vec2 q = vec2(az * 0.42 + t, e * 2.6);
  float cl = texture(uN, q).r * 0.62 + texture(uN, q * vec2(2.3, 3.1) + vec2(t, 0.3)).r * 0.38;
  cl = smoothstep(0.50, 0.86, cl) * smoothstep(0.0, 0.05, e) * smoothstep(0.62, 0.12, e);
  c = mix(c, uLow * 0.85 + uSunC * 0.13 * exp(-e * 5.0), cl * (0.52 - 0.22 * uEst));
  vec2 sq = vec2(az, e) * 58.0, id = floor(sq); float h = fract(sin(dot(id, vec2(12.9898, 78.233))) * 43758.5453), h2 = fract(h * 57.3);
  float star = step(0.93, h) * smoothstep(0.10 + 0.10 * h2, 0.0, length(fract(sq) - 0.3 - 0.4 * vec2(h2, fract(h * 91.0))));
  c += star * uDark * (0.10 + 0.85 * uEst) * smoothstep(0.03, 0.18, e) * (0.3 + 0.7 * h2) * (1.0 - cl);
  float s = acos(clamp(dot(r, toward(uOrbs.xy)), -1.0, 1.0)), m = acos(clamp(dot(r, toward(uOrbs.zw)), -1.0, 1.0));
  c += vec3(1.0, 0.62, 0.32) * (1.0 - uEst) * (0.34 * exp(-s * 15.0) + 0.12 * exp(-s * 4.5));
  c = mix(c, vec3(1.62, 1.12, 0.66), smoothstep(0.034, 0.029, s) * (1.0 - 0.45 * cl) * step(0.001, 1.0 - uEst));
  c += vec3(0.42, 0.55, 0.85) * uEst * (0.30 * exp(-m * 17.0) + 0.08 * exp(-m * 5.0));
  float face = 1.10 - 0.55 * smoothstep(0.40, 0.72, texture(uN, (r.xy - toward(uOrbs.zw).xy) * 3.4 + 0.37).r);
  c = mix(c, vec3(0.80, 0.84, 0.90) * face, smoothstep(0.029, 0.0265, m) * uEst * (1.0 - 0.35 * cl));
  o = vec4(tone(c), 1.0);
}`],
  ground: [GLSL + `in vec2 aP; out vec3 vW; out vec2 vUv; out vec4 vT;
void main(){ vUv = aP; vT = textureLod(uH, aP, 0.0); vW = vec3(uBox.x + aP.x * uBox.z, vT.r, uBox.y + aP.y * uBox.w); gl_Position = uVP * vec4(bend(vW), 1.0); }`,
  FRAG + `in vec3 vW; in vec2 vUv; in vec4 vT; out vec4 o; uniform float uRelief, uSea, uTree; uniform vec4 uRise[${RISES}]; uniform float uRises;
float line(float v, float w){ float f = fwidth(v); return 1.0 - smoothstep(w * f, (w + 1.0) * f, abs(fract(v - 0.5) - 0.5)); }
void main(){
  vec4 T = texture(uH, vUv), L; float h = T.r;
  if (h < -0.50) { o = vec4(uDeep, 1.0); return; } // the sea is opaque here
  L = texture(uL, vUv);
  vec3 n1 = texture(uN, vW.xz * 0.55).rgb, n2 = texture(uN, vW.xz * 2.3).rgb, n3 = texture(uN, vW.zx * 6.1).rgb;
  float rec = h / uRelief + uSea, dry = smoothstep(0.03, 0.12, h);
  vec2 nx = L.rg * 2.0 - 1.0; float steep = length(nx);
  nx += (n2.gb - 0.5) * 0.42 * smoothstep(-0.05, 0.12, h) + (n1.gb - 0.5) * 0.16 + (n3.gb - 0.5) * 0.34 * dry;
  vec3 n = normalize(vec3(nx.x, sqrt(max(0.06, 1.0 - dot(nx, nx))), nx.y)), V = normalize(uEye - vW);
  float v = (n1.r - 0.5) * 0.12 + (n2.r - 0.5) * 0.07;
  // Bare ground from the shore up to about 70%: sand, then straw and bracken. Only what is "likely" is green.
  vec3 sand = vec3(0.80, 0.69, 0.51), straw = vec3(0.60, 0.46, 0.26), bracken = vec3(0.41, 0.265, 0.17), moss = vec3(0.25, 0.42, 0.16), heath = vec3(0.13, 0.30, 0.15), rock = vec3(0.40, 0.355, 0.33), pale = vec3(0.70, 0.70, 0.58), bed = vec3(0.30, 0.34, 0.29);
  float r = rec + v * 0.7;
  vec3 c = mix(bed, sand, smoothstep(uSea - 0.11, uSea - 0.005, rec));
  c = mix(c, mix(straw, bracken, smoothstep(0.30, 0.72, n1.r * 0.6 + n2.r * 0.4)), smoothstep(uSea + 0.05, uSea + 0.125, r));
  c = mix(c, rock * (0.80 + 0.45 * n3.r), smoothstep(0.60, 0.88, steep + v * 1.6) * 0.72);
  c = mix(c, moss, smoothstep(uTree - 0.03, uTree + 0.03, rec + v * 0.15)); // green means 70%: a narrow edge, hardly ruffled
  c = mix(c, heath, smoothstep(uTree + 0.05, uTree + 0.14, r) * 0.9);
  c = mix(c, pale, smoothstep(0.90, 1.0, r) * 0.6);
  c = mix(c, vec3(0.37, 0.25, 0.175), clamp(T.a * 1.1, 0.0, 0.62) * smoothstep(uSea, uSea + 0.1, rec) * (0.45 + n2.r * 0.8)); // worn ground shows bare earth
  c *= 0.72 + 0.36 * n2.r + 0.24 * n3.r;
  c = mix(c, vec3(dot(c, vec3(0.34, 0.5, 0.16))) * vec3(0.98, 1.0, 1.05), uEst * 0.55);
  // Wet sand: as high as the last wave ran, and shining.
  float run = 0.013 + 0.007 * sin(uTime * 0.85 + n1.r * 9.0) + 0.006 * n2.r, wet = smoothstep(0.034, 0.014, h + (n2.r - 0.5) * 0.012);
  float fresh = 0.0, glow = 0.0; // ground that has just come up: still wet, and lit from within for a moment
  for (int i = 0; i < ${RISES}; i++) { if (float(i) >= uRises) break; vec4 q = uRise[i]; float d = length(vW.xz - q.xy), near = smoothstep(0.80, 0.25, d) * smoothstep(-0.02, 0.02, h); fresh = max(fresh, near * q.w); glow += near * q.w * exp(-pow((d - q.z * 0.95) / 0.11, 2.0)); }
  float damp = max(wet, fresh * 0.75);
  c *= 1.0 - 0.38 * damp * step(-0.02, h);
  float ndl = max(0.0, dot(n, uSun)), sh = L.b, rim = pow(1.0 - max(0.0, dot(n, V)), 3.0);
  vec3 lit = c * (uSunC * ndl * sh + uAmb * L.a * (0.62 + 0.58 * n.y) + uLow * 0.16 * L.a * (1.0 - n.y)) + c * uLow * rim * 0.55 * L.a;
  vec3 hv = normalize(uSun + V); lit += (uSunC * pow(max(0.0, dot(n, hv)), 42.0) * sh * 0.34 + heaven(reflect(-V, n), 0.25) * (0.05 + 0.4 * rim)) * damp * smoothstep(-0.01, 0.004, h);
  lit = mix(lit, (uSunC * 0.42 + uAmb) * 0.95, smoothstep(0.0055, 0.0, abs(h - run)) * smoothstep(0.42, 0.66, n3.r) * 0.55); // lace left by the wave
  // Contours: one every 10% of recall. Firm where the shore was, faint otherwise, drawn darker once it is a forecast.
  float ink = line(rec * 10.0, 0.35) * smoothstep(0.02, 0.05, h) * (0.15 + 0.33 * uEst);
  lit = mix(lit, uDark > 0.5 ? vec3(0.80, 0.86, 1.0) * (0.12 + 0.55 * uEst) : vec3(0.16, 0.15, 0.20), ink);
  lit += vec3(1.0, 0.74, 0.36) * glow * (uDark > 0.5 ? 0.62 : 0.42);
  if (uGhost > 0.0) lit = mix(lit, vec3(1.0, 0.78, 0.45) * (uDark > 0.5 ? 1.0 : 0.8), was(T.g, vW) * smoothstep(0.0, 0.01, h) * uGhost);
  if (uPick.w > 0.0) { float d = length(vW.xz - uPick.xy); lit += (uSunC * 0.10 + 0.05) * smoothstep(0.62, 0.0, d) * uPick.w; } // a little more light on the chosen one: a drawn ring would look like a shore
  o = vec4(tone(haze(lit, vW)), 1.0);
}`],
  // Small life, only where the app says "likely": trees that stand or fall with the 70% line, and a few birds by day.
  tree: [GLSL + `in vec3 aP; in vec4 aI; out vec3 vW, vN; out vec2 vUv; out float vK; uniform float uRelief, uSea, uTree;
void main(){
  vUv = uvOf(aI.xy); float h = textureLod(uH, vUv, 0.0).r, rec = h / uRelief + uSea, k = smoothstep(0.0, 0.028, rec - uTree - 0.004 - aI.w * 0.035);
  float s = aI.z * k; vec3 p = aP * vec3(s, s * (0.85 + 0.4 * aI.w), s); p.x += aP.y * aP.y * s * 0.05 * sin(uTime * 1.3 + aI.x * 5.0 + aI.y * 3.0);
  vW = vec3(aI.x, h - 0.004, aI.y) + p; vN = normalize(vec3(aP.x, 0.42, aP.z)); vK = aI.w + aP.y * 0.3; gl_Position = k < 0.02 ? vec4(2.0, 2.0, 2.0, 1.0) : uVP * vec4(bend(vW), 1.0);
}`,
  FRAG + `in vec3 vW, vN; in vec2 vUv; in float vK; out vec4 o;
void main(){
  vec4 L = texture(uL, vUv); vec3 c = mix(vec3(0.075, 0.20, 0.10), vec3(0.20, 0.33, 0.12), vK); c = mix(c, vec3(dot(c, vec3(0.34, 0.5, 0.16))) * vec3(0.98, 1.0, 1.05), uEst * 0.55);
  vec3 n = normalize(vN); o = vec4(tone(haze(c * (uSunC * max(0.0, dot(n, uSun)) * L.b + uAmb * (0.5 + 0.5 * n.y)), vW)), 1.0);
}`],
  bird: [GLSL + `in vec3 aP; in vec4 aI; out vec3 vW; uniform float uRelief, uSea, uTree;
void main(){
  float h = textureLod(uH, uvOf(aI.xy), 0.0).r, k = smoothstep(0.0, 0.03, h / uRelief + uSea - uTree) * (1.0 - smoothstep(0.0, 0.5, uEst)), a = uTime * (0.24 + 0.08 * aI.w) + aI.z;
  float flap = sin(uTime * 7.0 + aI.z * 9.0) * smoothstep(-0.3, 0.6, sin(uTime * 0.7 + aI.z * 5.0)); vec3 p = aP * 0.034 * k; p.y += abs(aP.x) * 0.017 * (0.35 + flap) * k;
  vec2 dir = vec2(-sin(a), cos(a)), out2 = vec2(cos(a), sin(a)); float R2 = 0.26 + 0.16 * aI.w;
  vW = vec3(aI.x, h + 0.16 + 0.10 * aI.w + 0.02 * sin(a * 2.0), aI.y) + vec3(out2.x, 0.0, out2.y) * R2 + vec3(out2.x * p.x + dir.x * p.z, p.y, out2.y * p.x + dir.y * p.z);
  gl_Position = k < 0.02 ? vec4(2.0, 2.0, 2.0, 1.0) : uVP * vec4(bend(vW), 1.0);
}`,
  FRAG + `in vec3 vW; out vec4 o; void main(){ o = vec4(tone(haze(uDark > 0.5 ? vec3(0.95, 0.86, 0.76) : vec3(0.20, 0.22, 0.26), vW)), 1.0); }`],
  water: [GLSL + `in vec2 aP; out vec3 vW; void main(){ vW = vec3(uFocus.x + aP.x, 0.0, uFocus.z + aP.y); gl_Position = uVP * vec4(bend(vW), 1.0); }`,
  FRAG + `in vec3 vW; out vec4 o;
void main(){
  vec2 uv = uvOf(vW.xz); vec2 e = smoothstep(vec2(0.0), vec2(0.06), uv) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - uv); float inside = e.x * e.y;
  vec4 T = texture(uH, clamp(uv, 0.0, 1.0)); float depth = mix(0.6, max(0.0, -T.r), inside), fd = fwidth(depth);
  float t = uTime, far = length(vW.xz - uFocus.xz);
  vec3 a = texture(uN, vW.xz * 0.32 + vec2(t * 0.010, t * 0.006)).rgb, b = texture(uN, vW.xz * 0.83 - vec2(t * 0.012, t * 0.017)).rgb, d3 = texture(uN, vW.zx * 2.7 + vec2(t * 0.035, -t * 0.021)).rgb;
  vec2 w = (a.gb + b.gb - 1.0) * (0.36 / (1.0 + far * 0.10)) + (d3.gb - 0.5) * (0.30 / (1.0 + far * 0.25));
  vec3 n = normalize(vec3(w.x, 1.0, w.y)), V = normalize(uEye - vW), r = reflect(-V, n);
  float fres = 0.04 + 0.72 * pow(1.0 - max(0.0, dot(n, V)), 3.2), body = 1.0 - exp(-depth * 4.2);
  vec3 c = mix(uShoal, uDeep, smoothstep(0.0, 0.42, depth + (a.r - 0.5) * 0.08));
  float sh = mix(1.0, texture(uL, clamp(uv, 0.0, 1.0)).b, inside); c *= 0.58 + 0.42 * sh;
  c += uShoal * (0.16 * smoothstep(0.55, 0.95, b.r * 0.6 + d3.r * 0.5)) * smoothstep(0.30, 0.04, depth) * sh; // light playing on the shallows
  c = mix(c, vec3(0.34, 0.27, 0.18) * (uSunC * 0.35 + uAmb), uSurge * 0.62 * smoothstep(0.26, 0.0, depth) * (0.5 + 0.5 * a.r)); // silt, while land is being lost
  // What stands on the shore stands in the water too.
  vec3 mir = heaven(r, max(0.02, r.y)); float occ = 0.0;
  if (inside > 0.0) { vec2 rd = r.xz; float s = 0.05; for (int i = 0; i < 4; i++) { float hq = texture(uH, clamp(uvOf(vW.xz + rd * s), 0.0, 1.0)).r; occ = max(occ, smoothstep(-0.05, 0.07, hq - s * r.y)); s = s * 1.9 + 0.03; } }
  mir = mix(mir, vec3(0.30, 0.22, 0.15) * (uSunC * 0.30 + uAmb * 0.8), occ * inside * 0.85);
  c = mix(c, mir, clamp(fres + occ * inside * 0.14, 0.0, 1.0));
  vec3 S = normalize(vec3(uGlow.x, 0.40, uGlow.z)); float nh = max(0.0, dot(n, normalize(S + V)));
  c += uSunC * (pow(nh, 420.0) * 0.95 + pow(nh, 60.0) * 0.045) * (0.45 + 0.55 * sh) * (1.0 - 0.9 * T.b * inside); // no glitter under mist: mist must stay readable
  // Surf: crests that run in, thin out and break into lace. It says nothing but "shore".
  float bub = texture(uN, vW.xz * 7.5 + vec2(t * 0.02, -t * 0.03)).r * 0.55 + d3.r * 0.45, wash = 0.15 + 0.05 * uSurge;
  float crest = pow(0.5 + 0.5 * sin(depth * 78.0 + t * 1.15 + a.r * 7.0), 5.0) * smoothstep(wash, 0.015, depth) * smoothstep(0.030, 0.010, fd);
  float edge = smoothstep(0.012 + 0.030 * a.r * b.r + fd * 0.5 + 0.024 * uSurge, 0.0, depth + (d3.r - 0.5) * 0.016 - 0.004 * sin(t * 0.85 + a.r * 9.0));
  float thick = edge * 1.05 + crest * (0.62 + 0.45 * uSurge), foam = clamp(smoothstep(0.72, 0.16, bub + 0.70 - thick * 0.80) * smoothstep(0.03, 0.30, thick), 0.0, 1.0) * inside; // thin foam is lace, thick foam is whole
  c = mix(c, (uSunC * 0.42 * (0.45 + 0.55 * sh) + uAmb) * 1.12, foam * 0.86);
  float alpha = clamp(body * 0.93 + 0.08 + foam * 0.9, 0.0, 1.0); alpha = mix(1.0, mix(alpha, 1.0, smoothstep(0.30, 0.48, depth)), inside);
  if (uGhost > 0.0) { float l = was(T.g, vW) * inside * uGhost; c = mix(c, vec3(1.0, 0.78, 0.45), l); alpha = max(alpha, l); }
  o = vec4(tone(haze(c, vW)), alpha);
}`],
  mist: [GLSL + `in vec2 aP; out vec3 vW; uniform float uY; void main(){ vW = vec3(uBox.x + aP.x * uBox.z, uY, uBox.y + aP.y * uBox.w); gl_Position = uVP * vec4(bend(vW), 1.0); }`,
  FRAG + `in vec3 vW; out vec4 o; uniform float uY, uTopY;
void main(){
  vec2 uv = uvOf(vW.xz); vec4 T = texture(uH, uv); float m = T.b; if (m < 0.02) discard;
  float k = uY / uTopY; vec2 d = vec2(uTime * 0.013, uTime * 0.004) * (0.5 + k);
  vec3 a3 = texture(uN, vW.xz * 0.26 + d + k * 0.21).rgb; float a = a3.r, thin = 0.80 - m * 0.75 + k * 0.24;
  if (a * 0.62 + 0.38 + m * 0.25 <= thin) discard; // clear air whatever the finer noise says: most of the upper layers
  float b = texture(uN, vW.xz * 0.85 - d * 1.7 + k * 0.45 + (a3.gb - 0.5) * 0.22).r;
  float n = a * 0.62 + b * 0.38;
  float dens = smoothstep(thin, 1.10 - m * 0.50 + k * 0.18, n + m * 0.25); if (dens <= 0.0) discard;
  float soft = smoothstep(0.0, 0.12, uY - T.r); vec2 e = smoothstep(vec2(0.0), vec2(0.10), uv) * smoothstep(vec2(0.0), vec2(0.10), 1.0 - uv);
  float al = dens * soft * e.x * e.y * (0.16 + 0.25 * m);
  float lit = clamp(0.5 + (dot(a3.gb - 0.5, normalize(uSun.xz)) * 1.6) + (b - 0.5) * 0.5, 0.0, 1.0); // folds catch the light on one side
  vec3 c = mix(uAmb * 1.15 + uLow * 0.22, uMistC, clamp(0.12 + 0.62 * k + 0.42 * lit, 0.0, 1.0)); o = vec4(tone(haze(c, vW)) * al, al);
}`],
};

/* ---- small matrix kit ---- */
function mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
function lookAt(e, t) {
  const n = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); }, x3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const z = n([e[0] - t[0], e[1] - t[1], e[2] - t[2]]), x = n(x3([0, 1, 0], z)), y = x3(z, x), d = (a) => -(a[0] * e[0] + a[1] * e[1] + a[2] * e[2]);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1]);
}
function invert(m) {
  const a = Array.from({ length: 4 }, (_, r) => [...Array.from({ length: 4 }, (_, c) => m[c * 4 + r]), ...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0))]);
  for (let i = 0; i < 4; i++) { let p = i; for (let r = i; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r; [a[i], a[p]] = [a[p], a[i]]; const d = a[i][i]; a[i] = a[i].map((v) => v / d); for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; a[r] = a[r].map((v, c) => v - f * a[i][c]); } }
  const o = new Float32Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = a[r][4 + c]; return o;
}
/** How hard the device is finding it, after a frame that took gap ms. Past 12, draw fewer pixels. A very slow one gets there in a few frames; a pause of a second or more is not a frame. */
function strain(slow, gap) { return gap >= 1000 ? slow : gap > 60 ? slow + 5 : gap > 26 ? slow + 1 : gap < 20 ? Math.max(0, slow - 0.5) : slow; }
let paceFound = 1; // what this device managed last time, so coming back does not start slow again

class LandView {
  /** onFrame runs after every drawn frame, so labels can follow. Throws when WebGL2 is missing. */
  constructor(canvas, { onFrame = () => {}, still = false } = {}) {
    this.canvas = canvas; this.onFrame = onFrame; this.still = still;
    this.cam = { yaw: 0, pitch: TILT, zoom: 1, fx: 0, fz: 0 }; this.goal = { ...this.cam }; this.speed = { yaw: 0, pitch: 0, zoom: 0, fx: 0, fz: 0 };
    this.trip = null; this.lift = 1; this.spin = 0; this.surge = 0; this.rises = [];
    this.est = 0; this.sunAt = 1; this.dark = true; this.pick = null; this.ghostOn = 0;
    this.time = 40; this.alive = 0; this.raf = 0; this.last = 0; this.scale = still || !window.matchMedia('(pointer: coarse)').matches ? 1 : 0.8; if (!still) this.scale = Math.min(this.scale, paceFound); this.slow = 0; this.frames = 0; this.visible = true;
    this.start();
    this.lost = (e) => { e.preventDefault(); this.gl = null; cancelAnimationFrame(this.raf); this.raf = 0; };
    this.back = () => { this.ground = this.sheet = this.woods = this.flock = null; this.start(); if (this.field) this.setField(this.field); this.wake(); };
    canvas.addEventListener('webglcontextlost', this.lost); canvas.addEventListener('webglcontextrestored', this.back);
  }

  start() {
    const gl = this.canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl; this.prog = {};
    for (const [name, [vs, fs]] of Object.entries(SHADERS)) {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
        gl.attachShader(p, s);
      }
      gl.bindAttribLocation(p, 0, 'aP'); gl.bindAttribLocation(p, 1, 'aI'); gl.linkProgram(p);
      const u = {}; for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0); i++) { const n = gl.getActiveUniform(p, i).name.replace('[0]', ''); u[n] = gl.getUniformLocation(p, n); }
      this.prog[name] = { p, u };
    }
    this.quad = this.mesh([-1, -1, 1, -1, -1, 1, 1, 1], [0, 1, 2, 2, 1, 3]);
    // Water: rings that widen towards the horizon.
    const v = [0, 0], ix = [], rings = [], SEG = 120; let r = 0.12; while (r < 25) { rings.push(r); r += Math.max(0.16, r * 0.045 - 0.02); }
    rings.forEach((q, a) => { for (let s = 0; s < SEG; s++) { v.push(q * Math.cos((s / SEG) * 2 * Math.PI), q * Math.sin((s / SEG) * 2 * Math.PI)); const s1 = (s + 1) % SEG, o = 1 + a * SEG; if (a === 0) ix.push(0, 1 + s, 1 + s1); else ix.push(o - SEG + s, o + s, o - SEG + s1, o - SEG + s1, o + s, o + s1); } });
    this.water = this.mesh(v, ix);
    // One tiling noise texture instead of noise arithmetic per pixel. r: soft fbm. gb: its slope.
    const S = 256, f = new Float32Array(S * S), wrap = (x, y, p) => { const xi = Math.floor(x), yi = Math.floor(y), a = x - xi, b = y - yi, m = (q) => ((q % p) + p) % p, h = (i, j) => hash2(m(i) + p * 13, m(j) + p * 7), k = a * a * (3 - 2 * a), l = b * b * (3 - 2 * b); return (h(xi, yi) * (1 - k) + h(xi + 1, yi) * k) * (1 - l) + (h(xi, yi + 1) * (1 - k) + h(xi + 1, yi + 1) * k) * l; };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { let s = 0, a = 0.5; for (let p = 5; p < 170; p *= 2) { s += a * wrap((x / S) * p, (y / S) * p, p); a *= 0.52; } f[y * S + x] = s; }
    const px = new Uint8Array(S * S * 4), at = (x, y) => f[((y + S) % S) * S + ((x + S) % S)];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const o = (y * S + x) * 4; px[o] = Math.max(0, Math.min(255, (at(x, y) - 0.22) * 440)); px[o + 1] = Math.max(0, Math.min(255, 128 + (at(x - 1, y) - at(x + 1, y)) * 900)); px[o + 2] = Math.max(0, Math.min(255, 128 + (at(x, y - 1) - at(x, y + 1)) * 900)); px[o + 3] = 255; }
    this.noise = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.heights = gl.createTexture(); this.lightmap = gl.createTexture(); this.fbo = gl.createFramebuffer();
  }
  mesh(v, ix) {
    const gl = this.gl, vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const e = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, e); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(ix), gl.STATIC_DRAW); gl.bindVertexArray(null);
    return { vao, b, e, n: ix.length };
  }

  /** Copies of one small shape. each: [x, z, a, b] per copy. */
  crowd(shape, each) {
    const gl = this.gl, vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const bufs = [[shape, 3], [each, 4]].map(([v, size], i) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(i, i); return b; });
    gl.bindVertexArray(null);
    return { vao, bufs, n: shape.length / 3, count: each.length / 4, free: () => { gl.deleteVertexArray(vao); bufs.forEach((b) => gl.deleteBuffer(b)); } };
  }
  /** Fixed spots for trees and birds. The shader stands them up only where the ground is above the green line. */
  settleLife(field) {
    [this.woods, this.flock].forEach((c) => c && c.free());
    const trees = [], birds = [], per = Math.min(170, Math.floor(3000 / field.nodes.length));
    field.nodes.forEach((n, a) => {
      for (let i = 0; i < per; i++) { const q = hash2(i * 7 + 1, a * 13 + 5), ang = i * 2.39996 + q, d = 0.055 + 0.40 * ((i + 0.5) / per) ** 0.75; if (vnoise((n.x + d * Math.cos(ang)) * 6, (d * Math.sin(ang) - n.y) * 6) > 0.20) trees.push(n.x + d * Math.cos(ang), -n.y + d * Math.sin(ang), 0.028 + 0.022 * hash2(i, a + 91), q); }
      for (let i = 0; i < 3; i++) birds.push(n.x, -n.y, i * 0.55 + a * 1.9, hash2(i + 3, a + 40));
    });
    const cone = [], S = 5; for (const [r, y0, y1] of [[0.34, 0.12, 0.72], [0.23, 0.48, 1]]) for (let i = 0; i < S; i++) { const p = (j) => [r * Math.cos((j / S) * 6.2832), y0, r * Math.sin((j / S) * 6.2832)]; cone.push(...p(i), ...p(i + 1), 0, y1, 0); }
    this.woods = this.crowd(cone, trees); this.flock = this.crowd([0, 0, 0.18, -1, 0, -0.12, 0, 0, -0.14, 0, 0, 0.18, 0, 0, -0.14, 1, 0, -0.12], birds);
  }

  setField(field) {
    const gl = this.gl; this.field = field; if (!gl) return;
    if (this.ground) { gl.deleteVertexArray(this.ground.vao); gl.deleteBuffer(this.ground.b); gl.deleteBuffer(this.ground.e); }
    const nx = Math.min(210, field.nx), nz = Math.min(210, field.nz), v = [], ix = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) v.push(i / (nx - 1), j / (nz - 1));
    for (let j = nz - 2; j >= 0; j--) for (let i = 0; i < nx - 1; i++) { const o = j * nx + i; ix.push(o, o + nx, o + 1, o + 1, o + nx, o + nx + 1); } // nearest row first, so ground behind a hill is never coloured in
    this.ground = this.mesh(v, ix);
    this.settleLife(field);
    this.sheet = this.sheet || this.mesh([0, 0, 1, 0, 0, 1, 1, 1], [0, 1, 2, 2, 1, 3]);
    const flat = (tex, w, h, inner, type, data) => { gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, gl.RGBA, type, data); for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val); };
    flat(this.heights, field.nx, field.nz, gl.RGBA16F, gl.FLOAT, field.data);
    flat(this.lightmap, field.nx, field.nz, gl.RGBA8, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.lightmap, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.dirtyHeights = true;
  }
  /** Call after field.shape(). */
  touch() { this.dirtyHeights = true; this.draw(); }

  /* ---- when to draw ---- */
  /** Draw once, soon. */
  draw() { if (!this.raf && this.gl && this.visible) this.raf = requestAnimationFrame((t) => this.tick(t)); }
  /** Let wind and water move for a while, then settle. */
  wake(seconds = 7) { if (!this.still) this.alive = Math.max(this.alive, seconds); this.draw(); }
  setVisible(on) { this.visible = on; if (!on) { cancelAnimationFrame(this.raf); this.raf = 0; } else this.draw(); }

  /** Travel to the goal as one movement. */
  fly(seconds = 1.5, rise = 0.12) { if (this.still) { this.draw(); return; } this.trip = { from: { ...this.cam }, at: 0, seconds, rise }; for (const k in this.speed) this.speed[k] = 0; this.spin = 0; this.wake(seconds + 1.5); }
  /** A hand on the land takes over from any flight. */
  hold() { if (this.trip) { this.trip = null; this.goal.yaw = this.cam.yaw; this.goal.pitch = this.cam.pitch; this.lift = 1; } this.spin = 0; }

  tick(t) {
    this.raf = 0;
    const gap = this.last ? t - this.last : 16; this.last = t;
    const dt = Math.min(0.05, gap / 1000), c = this.cam, g = this.goal;
    let moving = false;
    if (this.spin) { g.yaw = Math.max(-1.2, Math.min(1.2, g.yaw + this.spin * dt)); this.spin *= Math.exp(-dt * 3.4); if (Math.abs(this.spin) < 0.02) this.spin = 0; moving = true; } // a push keeps turning, then settles
    if (this.still) { Object.assign(c, g); this.trip = null; this.lift = 1; }
    else if (this.trip) { // a flight: slow away, slow in, and a little higher in between
      const p = this.trip; p.at = Math.min(1, p.at + dt / p.seconds); const k = p.at, e = k * k * k * (k * (k * 6 - 15) + 10);
      for (const q in c) c[q] = p.from[q] + (g[q] - p.from[q]) * e;
      this.lift = 1 - p.rise * Math.sin(Math.PI * e); moving = true; if (k >= 1) { this.trip = null; this.lift = 1; }
    } else for (const q in c) { // otherwise a spring that never overshoots
      const d = g[q] - c[q], v = this.speed[q];
      if (Math.abs(d) < 0.0006 && Math.abs(v) < 0.004) { c[q] = g[q]; this.speed[q] = 0; continue; }
      const w = 9, x = (v - w * d) * dt, f = Math.exp(-w * dt); c[q] = g[q] - (d - x) * f; this.speed[q] = (v - w * x) * f; moving = true;
    }
    if (this.alive > 0) { this.time += dt * Math.min(1, this.alive / 2.5); this.alive = Math.max(0, this.alive - dt); moving = true; }
    // Too slow for this device: fewer pixels, not fewer frames. Judged only between back-to-back frames.
    if (this.streak > 3) { this.slow = strain(this.slow, gap); if (this.slow > 12 && this.scale > 0.5) { this.scale *= 0.8; this.slow = 0; if (!this.still) paceFound = this.scale; } }
    this.render();
    if (this.onStep && this.onStep(dt)) moving = true;
    this.streak = moving ? (this.streak || 0) + 1 : 0;
    if (moving) { this.sharp = false; this.draw(); } else { this.last = 0; if (this.scale < 1 && !this.sharp) { this.sharp = true; this.render(); } } // at rest, always full detail
  }

  /* ---- camera ---- */
  frame() {
    const cv = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2) * (this.sharp ? 1 : this.scale), W = Math.max(1, Math.round(cv.clientWidth * dpr)), H = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const f = this.field, asp = W / H, inset = this.inset || { left: 0, right: 0, top: 0, bottom: 0 };
    const tan = Math.tan(FOV / 2), dist = this.fit(asp, inset, tan) / (this.cam.zoom * this.lift), { yaw, pitch } = this.cam;
    const cx = f.x0 + f.w / 2 + this.cam.fx, cz = f.z0 + f.d / 2 + this.cam.fz;
    this.vp = this.aim(cx, cz, yaw, pitch, dist, asp, inset, tan);
  }
  aim(cx, cz, yaw, pitch, dist, asp, inset, tan) {
    this.focus = [cx, 0.1, cz];
    this.eye = [cx + Math.sin(yaw) * Math.cos(pitch) * dist, 0.1 + Math.sin(pitch) * dist, cz + Math.cos(yaw) * Math.cos(pitch) * dist];
    const n = 0.2, z = 90, P = new Float32Array([1 / (tan * asp), 0, 0, 0, 0, 1 / tan, 0, 0, -(inset.left - inset.right), -(inset.bottom - inset.top), (z + n) / (n - z), -1, 0, 0, (2 * z * n) / (n - z), 0]);
    return mul(P, lookAt(this.eye, this.focus));
  }
  /** Closest distance from which every hill, with room for its shore and label, is inside the free part of the stage. */
  fit(asp, inset, tan) {
    const key = [asp.toFixed(3), this.goal.pitch > 0.9, ...Object.values(inset).map((v) => v.toFixed(3))].join();
    if (this.fitKey === key && this.fitField === this.field) return this.fitted;
    const f = this.field, cx = f.x0 + f.w / 2, cz = f.z0 + f.d / 2, pts = f.nodes.flatMap((n) => [[n.x - 0.5, 0, -n.y], [n.x + 0.5, 0, -n.y], [n.x, 0, -n.y + 0.42], [n.x, 0.72, -n.y]]);
    let lo = 1.8, hi = 60;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2, m = this.aim(cx, cz, 0, this.goal.pitch > 0.9 ? MAP_TILT : TILT, mid, asp, inset, tan);
      const ok = pts.every(([x, y, z]) => { const Y = y - ((x - cx) ** 2 + (z - cz) ** 2) / (2 * BEND), w = m[3] * x + m[7] * Y + m[11] * z + m[15], X = (m[0] * x + m[4] * Y + m[8] * z + m[12]) / w, V = (m[1] * x + m[5] * Y + m[9] * z + m[13]) / w; return w > 0.3 && X > -1 + 2 * inset.left && X < 1 - 2 * inset.right && V > -1 + 2 * inset.bottom && V < 1 - 2 * inset.top; });
      if (ok) hi = mid; else lo = mid;
    }
    this.fitKey = key; this.fitField = f; this.fitted = Math.max(3.4, hi);
    return this.fitted;
  }
  /** Stage position of a world point, in CSS pixels, with its distance. */
  project(x, y, z) {
    if (!this.vp) return null;
    const dx = x - this.focus[0], dz = z - this.focus[2], Y = y - (dx * dx + dz * dz) / (2 * BEND), m = this.vp;
    const w = m[3] * x + m[7] * Y + m[11] * z + m[15];
    return { x: ((m[0] * x + m[4] * Y + m[8] * z + m[12]) / w * 0.5 + 0.5) * this.canvas.clientWidth, y: (0.5 - (m[1] * x + m[5] * Y + m[9] * z + m[13]) / w * 0.5) * this.canvas.clientHeight, w };
  }

  sky() {
    const s = SKIES[this.dark ? 'dark' : 'light'], e = this.est, mix = (k) => s.past[k].map((v, i) => v + (s.est[k][i] - v) * e), out = {};
    for (const k in s.past) out[k] = mix(k);
    // The sun crosses the sky while things happen and is low in the west today. Past today it sets and the moon comes up.
    const night = e > 0.5, day = this.sunAt, az = night ? 0.80 : 2.75 - day * 2.33, el = night ? 0.60 : 0.72 - 0.26 * day - 0.18 * (1 - day) ** 3;
    out.dir = [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
    // The discs themselves stay inside the picture, whatever its width. On a phone they stay at the horizon, clear of the words.
    const span = Math.atan(Math.tan(FOV / 2) * this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight)), sun = span * (-0.34 + 0.64 * day), moon = span * 0.34,
      small = this.canvas.clientWidth < 760, up = small ? 0.046 : 0.055 + 0.13 * Math.sin(Math.PI * Math.min(1, day * 1.02));
    out.orbs = [sun, up - 0.26 * e, moon, -0.10 + (small ? 0.142 : 0.165) * e]; const g = night ? moon : sun; out.glow = [Math.sin(g), 0, -Math.cos(g)];
    const k = Math.min(1, Math.abs(1 - 2 * e) * 1.3 + 0.12); out.sun = (night ? s.est : s.past).sun.map((v) => v * k);
    return out;
  }

  render() {
    const gl = this.gl, f = this.field; if (!gl || !f || !this.ground) return;
    this.frame(); this.frames++;
    const sky = this.sky(), horizon = -Math.sin(Math.acos(BEND / (BEND + this.eye[1]))), key = sky.dir.map((v) => v.toFixed(3)).join();
    const use = (name) => {
      const { p, u } = this.prog[name]; gl.useProgram(p);
      const s3 = (n, v) => u[n] && gl.uniform3fv(u[n], v), s1 = (n, v) => u[n] && gl.uniform1f(u[n], v);
      if (u.uVP) gl.uniformMatrix4fv(u.uVP, false, this.vp);
      s3('uEye', this.eye); s3('uFocus', this.focus); if (u.uBox) gl.uniform4f(u.uBox, f.x0, f.z0, f.w, f.d);
      s3('uSun', sky.dir); s3('uSunC', sky.sun); s3('uAmb', sky.amb); s3('uTop', sky.top); s3('uLow', sky.low); s3('uDeep', sky.deep); s3('uShoal', sky.shoal); s3('uMistC', sky.mist); s3('uGlow', sky.glow); s1('uHorizon', horizon); s1('uSurge', this.surge);
      s1('uTime', this.time); s1('uEst', this.est); s1('uDark', this.dark ? 1 : 0); s1('uGhost', this.ghostOn);
      s1('uRelief', LAND.RELIEF); s1('uSea', LAND.SEA); s1('uTree', LAND.TREELINE);
      if (u.uPick) gl.uniform4f(u.uPick, this.pick ? this.pick.x : 0, this.pick ? this.pick.z : 0, 0.34, this.pick ? 1 : 0);
      [['uH', this.heights], ['uL', this.lightmap], ['uN', this.noise]].forEach(([n, tex], i) => { if (u[n]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(u[n], i); } });
      if (u.uRise) { const v = new Float32Array(RISES * 4); this.rises.slice(0, RISES).forEach((q, i) => v.set(q, i * 4)); gl.uniform4fv(u.uRise, v); s1('uRises', Math.min(RISES, this.rises.length)); }
      return { u, s1 };
    };
    const put = (m) => { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0); };
    if (this.dirtyHeights || key !== this.lightKey) {
      if (this.dirtyHeights) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.heights); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, f.nx, f.nz, gl.RGBA, gl.FLOAT, f.data); }
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, f.nx, f.nz); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      const { u } = use('light'); gl.uniform2f(u.uTexel, 1 / f.nx, 1 / f.nz); put(this.quad);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.dirtyHeights = false; this.lightKey = key;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); use('ground'); put(this.ground);
    for (const [name, m] of [['tree', this.woods], ['bird', this.flock]]) { if (name === 'bird' && this.est > 0.5) continue; use(name); gl.bindVertexArray(m.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, m.n, m.count); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); use('water'); put(this.water); // writes depth: the sea hides its own far side
    gl.disable(gl.BLEND); gl.depthFunc(gl.LEQUAL); // the sky comes after land and sea, so only what is left of it is worked out
    { const { u } = use('sky'); gl.uniformMatrix4fv(u.uInv, false, invert(this.vp)); gl.uniform4fv(u.uOrbs, sky.orbs); put(this.quad); }
    gl.depthFunc(gl.LESS); gl.enable(gl.BLEND);
    gl.depthMask(false); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); { const { s1 } = use('mist'); s1('uTopY', 0.62); for (let i = 1; i <= 7; i++) { s1('uY', 0.62 * (i / 7) ** 1.25); put(this.sheet); } }
    gl.depthMask(true); gl.bindVertexArray(null);
    this.onFrame(this);
  }

  destroy() {
    cancelAnimationFrame(this.raf); this.raf = 0; this.canvas.removeEventListener('webglcontextlost', this.lost); this.canvas.removeEventListener('webglcontextrestored', this.back);
    const x = this.gl && this.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); this.gl = null;
  }
}
