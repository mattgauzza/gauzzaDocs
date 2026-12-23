// The oil paint model's shaders (WebGL2), from prototypes/paintmodel. See engine.ts for what each pass does.
/* eslint-disable */
export const VS_QUAD = `#version 300 es
in vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`

const KM = `
vec3 ks(vec3 R) { R = clamp(R, 0.03, 0.996); return (1.0 - R) * (1.0 - R) / (2.0 * R); }
vec3 refl(vec3 k) { return 1.0 + k - sqrt(k * k + 2.0 * k); }`

// one capsule per bristle: from the tip back along the stroke, as long as the bristle lies on the canvas
export const VS_BRISTLE = `#version 300 es
precision highp float;
in vec2 aCorner;
in vec4 aI0;      // tip x, tip y, direction x, direction y
in vec4 aI1;      // radius, contact length, strength, bristle index
uniform vec2 uSize;
uniform float uMixSeed;
uniform highp sampler2D uB;
out vec2 vLocal; out float vR, vLc, vS, vMix; out vec4 vPaint;
void main() {
  vec2 tip = aI0.xy, d = aI0.zw, n = vec2(-d.y, d.x);
  float r = aI1.x, lc = aI1.y;
  float t = mix(-r - 1.0, lc + r + 1.0, aCorner.y * 0.5 + 0.5);
  float x = aCorner.x * (r + 1.0);
  vec2 p = tip - d * t + n * x;
  vLocal = vec2(x, t); vR = r; vLc = lc; vS = aI1.z;
  vPaint = texelFetch(uB, ivec2(int(aI1.w), 0), 0);
  // how much this bristle works the wet paint under it into what it lays: some lay clean paint, some drag (marbling)
  float h = fract(sin(aI1.w * 12.9898 + uMixSeed * 78.233) * 43758.5453);
  vMix = 0.4 + h * h * 1.2;
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
}`
export const FS_BRISTLE = `#version 300 es
precision highp float;
in vec2 vLocal; in float vR, vLc, vS, vMix; in vec4 vPaint;
layout(location = 0) out vec4 o0;   // colour * contact, contact
layout(location = 1) out vec4 o1;   // load * contact, mixing * contact
void main() {
  float t = vLocal.y, along = clamp(t, 0.0, vLc);
  float dist = length(vec2(vLocal.x, t - along));
  float c = vS * (1.0 - smoothstep(vR - 0.5, vR + 0.5, dist)) * mix(1.0, 0.55, along / max(vLc, 1.0));
  if (c <= 0.001) discard;
  o0 = vec4(vPaint.rgb * c, c);
  o1 = vec4(vPaint.a * c, vMix * c, 0.0, c);
}`

