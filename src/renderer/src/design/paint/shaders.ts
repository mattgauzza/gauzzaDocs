// The oil paint model's shaders (WebGL2), from prototypes/paintmodel. See engine.ts for what each pass does.
/* eslint-disable */
export const VS_QUAD = `#version 300 es
in vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`

const KM = `
vec3 ks(vec3 R) { R = clamp(R, 0.004, 0.996); return (1.0 - R) * (1.0 - R) / (2.0 * R); }
vec3 refl(vec3 k) { return 1.0 + k - sqrt(k * k + 2.0 * k); }
// how strongly a paint scatters light, so how much it counts in a mixture: white is the strongest paint on the palette and
// covers; darks are weak, transparent pigments, and a trace of them mustn't turn white to grey
float strength(vec3 R) { return 0.1 + 0.9 * pow(clamp(dot(R, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0), 0.8); }`

// one capsule per bristle: from the tip back along the stroke, as long as the bristle lies on the canvas
export const VS_BRISTLE = `#version 300 es
precision highp float;
in vec2 aCorner;
in vec4 aI0;      // tip x, tip y, direction x, direction y
in vec4 aI1;      // radius, contact length, strength, bristle index
uniform vec2 uSize;
uniform float uMixSeed, uHairGroup, uHairN;   // uHairGroup: how many neighbouring bristles leave one hair mark together (the crust pass)
uniform highp sampler2D uB;
out vec2 vLocal; out float vR, vLc, vS, vMix, vHair; out vec4 vPaint;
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
  vHair = fract(sin(floor(aI1.w / max(uHairGroup, 1.0)) * 91.17 + uMixSeed * 13.7) * 43758.5453);
  vHair = mix(0.5, vHair, smoothstep(0.0, 0.3, 1.0 - abs(2.0 * (aI1.w + 0.5) / max(uHairN, 1.0) - 1.0)));   // the marks die away toward the brush's sides: no step where the stroke ends
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
}`
export const FS_BRISTLE = `#version 300 es
precision highp float;
in vec2 vLocal; in float vR, vLc, vS, vMix, vHair; in vec4 vPaint;
layout(location = 0) out vec4 o0;   // colour * contact, contact
layout(location = 1) out vec4 o1;   // load * contact, mixing * contact
void main() {
  float t = vLocal.y, along = clamp(t, 0.0, vLc);
  float dist = length(vec2(vLocal.x, t - along));
  float c = vS * (1.0 - smoothstep(vR - 0.5, vR + 0.5, dist)) * mix(1.0, 0.55, along / max(vLc, 1.0));
  if (c <= 0.001) discard;
  o0 = vec4(vPaint.rgb * c, c);
  o1 = vec4(vPaint.a * c, vMix * c, vHair * c, c);
}`