export const FS_CANVAS = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uC0, uC1, uG;
uniform vec2 uDir;
uniform float uFloor, uPush, uDep, uPick, uFilm, uFwd, uSeed, uDepth;
out vec4 o;
` + KM + `
float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }
float vnoise(vec2 q) {
  vec2 i = floor(q), f = q - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float contact(ivec2 q) { return min(texelFetch(uC0, q, 0).a, 1.0); }
float base(ivec2 q) { return texelFetch(uG, q, 0).r * 0.25; }
// paint above the bristles' floor gets shoved, but only as deep as the bristles reach into it: a brush over thick paint
// built up by earlier passes rides on it rather than plowing it all into a rim
float shove(ivec2 q, vec4 P) { return contact(q) * uPush * clamp(P.a - uFloor, 0.0, uDepth); }
// which way paint at q is shoved: away from the middle of the contact, and ahead of the brush
vec2 outward(ivec2 q) {
  float gx = contact(q + ivec2(1, 0)) - contact(q - ivec2(1, 0));
  float gy = contact(q + ivec2(0, 1)) - contact(q - ivec2(0, 1));
  vec2 side = vec2(-uDir.y, uDir.x);
  vec2 g = -side * dot(vec2(gx, gy), side);     // a brush shoves wet paint aside, not back and forth along its path
  float m = length(g);
  vec2 dir = m > 0.02 ? g / m : uDir;
  return normalize(dir + uDir * uFwd);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  vec4 C0 = texelFetch(uC0, p, 0);
  float c = min(C0.a, 1.0);
  // paint shoved in from the neighbours
  float gv = 0.0; vec3 gks = vec3(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (i == 0 && j == 0) continue;
    ivec2 q = p + ivec2(i, j);
    vec4 Pq = texelFetch(uP, q, 0);
    float dq = shove(q, Pq);
    if (dq <= 0.0) continue;
    vec2 toP = -normalize(vec2(float(i), float(j)));
    float w = max(dot(outward(q), toP), 0.0);
    w = w * w * 0.5;
    gv += dq * w; gks += dq * w * ks(Pq.rgb);
  }
  float d = shove(p, P);
  float rest = max(P.a - d, 0.0);
  // a brush lifts wet paint, but not the stain it has left in the canvas
  float pick = c * uPick * max(rest - 0.12, 0.0);
  rest -= pick;
  // the bristles lay down what they carry
  vec4 C1 = texelFetch(uC1, p, 0);
  float load = c > 0.0 ? C1.r / max(C0.a, 1e-4) : 0.0;
  float mixing = c > 0.0 ? C1.g / max(C0.a, 1e-4) : 1.0;
  vec3 bcol = c > 0.0 ? C0.rgb / max(C0.a, 1e-4) : vec3(0.5);
  // where a dry brush catches: the weave's high points, and streaks along the stroke (bristles skipping), not a dot grid
  vec2 side = vec2(-uDir.y, uDir.x);
  float streak = vnoise(vec2(dot(vec2(p), uDir) / 16.0, dot(vec2(p), side) / 1.7));
  float tooth = mix(texelFetch(uG, p, 0).r, streak, 0.6);
  float dep = c * uDep * max(load, 0.0) * mix(smoothstep(0.75 - load, 0.95 - load, tooth), 1.0, smoothstep(0.35, 0.7, load)) * mix(4.0, 1.0, smoothstep(0.1, 0.5, load));
  // on paint that's already thick a loaded brush mostly trades paint: its colour goes on, but it builds little more height
  float depV = dep * (1.0 - 0.8 * smoothstep(0.9, 2.2, rest + gv));
  float vol = rest + gv + depV;
  // only the top film of what was there mixes with paint arriving on top of it
  // what was there and what was shoved in form the wet layer underneath; fresh paint lies on top of it
  float under = rest + gv;
  vec3 kUnder = under > 1e-5 ? (rest * ks(P.rgb) + gks) / under : ks(P.rgb);
  float wu = min(under, uFilm * mixing);
  float wsum = wu + dep;
  vec3 col = P.rgb;
  if (wsum > 1e-5) col = refl((wu * kUnder + dep * ks(bcol)) / wsum);
  else if (under > 1e-5) col = refl(kUnder);
  o = vec4(col, vol);
}`

// the brush drags the wet paint it touches along with it: each pixel under the brush takes paint from a little behind it,
// so colours are pulled into each other and smoothed (sampled between pixels, which blends them)
export const FS_SMEAR = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uC0;
uniform vec2 uDir;
uniform float uSmear, uStep, uSoften;
out vec4 o;
` + KM + `
// the paint around a point between pixels: its volume, and its pigment weighted by volume
void around(vec2 f, out float vol, out vec3 k) {
  ivec2 i = ivec2(floor(f)); vec2 t = f - floor(f);
  vec4 a = texelFetch(uP, i, 0), b = texelFetch(uP, i + ivec2(1, 0), 0), d = texelFetch(uP, i + ivec2(0, 1), 0), e = texelFetch(uP, i + ivec2(1, 1), 0);
  vec4 w = vec4((1.0 - t.x) * (1.0 - t.y), t.x * (1.0 - t.y), (1.0 - t.x) * t.y, t.x * t.y);
  vol = dot(w, vec4(a.a, b.a, d.a, e.a));
  k = w.x * a.a * ks(a.rgb) + w.y * b.a * ks(b.rgb) + w.z * d.a * ks(d.rgb) + w.w * e.a * ks(e.rgb);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  float c = min(texelFetch(uC0, p, 0).a, 1.0) * uSmear;
  if (c <= 0.001) { o = P; return; }
  vec2 f = vec2(p) - uDir * uStep;
  float vol; vec3 k;
  around(f, vol, k);
  // a soft blending brush also works the paint sideways: neighbouring colours melt into each other
  if (uSoften > 0.0) {
    vec2 side = vec2(-uDir.y, uDir.x) * 1.6;
    float v1, v2; vec3 k1, k2;
    around(f + side, v1, k1);
    around(f - side, v2, k2);
    float s = uSoften * 0.5;
    vol = vol * (1.0 - s) + (v1 + v2) * 0.5 * s;
    k = k * (1.0 - s) + (k1 + k2) * 0.5 * s;
  }
  // what's dragged in mixes with what's here, by how much of each there is
  float mine = P.a * (1.0 - c), theirs = vol * c;
  float all = mine + theirs;
  vec3 col = all > 1e-5 ? refl((mine * ks(P.rgb) + c * k) / all) : P.rgb;
  o = vec4(col, all);
}`

// each bristle: lays down paint, picks up a little of what it touches
export const FS_BRUSH = `#version 300 es
precision highp float;
uniform highp sampler2D uB, uP;
uniform vec4 uTip[256];
uniform float uDep, uPick, uDirty;
out vec4 o;
` + KM + `
void main() {
  int i = int(gl_FragCoord.x);
  vec4 B = texelFetch(uB, ivec2(i, 0), 0);
  vec4 t = uTip[i];
  float s = t.z;
  if (s <= 0.0) { o = B; return; }
  vec4 P = texelFetch(uP, ivec2(t.xy), 0);
  float spent = s * uDep * B.a * t.w;
  float got = s * uPick * min(P.a, 0.6) * uDirty;
  float keep = max(B.a - spent, 0.0);
  float a = keep + got;
  vec3 col = a > 1e-5 ? refl((keep * ks(B.rgb) + got * ks(P.rgb)) / a) : B.rgb;
  o = vec4(col, a);
}`

export const FS_LEVEL = `#version 300 es
precision highp float;
uniform highp sampler2D uP;
uniform float uLevel;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  // paint levels only within paint: bare canvas beside a stroke is a wall, not somewhere for it to run to (flowing
  // there thinned every stroke's edge, so edges went soft and the ground showed, and the bare pixels it reached have no
  // colour of their own, which showed as a dark haze round strokes)
  float a = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 q = p + ivec2(k == 0 ? 1 : k == 1 ? -1 : 0, k == 2 ? 1 : k == 3 ? -1 : 0);
    float an = texelFetch(uP, q, 0).a;
    a += an > 0.02 ? an : P.a;
  }
  o = vec4(P.rgb, P.a > 0.02 ? mix(P.a, a * 0.25, uLevel * smoothstep(0.0, 0.3, P.a)) : P.a);
}`

export const FS_RENDER = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uG, uGroundTex;
uniform vec3 uGround;
uniform float uUseTex;   // 1: the ground is a picture (a painting reopened without its wet paint), 0: a toned colour
uniform float uRelief, uSheen;
out vec4 o;
vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// the weave shows through thin paint; paint with body buries it
float h(ivec2 q) { float a = texelFetch(uP, q, 0).a; return a + texelFetch(uG, q, 0).r * 0.12 * (1.0 - smoothstep(0.1, 0.7, a)); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  float g = texelFetch(uG, p, 0).r;
  vec3 ground = uUseTex > 0.5 ? texelFetch(uGroundTex, p, 0).rgb : uGround * (0.9 + 0.15 * g);
  // oil paint hides what's under it: a stroke of ordinary paint (volume 0.3 and up) covers the ground; only a scrub
  // of very thin paint lets it through
  float cov = 1.0 - exp(-P.a * 10.0);
  vec3 col = mix(ground, P.rgb, cov);
  // light from the upper left across the paint's surface
  float hx = (h(p + ivec2(1, 0)) - h(p - ivec2(1, 0))) * 0.5;
  float hy = (h(p + ivec2(0, 1)) - h(p - ivec2(0, 1))) * 0.5;
  // only paint with body stands up: a thin film follows the canvas, so its stroke edges mustn't read as relief (embossing)
  float body = smoothstep(0.15, 1.0, P.a);
  float rel = uRelief * mix(0.3, 1.0, body);
  vec3 n = normalize(vec3(-hx * rel, -hy * rel, 1.0));
  vec3 L = normalize(vec3(-0.55, 0.6, 0.58));
  float diff = clamp(0.62 + 0.55 * dot(n, L), 0.0, 1.4) / (0.62 + 0.55 * L.z);
  // hollows between ridges sit a little in shadow
  float around = 0.0;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.785; around += h(p + ivec2(round(vec2(cos(a), sin(a)) * 3.0))); }
  float occ = clamp((around / 8.0 - h(p)) * 0.9, 0.0, 0.35) * body;
  vec3 Hh = normalize(L + vec3(0.0, 0.0, 1.0));
  // oil's gloss is a small, sharp glint on the crests of thick paint: broad sheen reads as metal or plastic
  float spec = pow(max(dot(n, Hh), 0.0), 90.0) * uSheen * 0.8 * smoothstep(0.5, 1.3, P.a);
  col = col * diff * (1.0 - occ) + spec * vec3(1.0, 0.98, 0.94);
  o = vec4(toSrgb(col), 1.0);
}`