export const FS_CANVAS = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uC0, uC1, uG;
uniform vec2 uDir;
uniform float uFloor, uPush, uDep, uPick, uFilm, uFwd, uSeed, uDepth;
uniform float uLay;   // 0: a blade (fills only its gap). 1: a loaded brush: it lays its paint on top of what is there and ploughs only the top of it
uniform float uBlade, uSkip, uTilt, uHalfB; uniform vec2 uAtB;   // uAtB, uHalfB: the middle of the blade's edge and half its width   // uBlade: a rigid blade (palette knife): scrapes off all paint above its gap and piles it at its sides and ahead; uSkip: pressed lightly it rides on the high spots and misses the hollows
uniform float uCrust, uPx;   // uCrust: the bristles leave a fine crust of hair-width ridges in the paint they work, along the stroke (0 off)
out vec4 o;
` + KM + `
float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }
float vnoise(vec2 q) {
  vec2 i = floor(q), f = q - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
#ifdef BLADE
float touchAt(ivec2 q) { return min(texelFetch(uC0, q, 0).a, 1.0); }
// a blade pressed lightly touches only what stands above the surface around it
float ride(ivec2 q) {
  if (uSkip <= 0.0) return 1.0;
  vec2 s = vec2(-uDir.y, uDir.x);
  float h = 0.45 * clamp(texelFetch(uP, q, 0).a, 0.0, 1.0) + 0.2 * texelFetch(uG, q, 0).r + 0.5 * vnoise(vec2(dot(vec2(q), uDir) / (9.0 * uPx), dot(vec2(q), s) / (3.0 * uPx)) + uSeed);
  return mix(1.0, smoothstep(0.5, 0.62, h), min(uSkip, 1.0));
}
float contact(ivec2 q) { return touchAt(q) * ride(q); }
#else
float contact(ivec2 q) { return min(texelFetch(uC0, q, 0).a, 1.0); }
#endif
float volAt(vec2 f) { ivec2 i = ivec2(floor(f)); vec2 t = f - floor(f); return mix(mix(texelFetch(uP, i, 0).a, texelFetch(uP, i + ivec2(1, 0), 0).a, t.x), mix(texelFetch(uP, i + ivec2(0, 1), 0).a, texelFetch(uP, i + ivec2(1, 1), 0).a, t.x), t.y); }
float base(ivec2 q) { return texelFetch(uG, q, 0).r * 0.25; }
// paint above the bristles' floor gets shoved, but only as deep as the bristles reach into it: a brush over thick paint
// built up by earlier passes rides on it rather than plowing it all into a rim
#ifdef BLADE
// what a blade leaves is not dead level: fine scores along its path (grit, the nicks in its edge) and a slow wobble of the hand
float gapAt(ivec2 q) { vec2 s = vec2(-uDir.y, uDir.x); return uFloor * (0.72 + 0.4 * vnoise(vec2(dot(vec2(q), uDir) / (70.0 * uPx), dot(vec2(q), s) / (1.6 * uPx) + uSeed)) + 0.16 * vnoise(vec2(dot(vec2(q), uDir) / (7.0 * uPx), dot(vec2(q), s) / (9.0 * uPx)))); }
// toward its sides the blade bears less: it leaves more paint there, so a scrape's edge is a slope, not a step
float gapE(ivec2 q) { return gapAt(q) + (1.0 - touchAt(q)) * 0.7; }
float shove(ivec2 q, vec4 P) { return contact(q) * min(uBlade, 1.0) * mix(max(P.a - gapE(q), 0.0), 0.25 * clamp(P.a - gapE(q), 0.0, uDepth), uLay); }
#else
float shove(ivec2 q, vec4 P) { return contact(q) * uPush * clamp(P.a - uFloor, 0.0, uDepth); }
#endif
// which way paint at q is shoved: away from the middle of the contact, and ahead of the brush
vec2 outward(ivec2 q) {
  float gx = contact(q + ivec2(1, 0)) - contact(q - ivec2(1, 0));
  float gy = contact(q + ivec2(0, 1)) - contact(q - ivec2(0, 1));
  vec2 side = vec2(-uDir.y, uDir.x);
  vec2 g = -side * dot(vec2(gx, gy), side);     // a brush shoves wet paint aside, not back and forth along its path
  float m = length(g);
  vec2 dir = m > 0.02 ? g / m : uDir;
#ifdef BLADE
  // what a blade scrapes up is squeezed out to both its sides, more to the side it slants toward
  float u = clamp(dot(vec2(q) - uAtB, side) / max(uHalfB, 1.0), -1.0, 1.0);
  return normalize((m > 0.02 ? dir * 0.6 : vec2(0.0)) + uDir * (0.35 + uFwd) + side * (uTilt * 0.35 + u * 0.9));
#else
  return normalize(dir + uDir * uFwd);
#endif
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  vec4 C0 = texelFetch(uC0, p, 0);
#ifdef BLADE
  float c = contact(p);
#else
  float c = min(C0.a, 1.0);
#endif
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
  // a real brush doesn't mix what it meets evenly across its width: some runs of bristles plough into the wet paint and
  // carry it (dirty streaks), the runs beside them lay clean paint on top. Colours stay side by side as streaks, not
  // averaged into one tint across the stroke (which reads as digital)
  vec2 sideM = vec2(-uDir.y, uDir.x);
  float runs = vnoise(vec2(dot(vec2(p), uDir) / 40.0, dot(vec2(p), sideM) / 2.4 + uSeed * 0.37));
#ifdef BLADE
  float mixMask = smoothstep(0.4, 0.6, vnoise(vec2(dot(vec2(p), uDir) / (90.0 * uPx), dot(vec2(p), sideM) / (2.2 * uPx) + uSeed * 0.37)));
#else
  float mixMask = smoothstep(0.42, 0.72, runs);
#endif
 //   // a blade has no hairs: what it drags comes out in long soft streaks
  float pick = c * uPick * max(rest - 0.12, 0.0) * mix(0.15, 1.9, mixMask);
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
#ifdef BLADE
  // a blade leaves paint only as deep as its gap: where wet paint already fills the gap it adds nothing and just moves that paint
  dep = mix(c * min(uDep * 4.0 * max(load, 0.0), max(gapE(p) - min(rest, gapE(p)), 0.0)), c * uDep * max(load, 0.0) * smoothstep(0.0, 0.5, load), uLay);
#endif
 //   // a blade butters paint on evenly wherever it touches
  // on paint that's already thick a loaded brush mostly trades paint: its colour goes on, but it builds little more height
  float depV = dep * (1.0 - 0.8 * smoothstep(0.9, 2.2, rest + gv));
#ifdef BLADE
  depV = dep;
#endif
  float vol = rest + gv + depV;
  if (uCrust > 0.0 && c > 0.0) {
    // each group of hairs leaves its own low ridge or furrow, the same one all the way along the stroke, so the marks follow the
    // brush round its turns. Made on a second trip along the stroke after the paint has settled (engine.ts), so settling does not flatten it
    float hsum = 0.0, csum = 0.0;   // taken over a short run along the stroke: a slanted hair line drawn cell by cell is a staircase
    for (int k = -2; k <= 2; k++) { ivec2 q = p + ivec2(round(uDir * float(k) * 0.8)); hsum += texelFetch(uC1, q, 0).b; csum += texelFetch(uC0, q, 0).a; }
    float hr = hsum / max(csum, 1e-4) - 0.5;
    float av = 0.0;
    for (int k = -2; k <= 2; k++) av += volAt(vec2(p) + sideM * float(k) * 1.1 * uPx);   // between cells: whole-cell steps on a slanted stroke leave a ladder of ticks
    av *= 0.2;
    vol = mix(vol, av + uCrust * 0.14 * hr * min(av, 1.0), min(1.0, 1.2 * c * c) * smoothstep(0.05, 0.25, min(P.a, av)));   // only where there is paint HERE: marking a bare place from its neighbours' height made paint out of nothing, and black   // on the smoothed height, by a fixed amount: going over a place again does not deepen it
  }
  // only the top film of what was there mixes with paint arriving on top of it
  // what was there and what was shoved in form the wet layer underneath; fresh paint lies on top of it
  float under = rest + gv;
  vec3 kUnder = under > 1e-5 ? (rest * ks(P.rgb) + gks) / under : ks(P.rgb);
#ifdef BLADE
  float wu = mix(under * mix(0.1, 1.6, mixMask), min(under, uFilm * mix(0.1, 2.2, mixMask)), uLay);   // the paint underneath is sheared into what the blade lays, in long streaks; a brush mixes only the top film in
#else
  float wu = min(under, uFilm * mixing * mix(0.12, 1.8, mixMask));
#endif
  float wsum = wu + dep;
  vec3 col = P.rgb;
  if (wsum > 1e-5) col = refl((wu * kUnder + dep * ks(bcol)) / wsum);
  else if (under > 1e-5) col = refl(kUnder);
  o = vec4(col, vol);
}`

// the brush drags the wet paint it touches along with it: each pixel under the brush takes paint from a little behind it,
// so colours are pulled into each other and smoothed (sampled between pixels, which blends them)
// a knife or blending stroke's light and shade, from the sample of real paint: laid where the tool touches (the shade layer)
export const FS_KSHADE = `#version 300 es
precision highp float;
uniform highp sampler2D uC0, uSurf;
uniform vec2 uSurfAt, uSurfRot, uOrigin;
uniform float uSurfScale, uSurface, uPx;
out vec4 o;
void main() {
  float c = min(texelFetch(uC0, ivec2(gl_FragCoord.xy), 0).a, 1.0);
  if (c <= 0.002) discard;
  vec2 q = (gl_FragCoord.xy - uOrigin) / uPx;
  vec2 suv = uSurfAt + (q.x * uSurfRot + q.y * vec2(-uSurfRot.y, uSurfRot.x)) * uSurfScale;
  o = vec4(vec3(mix(0.5, textureLod(uSurf, suv, 0.0).r, min(uSurface, 1.0))), c * 0.5);
}`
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
#ifdef BLADE
  o = vec4(col, P.a);   // a blade drags the colour under it; how much paint lies where is the scraping's business (dragging depth this way lost the paint at the blade's leading edge)
#else
  o = vec4(col, all);
#endif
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

const NOISE = `
float hash(vec2 q) { vec3 a = fract(vec3(q.xyx) * 0.1031); a += dot(a, a.yzx + 33.33 + uSeed); return fract((a.x + a.y) * a.z); }
float vnoise(vec2 q) {
  vec2 i = floor(q), f = q - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// where the stroke's paint starts and stops along each hair's path: the brush's shape, and hairs landing and leaving unevenly
// a brush lands and lifts at a slant (uSkew), not square to its path
float startAt(float u) { return abs(uSkew.x) * uHalf * (1.0 + sign(uSkew.x) * u) + uShape.x * uHalf * (1.0 - sqrt(max(1.0 - u * u, 0.0))) + uRagged.x * (vnoise(vec2(u * uHalf / 4.0, 3.7)) + 0.5 * vnoise(vec2(u * uHalf / 1.6, 9.1))); }
float stopAt(float u) { return uLen - abs(uSkew.y) * uHalf * (1.0 + sign(uSkew.y) * u) - uShape.y * uHalf * (1.0 - sqrt(max(1.0 - u * u, 0.0))) - uRagged.y * (vnoise(vec2(u * uHalf / 5.0, 21.3)) + 0.6 * vnoise(vec2(u * uHalf / 1.7, 27.9))); }
`

// A stroke is one slab of paint the brush lays as it goes: the strip between the row of hairs' last place and this one.
// Strips share their edges, so every pixel is painted once as the brush passes over it.
export const VS_STRIP = `#version 300 es
precision highp float;
in vec4 aStrip;     // x, y, place across the brush (-1..1 and a little over), distance along the stroke
in float aPress;
uniform vec2 uSize;
out vec2 vUS; out float vPress;
void main() { vUS = aStrip.zw; vPress = aPress; gl_Position = vec4(aStrip.xy / uSize * 2.0 - 1.0, 0.0, 1.0); }`

export const FS_STRIP = `#version 300 es
precision highp float;
in vec2 vUS; in float vPress;
uniform highp sampler2D uP, uB, uG;
uniform float uHalf, uLen, uBody, uFilm, uSeed, uPx;
uniform vec2 uShape, uRagged, uLip, uFringe, uSkew;
uniform float uCushion, uSoft, uGrit, uStiff, uHide, uDrag;
uniform float uLoose;   // 0: a dry brush breaks up on the canvas weave as woven (a regular lattice). 1: it breaks up unevenly, as on a primed, already painted surface: no rows of dots
#ifdef RIDGES
uniform float uFray, uStreak;   // uFray: both ends break into torn tongues, one set of bristle tracks each, instead of a cap (0 off). uStreak: each track a little lighter or darker, in clusters, along the whole stroke (0 off)
uniform float uMelt;   // uMelt: a thick stroke laid on wet paint ends in interleaved streaks of new and old colour, not a clean outline (0 off)
uniform float uRidges, uStopLip, uClot, uLift, uBead, uRough, uPad, uClotSm, uPile, uBend;   // uPile: paint heaps on the outside of a bend (uBend is the signed bend there: curvature times half the width)   // uRough: 1 = lumpy, merging, broken ridges (a loaded brush shoved a short way), 0 = clean, continuous, evenly spaced ridges
//   // uClot: a lumpy heap where the brush lands; uLift: crumpled branching peaks where it lifts off (both need ridges)
//   // uStopLip: a rolled bank of paint across the stop end (needs ridges); main ridges across the brush: broad, rounded, wandering by about a ridge. Only the RIDGES build of this shader has it (see engine.ts)
#endif
uniform highp sampler2D uSurf;   // a sample of a real paint surface: its light and shade (0.5 = flat), brush direction along x, repeated
uniform float uSurface;   // 0: the stroke's surface is computed. 1: it is taken from the sample: the stroke is laid flat and the sample's light and shade is kept beside the paint (the SHADE build of this shader writes it), with a side that wanders with the sample and a brush that runs dry over its high spots
uniform vec2 uSurfAt, uSurfRot; uniform float uSurfScale;   // uSurfRot: the direction the real brush ran at uSurfAt (cos, sin), so the sample is turned to run along this stroke
//   // where in the sample this stroke starts, and sample texels per picture pixel over the sample's size
uniform highp sampler2D uAlong; uniform float uAlongOn; uniform vec2 uAlongN;   // the brush's colours across (x) and along (y) the stroke, when the stroke gives them: it changes colour as it goes
uniform float uMixIn;   // 0: the stroke lays its own colour. 1: it takes the colour of the wet paint it is drawn through (smeared along the stroke), so colour does not stop at the stroke's edge
uniform vec2 uDirP;   // the way the brush is moving, in the canvas's pixels
uniform vec2 uHeap;   // how much paint heaps where the brush lands, and which side it leans to
out vec4 o;
` + KM + NOISE + `
vec4 hair(float u, int row) {
  float f = clamp((u * 0.5 + 0.5) * 256.0 - 0.5, 0.0, 255.0); int i = int(floor(f));
  return mix(texelFetch(uB, ivec2(i, row), 0), texelFetch(uB, ivec2(min(i + 1, 255), row), 0), f - floor(f));
}
// thin crests standing between flat grooves, as hairs part wet paint
float crest(float n, float k) { return pow(max(1.0 - abs(2.0 * n - 1.0), 0.0), k); }
float ridges(float x, float gap, float s, float run, float sharp, float id) {
  float c = x / gap, i = floor(c), f = c - i;
  float tall = hash(vec2(i, id)); tall = 0.25 + 0.75 * tall * tall;
  float along = 0.2 + 0.8 * smoothstep(0.25, 0.75, vnoise(vec2(i * 7.3 + id, s / run)));
  return crest(f, sharp) * tall * along;
}
#ifdef RIDGES
// the ridges of a bristle brush rise, fall and break every few ridge-widths: a short run and deep dips along the stroke
float ridgesClean(float x, float gap, float id) {
  float c = x / gap, i = floor(c), f = c - i;
  float h1 = hash(vec2(i, id + 3.0)), h2 = hash(vec2(i, id + 9.0));
  return crest(f, mix(1.4, 2.6, h2)) * (0.5 + 0.5 * h1);   // regular spacing, but each ridge its own height and sharpness
}
// a value per bristle track that neighbouring tracks (groups of about 2 to 5) share most of, so tracks act in runs
float trackH(float t, float id) {
  float gk = floor(t / 3.5 + 0.5 * hash(vec2(floor(t / 3.5), id + 1.0)));
  return mix(hash(vec2(t, id)), hash(vec2(gk, id + 7.0)), 0.7);
}
float ridgesBroken(float x, float gap, float s, float run, float sharp, float id) {
  float c = x / gap, i = floor(c), f = c - i;
  float tall = hash(vec2(i, id)); tall = 0.2 + 0.8 * tall * tall;
  float along = smoothstep(0.38, 0.62, vnoise(vec2(i * 7.3 + id, s / run)));
  return crest(f, sharp) * tall * along;
}
#endif
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  float g = texelFetch(uG, p, 0).r;
  if (uLoose > 0.0) g = mix(g, 0.45 * vnoise(vec2(p) / uPx / 1.7 + 511.0) + 0.35 * vnoise(vec2(p) / uPx / 4.1 + 523.0) + 0.2 * vnoise(vec2(p) / uPx / 9.0 + 537.0), uLoose);
  float u = vUS.x, s = vUS.y, x = u * uHalf, uc = clamp(u, -1.0, 1.0);
  float s0 = startAt(uc), s1 = stopAt(uc);
  float in0 = s - s0, in1 = s1 - s;
  // where the brush lands its hairs are pressed down and splay out from under it: ridges fan in toward the landing, and
  // past the rim the paint is pushed out in a fringe of fine spikes. Lifting off at the end does the same, less.
  // q is the place across the brush a pixel belongs to, followed along the fan
  float R = uHalf * 1.15;
  // a brush never lands evenly: paint heaps where it leans and hardly at all elsewhere, deeper here and shallower there
  float heap = uHeap.x * smoothstep(0.22, 0.62, vnoise(vec2(x / max(uHalf * 0.45, 5.0), 140.0)) * 0.65 + 0.35 * (0.5 + 0.5 * uHeap.y * u) + 0.12 * (vnoise(vec2(x / 4.0, 150.0)) - 0.5));
  float zf = uHalf * 0.35 * (0.35 + 1.1 * vnoise(vec2(x / max(uHalf * 0.3, 4.0), 145.0)));
  // the ridges come together toward where the brush landed, over about the brush's half width
  float fan0 = pow(1.0 - smoothstep(0.0, uHalf * 1.1, max(in0, 0.0)), 1.5), fan1 = pow(1.0 - smoothstep(0.0, uHalf * 0.6, max(in1, 0.0)), 1.5);
#ifdef RIDGES
  if (uStopLip > 0.0) fan0 = 0.0;   // a plain landing: the ridges are not crowded into a comb where the brush came down
#endif
  float bend = clamp(uLen / (uHalf * 4.0), 0.2, 1.0);   // a dab shorter than it's wide has no room to fan
  float q0 = x * (1.0 + 1.4 * bend * fan0) * R / max(R + min(in0, 0.0), R * 0.3), q1 = x * (1.0 + 0.7 * bend * fan1) * R / max(R + min(in1, 0.0), R * 0.3);
  // folds of every size, not a row of equal ones
  q0 += 7.0 * (vnoise(vec2(x / 9.0, 155.0)) - 0.5) * fan0 + 2.0 * (vnoise(vec2(x / 3.0, in0 / 5.0 + 160.0)) - 0.5) * fan0;
  float sp0 = heap * crest(vnoise(vec2(q0 / 3.2, 300.0)), 1.6) * (0.25 + 0.75 * vnoise(vec2(q0 / 7.0, 310.0)));
  float sp1 = crest(vnoise(vec2(q1 / 3.2, 320.0)), 1.6) * (0.25 + 0.75 * vnoise(vec2(q1 / 7.0, 330.0)));
  float xr = q0 + q1 - x;
#ifdef RIDGES
  if (uStopLip > 0.0) {
    // the tips at the stop end: a few thick lumps of paint, heavy at the root and uneven in length, not a row of hairs
    float lt = (0.45 + 0.55 * vnoise(vec2(q1 / (0.32 * uHalf), 335.0)));
    sp1 = pow(crest(vnoise(vec2(q1 / (0.12 * uHalf), 340.0)), 0.9), 1.6) * lt;
  }
#endif
  float load = hair(uc, 0).a;
  // the outline: how far inside the stroke this pixel is, with the paint catching on the canvas's threads
  float bite = (g - 0.5) * 2.6 + (vnoise(vec2(p) / uPx / 2.3) * 0.6 + vnoise(vec2(p) / uPx / 7.0) * 0.8 - 0.2 - 0.5) * 2.2;
#ifdef RIDGES
  float side = (1.0 - abs(u)) * uHalf - (vnoise(vec2(s / (uHalf * 0.9), u < 0.0 ? 5.0 : 15.0)) * uHalf * 0.06 + vnoise(vec2(s / 8.0, u < 0.0 ? 25.0 : 35.0)) * 1.8) * min(1.0, uHalf / 12.0);
#else
  float side = (1.0 - abs(u)) * uHalf - (vnoise(vec2(s / 26.0, u < 0.0 ? 5.0 : 15.0)) * uHalf * 0.16 + vnoise(vec2(s / 8.0, u < 0.0 ? 25.0 : 35.0)) * 1.8) * min(1.0, uHalf / 12.0);
#endif
  side += (vnoise(vec2(s / 1.7, u < 0.0 ? 45.0 : 55.0)) * vnoise(vec2(s / 11.0, u < 0.0 ? 47.0 : 57.0)) * 5.0 - 1.4) * min(1.0, uHalf / 20.0);
#ifdef RIDGES
  if (uClot > 0.0) side += uClot * 0.06 * uHalf * (1.0 - smoothstep(0.0, 1.2 * uHalf, max(in0, 0.0)));   // the landing swells the outline
  if (uStopLip > 0.0) side -= uHalf * 0.07 * smoothstep(0.5, 0.64, vnoise(vec2(s / (0.38 * uHalf * 2.0), u < 0.0 ? 850.0 : 860.0)));   // the side steps in at a few places
#endif
  float ends = min(in0 + uFringe.x * sp0, in1 + uFringe.y * sp1);
#ifdef RIDGES
  float frayThin = 1.0;
  float trk = floor(x / max(uHalf * 2.0 / max(uRidges, 1.0) / 3.0, 1.5));
  if (uFray > 0.0) {
    // no cap: a flat end, and every bristle track starts late and stops early by its own amount (clustered, a few long
    // stragglers), the paint thinning over each track's last stretch
    float trw = max(uHalf * 2.0 / max(uRidges, 1.0) / 3.0, 1.5);
    float ts = clamp(pow(1.25 * (0.65 * vnoise(vec2(x / (3.5 * trw), 101.0)) + 0.35 * hash(vec2(trk, 101.0))), 1.8), 0.0, 1.0);
    float te = clamp(pow(1.25 * (0.65 * vnoise(vec2(x / (3.5 * trw), 103.0)) + 0.35 * hash(vec2(trk, 103.0))), 1.8), 0.0, 1.0);
    float fs = uFray * 0.25 * 2.0 * uHalf * ts;
    float fe = uFray * 0.6 * 2.0 * uHalf * te;
    float sFlat = abs(uSkew.x) * uHalf * (1.0 + sign(uSkew.x) * uc), eFlat = uLen - abs(uSkew.y) * uHalf * (1.0 + sign(uSkew.y) * uc);
    in0 = s - sFlat - fs; in1 = eFlat - s - fe;
    ends = min(in0, in1);
    float tail = 0.9 * uHalf * (0.5 + 0.5 * trackH(trk, 105.0));
    float breakup = vnoise(vec2(x / 1.3, s / 2.6 + 80.0)) - 0.5;
    frayThin = smoothstep(0.0, tail, in1 + 0.35 * tail * breakup * 2.0) * smoothstep(0.0, 0.5 * tail, in0 + 0.2 * tail * breakup);
    frayThin = mix(1.0, frayThin, clamp(uFray * 1.3, 0.0, 1.0));
  }
  float meltM = 0.0, meltZw = 0.0;
  if (uMelt > 0.0) {
    // wet into wet: each bristle track stops at its own distance from the edge, so the side is a comb of interleaved streaks
    // (and so are the start and stop), only where wet paint lies under it. Slowly varying along the stroke.
    meltM = smoothstep(0.012, 0.1, P.a) * uMelt;
    float Zm = 0.28 * uHalf, tw = max(uHalf * 2.0 / max(uRidges, 1.0) / 3.0, 1.5), tr = floor(x / tw);
    float cutS = Zm * (0.55 * hash(vec2(tr, 61.0)) + 0.45 * vnoise(vec2(tr * 3.1 + (u < 0.0 ? 0.0 : 50.0), s / (uHalf * 0.7) + 62.0))) * 1.15;
    float cutE = Zm * (0.55 * hash(vec2(tr, 63.0)) + 0.45 * vnoise(vec2(tr * 2.3, s / (uHalf * 0.5) + 64.0))) * 1.15;
    meltZw = 1.0 - smoothstep(0.0, Zm * 1.2, side);
    if (side < 0.0) cutS = 0.0;
    side -= cutS * meltM; ends -= cutE * meltM;
  }
#endif
  float sv = 0.5, svLow = 0.5;
  if (uSurface > 0.0) {
    vec2 suv = uSurfAt + (s * uSurfRot + x * vec2(-uSurfRot.y, uSurfRot.x)) * uSurfScale;
    sv = textureLod(uSurf, suv, 0.0).r; svLow = textureLod(uSurf, suv, 3.0).r;
    side += uSurface * (svLow - 0.5) * 1.6 * uHalf * min(1.0, uHalf / 6.0);
    ends += uSurface * (svLow - 0.5) * 1.2 * uHalf;
  }
  float inside = min(side, ends) + bite * min(1.0, uHalf / 8.0) * (ends < side ? mix(0.9, 0.25, clamp(heap, 0.0, 1.0)) : 1.0);
  float cover = smoothstep(-0.5, 0.5, inside * uPx);
  float coverS = cover;   // the stroke's whole footprint, before the dry-brush breaks in its paint
  // a brush short of paint, or barely pressed, only reaches the tops of the weave and lays broken streaks
  float wet = smoothstep(0.05, 1.05, load) * smoothstep(0.0, 0.5, vPress);
  float streak = vnoise(vec2(x / 1.8, s / 14.0)) * 0.5 + vnoise(vec2(x / 5.0, s / 40.0)) * 0.5;
  cover *= smoothstep(-0.12, 0.12, wet * 1.25 - (0.55 * (1.0 - g) + 0.55 * streak) * smoothstep(-2.0, 2.0, min(in0, in1)));
#ifdef RIDGES
  if (uFray > 0.0) cover *= smoothstep(0.08, 0.45, frayThin + 0.3 * (vnoise(vec2(x / 1.4, s / 3.0 + 85.0)) - 0.5));   // the tips break up where the paint runs out
#endif
  if (uSurface > 0.0) {
    // the brush runs out toward the end of the stroke: paint only catches the high spots of the surface
    float dry = clamp((in0 / max(uLen, 1.0) - (0.45 + 0.65 * fract(uSeed * 0.61))) * 2.2, 0.0, 1.0);
    cover *= mix(1.0, clamp(1.0 - dry * (1.4 - (sv - 0.38) * 6.0), 0.0, 1.0), uSurface);
    coverS *= mix(1.0, clamp(1.0 - dry * (1.4 - (sv - 0.38) * 6.0), 0.0, 1.0), uSurface);
  }
#ifdef SHADE
  // a sampled surface is laid whole over the stroke's footprint: broken up by the paint's own skips it turns to fine noise
  if (uSurface > 0.0) { o = vec4(vec3(mix(0.5, sv, min(uSurface, 1.0))), coverS); return; }
#endif
  if (cover <= 0.002) {
#ifdef SHADE
    o = vec4(0.0); return;
#endif
    o = P;
#ifdef RIDGES
    if (uMelt > 0.0 && P.a > 0.012) {   // the old paint is pushed aside a little at the edge: a thin low bank, height only
      float bk = exp(-pow((inside * uPx + 1.6) / 1.5, 2.0)) * (0.5 + 0.5 * vnoise(vec2(s / 3.0, x / 3.0 + 70.0)));
      o.a += 0.02 * uMelt * bk * smoothstep(0.012, 0.1, P.a);
    }
#endif
    return;
  }
  // the surface the hairs leave: fine ridges side by side, each its own height, rising and breaking along the stroke, and
  // grooves pressed nearly to the canvas; here and there a gap between clumps of hairs leaves a stronger one
#ifdef RIDGES
  // a bristle brush has a fixed number of clumps, so ridges scale with the brush: uRidges main ridges across it, with the
  // fine ridges, hairs and wander all in proportion
  float rg = 2.0 * uHalf / uRidges, rk = rg / 4.0;
  float w = (vnoise(vec2(xr / (14.0 * rk), s / (mix(45.0, 110.0, uStiff) * rk))) - 0.5) * mix(6.0, 3.0, uStiff) * rk * 2.4 + (vnoise(vec2(xr / (5.0 * rk), s / (16.0 * rk) + 31.0)) - 0.5) * 1.6 * rk;
  w += 1.3 * rg * (vnoise(vec2(xr / (3.0 * rg), s / (9.0 * rg) + 770.0)) - 0.5);   // neighbouring ridges merge and split along the stroke
  w += 1.2 * rg * (vnoise(vec2(xr / (5.0 * rg), 760.0)) - 0.5);   // no two neighbouring ridges the same width
  w *= uRough;
  float drift = (1.0 - uRough) * 0.3 * rg * (vnoise(vec2(xr / (7.0 * rg), s / (14.0 * rg) + 900.0)) - 0.5) * 2.0;   // ridges drift a little off true
  float fine = mix(ridgesClean(xr + w + drift, rg, 1.0), ridgesBroken(xr + w, rg, s, mix(16.0, 60.0, uStiff) * rk * 0.6, 0.8, 1.0), uRough), strong = uRough * ridges(xr + w * 1.3 + 2.0 * rk, rg * 1.9, s, mix(26.0, 110.0, uStiff) * rk, 1.6, 40.0);
  float hairs = uRough * ridges(xr + w, rg * 0.3, s, 12.0 * rk, 1.0, 70.0);
  float fine2 = uRough * ridgesBroken(xr + w * 1.2 + 0.37 * rg, rg * 0.45, s, 22.0 * rk, 0.9, 5.0);
#else
  float w = (vnoise(vec2(xr / 14.0, s / mix(45.0, 110.0, uStiff))) - 0.5) * mix(6.0, 3.0, uStiff) + (vnoise(vec2(xr / 5.0, s / 16.0 + 31.0)) - 0.5) * 1.6;
  float fine = ridges(xr + w, mix(3.4, 4.6, uStiff), s, mix(16.0, 60.0, uStiff), 1.5, 1.0), strong = ridges(xr + w * 1.3 + 2.0, mix(6.0, 8.5, uStiff), s, mix(26.0, 110.0, uStiff), mix(5.0, 3.0, uStiff), 40.0);
  float hairs = ridges(xr + w, 1.5, s, 12.0, 1.0, 70.0);
#endif
  float swell = vnoise(vec2((xr + w) / 16.0, s / 80.0 + 11.0));
#ifdef RIDGES
  { float rf = mix(1.0, smoothstep(0.1 * 2.0 * uHalf, 0.65 * 2.0 * uHalf, in0), uPad); fine *= rf; strong *= rf; hairs *= rf; fine2 *= rf; }   // a landing pad: the ridges fade in over the first stretch
  swell = mix(0.5, swell, uRough);
#endif
  float top = 0.15 + 0.1 * swell + 0.09 * hairs + 0.8 * fine * (0.55 + 0.8 * swell) + mix(0.5, 1.3, uStiff) * strong * smoothstep(0.1, 0.45, strong);
#ifdef RIDGES
  top += 0.45 * fine2 * (0.5 + 0.8 * swell);
  {
    // thick and lumpy, not one bump map: slow swells and hollows over the whole stroke, a heavier bead along one side, flat smeared
    // patches where the ridges are pressed nearly out, and a few small pits
    float W2 = 2.0 * uHalf;
    float lump = (vnoise(vec2(x / (0.4 * W2), s / (0.5 * W2) + 700.0)) - 0.5) * 2.0 + 0.5 * (vnoise(vec2(x / (0.22 * W2), s / (0.3 * W2) + 710.0)) - 0.5) * 2.0;
    float smearP = smoothstep(0.58, 0.72, vnoise(vec2(x / (0.5 * W2), s / (0.35 * W2) + 720.0)));
    top = mix(top, 0.3 + 0.12 * swell, 0.8 * smearP * uRough);
    top *= clamp(1.0 + 0.45 * lump * uRough, 0.35, 1.8);
    float sgn = fract(uSeed * 0.37) < 0.5 ? -1.0 : 1.0;
    if (uBead > 0.0) top += 1.6 * uBead * exp(-pow((side - 0.07 * uHalf) / (0.045 * uHalf), 2.0)) * step(0.0, u * sgn) * (0.7 + 0.5 * vnoise(vec2(s / (0.6 * uHalf), 730.0))) * smoothstep(0.0, 0.2 * uHalf, in0) * step(0.0, in1);   // a heavy rolled rim down one side, narrow and tall
    else top += 0.9 * (1.0 + uBead) * exp(-pow((side - 0.13 * uHalf) / (0.08 * uHalf), 2.0)) * step(0.0, u * sgn) * (0.5 + 0.9 * vnoise(vec2(s / (0.6 * uHalf), 730.0)));
    float pitN = 0.5 * (vnoise(vec2(x / 5.0, s / 5.0 + 740.0)) + vnoise(vec2((x + s) / 7.0, (s - x) / 7.0 + 750.0)));   // two lattices turned against each other: round pits, not boxes
    top *= 1.0 - 0.75 * smoothstep(0.84, 0.88, pitN) * uRough;
  }
#endif
  float groove = uStiff * (1.0 - smoothstep(0.02, 0.3, max(fine, strong)));   // stiff hairs scrape their grooves nearly clean
  top *= 1.0 - 0.55 * groove;
  // the landing: paint heaped in a rounded cushion just inside the rim, crumpled into short ridges that follow the fan
  float crushed = (1.0 - smoothstep(zf * 0.3, zf * 1.5, in0)) * uCushion * heap;
  float qf = q0 + (vnoise(vec2(q0 / 11.0, in0 / 8.0 + 170.0)) - 0.5) * 9.0;
  float wrinkle = max(crest(vnoise(vec2(qf / 5.0, in0 / 14.0 + 60.0)), 2.2), 0.7 * crest(vnoise(vec2(qf / 2.4, in0 / 7.0 + 62.0)), 1.8)) * (0.4 + 0.9 * vnoise(vec2(q0 / 7.0, in0 / 6.0 + 65.0)));
  top = mix(top, 0.1 + 1.6 * wrinkle, min(crushed, 1.0) * 0.9);
  float pinch = in0 - zf * (0.8 + 0.5 * (vnoise(vec2(x / 5.0, 180.0)) - 0.5));
  top += uCushion * heap * 1.1 * exp(-pow(abs(pinch) / 1.5, 2.0)) * smoothstep(0.35, 0.75, vnoise(vec2(x / 4.0, 185.0)));
  float rim = zf * (0.25 + 0.25 * vnoise(vec2(q0 / 12.0, 75.0)));
  float cushion = (crest(clamp(0.5 + (in0 - rim) / (zf * 0.7 + 2.0), 0.0, 1.0), 1.4) - 0.35 * exp(-pow((in0 - rim * 2.2) / (zf * 0.3 + 1.0), 2.0))) * (0.6 + 0.6 * vnoise(vec2(q0 / 6.0, 71.0)));
  // heaped paint folds as it's crushed: the rim is broken into lumps and folds running out from the brush, never one smooth roll
  cushion *= 0.15 + 1.1 * crest(vnoise(vec2(q0 / 3.4, in0 / 6.0 + 90.0)), 1.4) * (0.5 + 0.6 * vnoise(vec2(q0 / 8.0, in0 / 4.0 + 95.0)));
  // the spikes stand up thin and fall away toward their tips
  float spike0 = in0 < 0.0 ? sp0 * smoothstep(-uFringe.x * sp0 - 0.5, 0.5, in0) : 0.0;
  float spike1 = in1 < 0.0 ? sp1 * smoothstep(-uFringe.y * sp1 - 0.5, 0.5, in1) : 0.0;
  if (in0 < 0.0 || in1 < 0.0) top = 0.15 + 1.0 * max(spike0, spike1);
  // paint squeezed out at the sides, and a bead left standing where the brush lifts
  float lipW = 1.0 + uHalf * 0.02;
  float lip = exp(-pow((side - lipW * 1.4) / lipW, 2.0)) * (u < 0.0 ? uLip.x : uLip.y) * (0.35 + 0.9 * vnoise(vec2(s / 24.0, u < 0.0 ? 81.0 : 91.0)));
#ifdef RIDGES
  lip *= 1.0 - 0.85 * meltM;
#endif
  float bead1 = exp(-pow((in1 - 2.0) / 1.6, 2.0)) * vnoise(vec2(q1 / 4.0, 101.0));
  top += 1.1 * lip * step(0.0, min(in0, in1)) + uCushion * (1.2 * heap * cushion + 0.6 * bead1);
#ifdef RIDGES
  if (uStopLip > 0.0) {
    // the start: a small rounded shoulder of paint just inside an uneven edge
    top += 0.55 * exp(-pow((in0 - 0.07 * uHalf) / (0.05 * uHalf), 2.0)) * (0.4 + 0.9 * vnoise(vec2(x / (0.25 * uHalf), 640.0))) * step(0.0, in1);
  }
#endif
#ifdef RIDGES
  if (uStopLip > 0.0) {
    // a wall of paint pushed ahead of the brush across its whole width, about 0.12 of the brush deep and lumpy, with a shadowed crease just inside it
    float D = 0.24 * uHalf, lumps = 0.5 + 0.7 * vnoise(vec2(x / (uHalf * 0.14), 600.0)) + 0.25 * vnoise(vec2(x / (uHalf * 0.04), 610.0));
    float bank = exp(-pow((in1 - 0.45 * D) / (0.36 * D), 2.0)) * smoothstep(-0.5, 1.0, in1);
    float crease = exp(-pow((in1 - 1.25 * D) / (0.22 * D), 2.0));
    top += 1.5 * uStopLip * bank * lumps * step(0.0, in0);
    top *= 1.0 - 0.45 * clamp(uStopLip, 0.0, 1.0) * crease;
  }
#endif
#ifdef RIDGES
  if (uClot > 0.0) {
    // landing clot: a thick irregular heap over the first stretch, lumpy at two sizes
    float t0 = 1.0 - smoothstep(0.0, 1.3 * uHalf, max(in0, 0.0));
    float cl = 0.3 + 1.3 * crest(vnoise(vec2(x / (mix(0.2, 0.32, uClotSm) * uHalf), in0 / (mix(0.2, 0.32, uClotSm) * uHalf) + 800.0)), mix(1.6, 1.1, uClotSm)) + 0.9 * (1.0 - uClotSm) * crest(vnoise(vec2(x / (0.075 * uHalf), in0 / (0.075 * uHalf) + 810.0)), 1.8);
    top *= 1.0 - 0.6 * clamp(uClot, 0.0, 1.0) * t0;   // the heap buries the ridges
    top += uClot * 1.0 * t0 * cl * step(0.0, min(in0, in1));
  }
  if (uPile > 0.0 && uBend != 0.0) {
    // pushed round a corner, paint is carried to the outside of the turn and heaps there; the inside is left thinner
    float out_ = -u * sign(uBend), amt = clamp(abs(uBend), 0.0, 1.5);
    top += uPile * 1.6 * amt * smoothstep(-0.1, 0.9, out_) * (0.7 + 0.5 * vnoise(vec2(x / (0.3 * uHalf), s / (0.3 * uHalf) + 860.0))) * step(0.0, min(in0, in1));
    top *= 1.0 - 0.35 * clamp(uPile, 0.0, 1.0) * amt * smoothstep(0.1, 0.9, -out_);
  }
  if (uLift > 0.0) {
    // lift-off: suction crumples the paint into short branching ridges and tall thin peaks, replacing the along-stroke ridges
    float t1 = 1.0 - smoothstep(0.0, 1.6 * uHalf, max(in1, 0.0));
    float wx = x + 0.35 * uHalf * (vnoise(vec2(in1 / (0.45 * uHalf), 820.0)) - 0.5) * 2.0;
    float b1 = pow(1.0 - abs(2.0 * vnoise(vec2(wx / (0.42 * uHalf), in1 / (0.9 * uHalf) + 830.0)) - 1.0), 5.0);
    float b2 = pow(1.0 - abs(2.0 * vnoise(vec2((wx + 0.3 * in1) / (0.18 * uHalf), in1 / (0.4 * uHalf) + 840.0)) - 1.0), 4.0);
    float br = max(b1, 0.8 * b2);
    top = mix(top, 0.2 + 1.5 * uLift * br, clamp(uLift, 0.0, 1.0) * t1 * smoothstep(0.0, 0.1, in1));
  }
#endif
  if (uSurface > 0.0 && in0 >= 0.0 && in1 >= 0.0) top = mix(top, 0.45, uSurface);
  // the dent behind the rim thins the paint but never below nothing: a negative amount mixes into black, and stays
  float laid = uBody * max(top, 0.05) * mix(0.35, 1.0, wet);
#ifdef RIDGES
  laid *= mix(0.3, 1.0, frayThin);
#endif
  // a brush doesn't fill everything it passes over: it lays paint on what stands up (the canvas's threads, ridges already
  // there) and skips the hollows, and some hairs carry hardly any. There the stroke is a thin skin and what's under it shows
  ivec2 r = ivec2(int(3.0 * uPx), 0), lim = textureSize(uP, 0) - 1;
  float near = 0.25 * (texelFetch(uP, min(p + r.xy, lim), 0).a + texelFetch(uP, max(p - r.xy, ivec2(0)), 0).a + texelFetch(uP, min(p + r.yx, lim), 0).a + texelFetch(uP, max(p - r.yx, ivec2(0)), 0).a);
  float tooth = g * 0.6 + 0.4 * vnoise(vec2(p) / uPx / 2.1 + 400.0) + clamp((P.a - near) * 1.5, -0.3, 0.3);
  float lines = 0.5 * vnoise(vec2(xr / 1.5, s / 26.0 + 410.0)) + 0.5 * vnoise(vec2((xr + w) / 3.4, s / 40.0 + 420.0));
  float patchy = vnoise(vec2(x / 13.0, s / 34.0 + 430.0));
  float weave = mix(0.72, 0.4, smoothstep(0.3, 0.8, uBody)), want = weave * (1.0 - tooth) + (1.0 - weave) * lines + 0.25 * (patchy - 0.5);
  float skip = uGrit * smoothstep(0.0, 0.22, want - mix(0.34, 0.6, wet) - 0.12 * (uBody - 0.6) + 0.12 * (uGrit - 0.5)) * (1.0 - min(crushed, 1.0));
  laid *= 1.0 - 0.93 * skip;
  // the hairs press into thick wet paint and carry most of what stands above them off; the rest stays underneath
  float rest = P.a - 0.75 * max(P.a - 0.22, 0.0);
  float runs = smoothstep(0.35, 0.8, vnoise(vec2(x / 6.0, s / 45.0 + 130.0)));
  // a brush presses least at its sides, so there it only works its paint into what's wet: the edges of strokes melt together
  float melt = 8.0 * uSoft * exp(-max(min(side, in0), 0.0) / (1.2 + uHalf * 0.08));
  float under = min(rest, uFilm * (mix(0.3, 1.6, runs) + melt) + 0.22 * skip + 0.08 * groove * smoothstep(0.3, 0.8, uBody));
  // and thins toward its outline instead of ending in a cliff
  laid *= mix(1.0, 0.25 + 0.75 * smoothstep(0.0, 4.5, min(side, min(in0, in1))), smoothstep(0.5, 1.0, uStiff));
  vec3 tip = hair(uc, 1).rgb;
  if (uAlongOn > 0.5) tip = texture(uAlong, (0.5 + vec2(uc * 0.5 + 0.5, clamp(s / max(uLen, 1.0), 0.0, 1.0)) * (uAlongN - 1.0)) / uAlongN).rgb;
#ifdef RIDGES
  if (uStreak > 0.0) {
    // each bristle track a little lighter or darker (and a little toward its neighbour's hue), in runs, drifting slowly along the stroke
    float v = 2.0 * trackH(trk, 111.0) - 1.0;
    float dr = vnoise(vec2(trk * 1.7, s / (uHalf * 5.0) + 113.0)) - 0.5;
    float sh = uStreak * 0.6 * (0.75 * v + 0.9 * dr);
    vec3 tip2 = hair(clamp(uc + 0.4 * v, -1.0, 1.0), 1).rgb;
    tip = clamp(mix(tip, tip2, 0.6 * uStreak * abs(v)) * (1.0 + sh), 0.0, 1.0);
    laid *= 1.0 + 0.4 * sh;
  }
#endif
  // fresh paint lies on top of the wet layer and hides it: they mix only where the new paint is thin (its edges, the
  // grooves, the skips), and a loaded brush leaves paint in the bottom of its grooves too. Mixed through the whole stroke, a dark under it muddies even a thick light
  float wl = laid * strength(tip), wd = under * strength(P.rgb) * mix(1.0, 0.01, uHide * max(smoothstep(0.04, 0.25, laid), 0.9 * wet));
  vec3 col = refl((wl * ks(tip) + wd * ks(P.rgb)) / max(wl + wd, 1e-6));
#ifdef RIDGES
  if (meltM > 0.0 && P.a > 0.05) col = mix(col, P.rgb, clamp(meltM * (0.75 * meltZw) * (0.6 + 0.8 * vnoise(vec2(x / 2.0, s / 6.0 + 66.0))), 0.0, 0.8));   // the edge has picked up the wet neighbour
#endif
  if (uMixIn > 0.0) {
    vec3 acc = vec3(0.0); float wsum = 0.0; ivec2 lm = textureSize(uP, 0) - 1;
    for (int k = -3; k <= 3; k++) {
      vec4 Q = texelFetch(uP, clamp(p + ivec2(round(uDirP * float(k) * uHalf * uPx * 0.4)), ivec2(0), lm), 0);
      float wq = smoothstep(0.012, 0.1, Q.a) * (1.0 - 0.2 * abs(float(k))); acc += Q.rgb * wq; wsum += wq;
    }
    if (wsum > 0.0) col = mix(col, acc / wsum, uMixIn * min(wsum / 1.5, 1.0));
  }
  // dragged wet into wet: some runs of hairs plough into the wet paint and pull it along, so the colour under the stroke
  // comes through as streaks drawn out behind where it was, most where the brush landed and less as it runs clean.
  // The streak and the clean paint beside it lie side by side and aren't mixed, so the eye averages their light
  if (uDrag > 0.0) {
    float pull = uHalf * (0.8 + 3.0 * vnoise(vec2(x / 6.0, 520.0))) + 3.0 * uPx;
    vec4 Q = texelFetch(uP, clamp(ivec2(vec2(p) - uDirP * pull), ivec2(0), lim), 0);
    float runsD = smoothstep(0.30, 0.62, vnoise(vec2(x / 3.2, s / 90.0 + 530.0)) * 0.6 + 0.4 * vnoise(vec2(x / 11.0, s / 140.0 + 540.0)));
    float landed = 0.45 + 0.55 * exp(-max(in0, 0.0) / (uHalf * 6.0 + 30.0));
    float m = clamp(uDrag * runsD * landed * smoothstep(0.02, 0.3, Q.a) * 1.9, 0.0, 0.95);
    col = mix(col, Q.rgb, m);
  }
  // pressed into wet paint, the new paint partly takes its place rather than piling up on it
  vec4 N = vec4(col, max(laid, rest) + 0.4 * min(laid, rest));
  // on bare canvas there is no colour under an edge to fade to
  o = vec4(mix(P.a > 0.01 ? P.rgb : col, col, cover), mix(P.a, N.a, cover));
#ifdef RIDGES
  if (meltM > 0.0) {
    // no cliff at the edge: over the edge zone the new paint's height eases down to the height of the wet paint under it
    float ez = 1.0 - smoothstep(0.0, 0.34 * uHalf, min(side, min(in0, in1)));
    o.a = mix(o.a, P.a, clamp(ez * meltM * 1.15, 0.0, 1.0));
  }
#endif
#ifdef SHADE
  o = vec4(vec3(mix(0.5, sv, uSurface)), cover);   // blended over the kept light and shade: a stroke without a sample wipes it back to flat
#endif
}`

// the row of hairs: row 0 is the paint deep in the brush, row 1 the paint at its tips. Tips take up the wet paint they
// are drawn through and carry it on, while clean paint keeps coming down from the brush
export const FS_HAIR = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uB;
uniform vec2 uAt, uAcross, uSizeP, uShape, uRagged, uSkew;
uniform float uS, uDs, uSpend, uFeed, uTake, uHalf, uLen, uSeed, uPressH, uCarry;
out vec4 o;
` + KM + NOISE + `
void main() {
  int i = int(gl_FragCoord.x), row = int(gl_FragCoord.y);
  vec4 D = texelFetch(uB, ivec2(i, 0), 0), T = texelFetch(uB, ivec2(i, 1), 0);
  float u = (float(i) + 0.5) / 128.0 - 1.0;
  bool on = uS > startAt(u) && uS < stopAt(u);
  if (row == 0) { o = on ? vec4(D.rgb, max(D.a - uDs * uSpend * uPressH * (0.85 + 0.3 * vnoise(vec2(u * uHalf / 3.0, 201.0))), 0.0)) : D; return; }
  if (!on) { o = T; return; }
  vec2 q = uAt + uAcross * u;
  vec4 P = all(greaterThanEqual(q, vec2(0.0))) && all(lessThan(q, uSizeP)) ? texelFetch(uP, ivec2(q), 0) : vec4(0.0);
  float greedy = 0.4 + 1.2 * smoothstep(0.3, 0.8, vnoise(vec2(u * uHalf / 7.0, 211.0))) * (0.7 + 0.3 * vnoise(vec2(u * uHalf / 2.0, 217.0)));
  // a brush worked through wet paint picks it up very unevenly: some runs of hairs come away loaded with it and carry it
  // on as streaks, the runs beside them hardly touch it and stay clean
  float runs = smoothstep(0.5, 0.78, 0.65 * vnoise(vec2(u * uHalf / 2.2, 223.0)) + 0.35 * vnoise(vec2(u * uHalf / 7.0, 227.0)));
  greedy = mix(greedy, 0.03 + 4.0 * runs, uCarry);
  float feed = uDs * uFeed * (0.15 + 0.85 * smoothstep(0.0, 0.5, D.a)), take = uDs * uTake * greedy * smoothstep(0.02, 0.5, P.a);
  float wT = strength(T.rgb), wD = feed * strength(D.rgb), wP = take * strength(P.rgb);
  o = vec4(refl((wT * ks(T.rgb) + wD * ks(D.rgb) + wP * ks(P.rgb)) / (wT + wD + wP)), D.a);
}`

// the brush moves the wet paint it meets: what lies under and just ahead of it is carried forward with it, and at its
// sides shoved outward, so the colours under a stroke are pulled along its path, bend at its edges and are left
// smeared past where it lifts
export const FS_PUSH = `#version 300 es
precision highp float;
uniform highp sampler2D uP;
uniform vec2 uAt, uDirP;
uniform float uHalfP, uStep, uK, uSeed;
out vec4 o;
` + KM + `
float hash1(float q) { return fract(sin(q * 12.9898 + uSeed * 78.233) * 43758.5453); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  vec2 rel = vec2(p) + 0.5 - uAt, sd = vec2(-uDirP.y, uDirP.x);
  float a = dot(rel, uDirP), b = dot(rel, sd), h = uHalfP;
  float across = 1.0 - smoothstep(h * 0.95, h * 1.45, abs(b));
  float ahead = smoothstep(-h * 0.7, -h * 0.2, a) * (1.0 - smoothstep(h * 0.25, h * 1.1, a));
  float k = uK * across * ahead;
  if (k <= 0.001) { o = P; return; }
  float out_ = smoothstep(h * 0.55, h * 1.15, abs(b));
  // runs of hairs carry different amounts, so what's moved is drawn out in streaks, not spread in a haze; and it's moved
  // whole pixels at a time, not resampled between them (that blurs it a little more at every step)
  float run = hash1(floor((b + 1000.0) / 2.5));
  vec2 mv = (uDirP * (1.0 - 0.4 * out_) + sd * sign(b) * out_ * 0.9) * uStep * (0.4 + 1.2 * run);
  vec4 Q = texelFetch(uP, clamp(ivec2(floor(vec2(p) + 0.5 - mv)), ivec2(0), textureSize(uP, 0) - 1), 0);
  k *= 0.55 + 0.45 * run;
  // what's carried in replaces part of what was here, by how much of each there is
  float mine = P.a * (1.0 - k), theirs = Q.a * k, all_ = mine + theirs;
  vec3 col = all_ > 1e-5 ? refl((mine * strength(P.rgb) * ks(P.rgb) + theirs * strength(Q.rgb) * ks(Q.rgb)) / max(mine * strength(P.rgb) + theirs * strength(Q.rgb), 1e-6)) : P.rgb;
  o = vec4(col, all_);
}`

export const FS_MARK = `#version 300 es
precision highp float;
uniform highp sampler2D uC0;
out vec4 o;
void main() { if (texelFetch(uC0, ivec2(gl_FragCoord.xy), 0).a < 0.3) discard; o = vec4(1.0); }`
// piled paint slumps: it runs downhill only where it stands steeper than it can hold, so a heap scraped up by a blade settles
// into a rounded ridge and flat paint is left alone
export const FS_SLUMP = `#version 300 es
precision highp float;
uniform highp sampler2D uP, uM;   // uM: where the blade went (its footprint)
uniform float uTalus, uReach;   // uReach 0: everywhere in the area (a brush stroke: only walls steeper than uTalus move)
out vec4 o;
// only paint at the blade's footprint and just beside it (what it piled up) slumps: paint further off is left as it lies
float near(ivec2 q) {
  if (uReach <= 0.0) return 1.0;
  float m = texelFetch(uM, q, 0).r;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854; ivec2 d = ivec2(round(vec2(cos(a), sin(a)) * uReach)); m = max(m, max(texelFetch(uM, q + d, 0).r, texelFetch(uM, q + d / 2, 0).r)); }
  return m;
}
` + KM + `
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  float outv = 0.0, inv = 0.0, mine = near(p); vec3 ink = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 q = p + ivec2(k == 0 ? 1 : k == 1 ? -1 : 0, k == 2 ? 1 : k == 3 ? -1 : 0);
    vec4 Q = texelFetch(uP, q, 0);
    outv += 0.2 * max(P.a - Q.a - uTalus, 0.0) * mine;
    float f = 0.2 * max(Q.a - P.a - uTalus, 0.0) * near(q);
    inv += f; ink += f * ks(Q.rgb);
  }
  float keep = max(P.a - outv, 0.0), all = keep + inv;
  o = vec4(inv > 1e-6 && all > 1e-6 ? refl((keep * ks(P.rgb) + ink) / all) : P.rgb, all);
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
uniform highp sampler2D uP, uG, uGroundTex, uShade;
uniform float uShadeOn;   // 1: multiply by the light and shade kept from real paint samples (strokes with a surface)
uniform vec3 uGround;
uniform float uUseTex;   // 1: the ground is a picture (a painting reopened without its wet paint), 0: a toned colour
uniform float uRelief, uSheen, uPx, uCast, uCavity, uTint, uGlint, uRidgeLit, uThick;
#ifdef TOOTH
uniform float uCrumbDir;
uniform float uCrumb;   // a fine crumbly surface on paint with body (bench trial, 0 none)
uniform float uTooth;   // a coarse pebbled canvas tooth, lit like the paint (the TOOTH build of this shader, see engine.ts)
#endif   // uGlint: small sharp glints on crest tops facing the light; 0 none   // uCavity: darken grooves and lighten crests against the paint's local average height; 0 none   // uCast: how far (picture px) a thick stroke throws a soft shadow on what's beside it; 0 none
out vec4 o;
// the weave shows through thin paint; paint with body buries it
float gHash(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x), f.y); }
#ifdef TOOTH
float tooth(ivec2 q) { vec2 c = vec2(q); return gNoise(c / (2.3 * uPx)) * 0.6 + gNoise(c / (4.6 * uPx) + 9.0) * 0.4; }
float cn(vec2 c) { return gNoise(c / 1.4 + 31.0) * 0.55 + gNoise(c / 2.9 + 77.0) * 0.45 - 0.5; }
// stiff paint dragged dry is not glassy: its own surface is crumbly at a pixel or two. uCrumbDir: the crumb is drawn out along
// the brush marks already in the paint, is heavier on lights and on paint with body, and comes and goes in patches
float crumb(ivec2 q) {
  vec2 c = vec2(q) / uPx; float v = cn(c);
  if (uCrumbDir <= 0.0) return v;
  vec4 P = texelFetch(uP, q, 0);
  vec2 gd = vec2(texelFetch(uP, q + ivec2(2, 0), 0).a - texelFetch(uP, q - ivec2(2, 0), 0).a, texelFetch(uP, q + ivec2(0, 2), 0).a - texelFetch(uP, q - ivec2(0, 2), 0).a);
  float gl = length(gd); vec2 t = gl > 1e-5 ? vec2(-gd.y, gd.x) / gl : vec2(1.0, 0.0);
  float sm = 0.0; for (int k = -2; k <= 2; k++) sm += cn(c + t * float(k) * 1.3);
  v = mix(v, sm / 5.0 * 1.7, uCrumbDir * smoothstep(0.002, 0.015, gl));
  float lum = dot(P.rgb, vec3(0.3, 0.59, 0.11));
  return v * (0.55 + 0.9 * gNoise(c / 23.0 + 5.0)) * mix(0.45, 1.25, smoothstep(0.1, 0.7, sqrt(lum))) * (0.4 + 0.6 * smoothstep(0.03, 0.3, P.a));
}
float h(ivec2 q) { float a = texelFetch(uP, q, 0).a; return a + (texelFetch(uG, q, 0).r * 0.1 + uTooth * 0.2 * tooth(q)) * (1.0 - smoothstep(0.15, 0.6, a)) + uCrumb * 0.25 * crumb(q) * smoothstep(0.02, 0.12, a); }
#else
float h(ivec2 q) { float a = texelFetch(uP, q, 0).a; return a + texelFetch(uG, q, 0).r * 0.1 * (1.0 - smoothstep(0.15, 0.6, a)); }
#endif
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uP, p, 0);
  float g = texelFetch(uG, p, 0).r;
  vec3 ground = uUseTex > 0.5 ? texelFetch(uGroundTex, p, 0).rgb : uGround * (0.9 + 0.15 * g);
  // oil paint hides what's under it: a stroke of ordinary paint (volume 0.3 and up) covers the ground; only a scrub
  // of very thin paint lets it through
#ifdef TOOTH
  float cov = 1.0 - exp(-P.a * 26.0 * (1.0 + uTooth * 1.6 * (tooth(p) - 0.5) * (1.0 - smoothstep(0.03, 0.12, P.a))));   // thin paint catches on the thread tops
#else
  float cov = 1.0 - exp(-P.a * 26.0);
#endif
  vec3 col = mix(ground, P.rgb, cov);
  if (uThick > 0.0) {
    // thin paint is translucent: over the ground it glows in the paint's own hue (lighter, more saturated); thick paint is its full deep colour
    vec3 thinCol = ground * clamp(sqrt(P.rgb) * 1.3, 0.0, 1.0);
    col = mix(mix(ground, thinCol, cov), P.rgb, (1.0 - exp(-uThick * P.a)) * cov);
  }
  if (uTint > 0.0) {
    // colour that follows thickness: where the paint is thin the ground lifts it, where it is thick it is deeper and more saturated
    float thin = 1.0 - smoothstep(0.12, 0.7, P.a), deep = smoothstep(0.6, 1.6, P.a);
    col = mix(col, mix(P.rgb, ground, 0.4), uTint * thin * cov);
    float lum = dot(col, vec3(0.3, 0.59, 0.11));
    col = mix(vec3(lum), col, 1.0 + 0.35 * uTint * deep) * (1.0 - 0.12 * uTint * deep);
  }
  // light from the upper left across the paint's surface (rows run down the picture, so up is -y). The slope is taken to
  // the next pixel, not across two: ridges are only a pixel or two wide
  float h0 = h(p);
  float hx = (h(p + ivec2(1, 0)) - h0) * uPx, hy = (h(p + ivec2(0, 1)) - h0) * uPx;
  float body = smoothstep(0.08, 0.5, P.a);
  float rel = uRelief * mix(0.45, 1.0, body);
  vec3 n = normalize(vec3(-hx * rel, -hy * rel, 1.0));
  vec3 L = normalize(vec3(-0.55, -0.6, 0.75));
  float diff = clamp(0.4 + 0.6 * dot(n, L) / L.z, 0.45, 1.4);
  // what stands between a point and the light throws a short shadow on it: a ridge on the groove behind it, a stroke's
  // edge on the canvas
  float shade = 0.0;
  for (int k = 1; k <= 8; k++) { float d = float(k) * 0.7; shade = max(shade, h(p - ivec2(round(vec2(0.68, 0.73) * d * uPx))) - h0 - 0.17 * d); }
  float lit = 1.0 - 0.42 * smoothstep(0.0, 0.5, shade);
  if (uCast > 0.0) {
    // paint standing well above the canvas shades the canvas down-right of it, a long soft shadow rather than a ridge's short one
    // a soft accumulation, not a hard cut: each sample counts the paint's height over the canvas there, and nearer ones count more
    float cs = 0.0;
    for (int k = 1; k <= 24; k++) { float d = float(k) / 24.0 * uCast; cs += smoothstep(0.05, 0.5, h(p - ivec2(round(vec2(0.68, 0.73) * d * uPx))) - h0) * (1.0 - float(k) / 25.0); }
    lit *= 1.0 - 0.18 * smoothstep(0.0, 2.5, cs) * (1.0 - smoothstep(0.1, 0.4, P.a));
  }
  // oil's gloss is a small, sharp glint on the crests of thick paint: broad sheen reads as metal or plastic
  // a crest is round and narrower than a pixel, so some of it always faces the light: the glint goes where the paint
  // stands above both its sides, not where one pixel's slope happens to line up
  float peak = 0.0;
  for (int k = 0; k < 4; k++) { ivec2 q = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(0, 1) : k == 2 ? ivec2(1, 1) : ivec2(1, -1); peak = max(peak, min(h0 - h(p + q), h0 - h(p - q))); }
  float spec = (0.5 * smoothstep(0.02, 0.25, peak) + 3.2 * smoothstep(0.2, 0.55, peak)) * uSheen * 1.8 * smoothstep(0.2, 0.5, P.a) * (0.35 + 0.65 * smoothstep(0.0, 0.25, dot(P.rgb, vec3(0.33)))) * lit;
  if (uCavity > 0.0) {
    // little light reaches the bottom of a groove and a crest stands in it: the height against its surroundings, at two radii
    float avg = 0.0;
    for (int k = 0; k < 4; k++) {
      vec2 d = k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(0.0, 1.0) : k == 2 ? vec2(-1.0, 0.0) : vec2(0.0, -1.0);
      avg += 0.5 * h(p + ivec2(round(d * 2.5 * uPx))) + 0.5 * h(p + ivec2(round(d * 6.0 * uPx)));
    }
    float cav = (h0 - 0.25 * avg) * smoothstep(0.1, 0.4, P.a);
    lit *= 1.0 + uCavity * clamp(cav * 1.6, -0.6, 0.3);
  }
  if (uGlint > 0.0) {
    // a few broad, soft highlights on the thickest paint where a crest faces the light: wide (the height is measured 4 px out), not pin-points, and tinted by the paint
    float pk = 0.0;
    for (int k = 0; k < 4; k++) { ivec2 q = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(0, 1) : k == 2 ? ivec2(1, 1) : ivec2(1, -1); ivec2 o2 = ivec2(round(vec2(q) * 4.0 * uPx)); pk = max(pk, min(h0 - h(p + o2), h0 - h(p - o2))); }
    float toward = smoothstep(-0.1, 0.5, dot(n, L) / L.z - 0.75);
    float fleck = smoothstep(0.5, 0.75, gNoise(vec2(p) / (7.0 * uPx)) * 0.55 + gNoise(vec2(p) / (19.0 * uPx) + 5.0) * 0.45);
    float gl = uGlint * fleck * smoothstep(0.1, 0.3, pk) * smoothstep(0.5, 0.9, P.a) * (0.4 + 0.6 * toward) * lit;
    col += gl * 0.9 * mix(vec3(1.0, 0.97, 0.92), clamp(P.rgb * 3.0 + 0.25, 0.0, 1.0), 0.45);
  }
  col = col * diff * lit + spec * vec3(1.0, 0.98, 0.94);
  if (uRidgeLit > 0.0) {
    // the side of a ridge that faces the light is a lighter, warmer version of the paint's own colour (not white); the far side is deepened
    float fac = dot(n, L) / L.z - 1.0;
    vec3 lighter = P.rgb * 3.5 + vec3(0.03, 0.014, 0.004);
    col += uRidgeLit * smoothstep(0.0, 0.5, fac) * lighter * body * lit;
    col *= 1.0 - uRidgeLit * 0.5 * smoothstep(0.0, 0.5, -fac) * body;
  }
  if (uShadeOn > 0.0) col *= mix(1.0, pow(texelFetch(uShade, p, 0).r * 2.0, 2.2), uShadeOn * smoothstep(0.01, 0.06, P.a));
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`

// the picture at its own size: the paint is worked finer than the picture's pixels, and each pixel is the light of those in it
export const FS_SHRINK = `#version 300 es
precision highp float;
uniform highp sampler2D uT;
uniform int uN;
out vec4 o;
vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * uN; vec3 c = vec3(0.0);
  for (int j = 0; j < uN; j++) for (int i = 0; i < uN; i++) c += texelFetch(uT, p + ivec2(i, j), 0).rgb;
  o = vec4(toSrgb(c / float(uN * uN)), 1.0);
}`

