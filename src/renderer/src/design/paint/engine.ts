/**
 * The oil paint model (from prototypes/paintmodel), on the GPU with WebGL2: what a paint layer's strokes are painted with.
 *
 * Canvas: every pixel holds wet paint, its colour (as reflectance, linear) and its volume (height).
 * Brush: individual bristles in clumps. Each step of a stroke every bristle has a tip and how hard it presses; its contact
 *   is drawn as a capsule trailing the tip into a contact buffer.
 * Where bristles touch the paint, paint above their floor is shoved aside into ridges, each bristle lays down the paint it
 * carries (so strokes streak and comb), and picks up a little of what it touches (so the brush gets dirty). Colours mix as
 * pigments (Kubelka-Munk, per channel). The picture is the paint over a toned, woven ground, lit by its own height.
 *
 * One engine holds one canvas at a time (the layer being painted); `setup` sizes it for another.
 */
import { MAX_PAINT_PIXELS, withTouch, type PaintStroke, type PaintTool } from '../../../../shared/design/paint'
import { FS_BRISTLE, FS_BRUSH, FS_CANVAS, FS_HAIR, FS_LEVEL, FS_RENDER, FS_SHRINK, FS_SMEAR, FS_KSHADE, FS_SLUMP, FS_MARK, FS_PUSH, FS_STRIP, VS_BRISTLE, VS_QUAD, VS_STRIP } from './shaders'

const MAXB = 256
type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }
type Bristle = {
  u: number; len: number; stiff: number; wander: number; wv: number; lagJ: number; rad: number
  clump: { wander: number; wv: number; t?: number }
}
type Pt = number[]

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}
/** a brush's paint after its last stroke: per bristle colour and amount, so the next stroke with it starts dirty */
export type BrushPaint = { n: number; data: Float32Array }
const ks = (r: number): number => {
  const R = Math.min(0.996, Math.max(0.004, r))
  return ((1 - R) * (1 - R)) / (2 * R)
}
const refl = (k: number): number => 1 + k - Math.sqrt(k * k + 2 * k)
/** paints mixed as pigments: a and b in amounts wa and wb */
const kmMix = (a: number[], wa: number, b: number[], wb: number): number[] => {
  // white counts most in a mixture, darks least (see strength in shaders.ts)
  const sa = wa * strength(a), sb = wb * strength(b)
  return sa + sb <= 1e-6 ? a : a.map((v, i) => refl((sa * ks(v) + sb * ks(b[i])) / (sa + sb)))
}
const strength = (c: number[]): number => 0.1 + 0.9 * Math.max(0, Math.min(1, 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2])) ** 0.8
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
/** which of the painter's brushes paints a stroke: one per tool and size */
const brushKey = (s: PaintStroke): string => `${s.tool ?? 'round'}:${Math.round(Math.log2(Math.max(2, s.width)) * 3)}`

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
export const hexLin = (h: string): number[] => [1, 3, 5].map(i => toLinear(parseInt(h.slice(i, i + 2), 16) / 255))
export const srgbLin = toLinear

type Taped = PaintStroke & { in?: number[][][]; out?: number[][][] }   // outlines: paint only inside / keep off
const TAPE = 160
// A wide dry fan brush worked over wet paint: colour is carried across the whole width of the stroke, so neighbours pass into each other by degrees. Faint hair marks stay along the stroke.
const FS_FAN = `#version 300 es
precision highp float; precision highp int; uniform sampler2D uNew; uniform vec3 uPts[12]; uniform int uN; uniform float uW, uSeed, uHair; out vec4 o;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + 1.), f.x), f.y); }
void main() {
  vec2 p = gl_FragCoord.xy; vec4 v = texelFetch(uNew, ivec2(p), 0); float best = 1e9, along = 0., acc = 0., press = 0., side = 0.; vec2 dir = vec2(1, 0);
  for (int i = 0; i + 1 < uN; i++) { vec2 a = uPts[i].xy, d = uPts[i + 1].xy - a; float L = max(length(d), .001), t = clamp(dot(p - a, d) / (L * L), 0., 1.), e = length(p - a - d * t); if (e < best) { best = e; along = acc + t * L; dir = d / L; press = mix(uPts[i].z, uPts[i + 1].z, t); side = dot(p - a, vec2(-dir.y, dir.x)); } acc += L; }
  // Each clump of hairs runs its own wavy way along the stroke and drags only what lies on that way. Nothing is averaged sideways: that is what an airbrush does.
  float R = uW * .5, A = R * .42, om = .8 / R, ph = uSeed * 1.7, lane = side - A * (vn(vec2(along * om, ph)) - .5), id = floor(lane / uHair), fr = fract(lane / uHair);
  float clump = vn(vec2(lane / uHair * .23, along * om * .18)), hold = h(vec2(id, 3.)), touch = smoothstep(.3, .55, clump * .75 + hold * .3 + .1 * press);
  float edge = best / R + (hold - .5) * .3 + (clump - .5) * .35, k = smoothstep(1., .82, edge) * clamp(press * 1.7, 0., 1.) * touch * (.62 + .38 * hold); if (k <= .003 || v.a <= 0.) { o = v; return; }
  vec2 nrm = vec2(-dir.y, dir.x), base = p - nrm * side; float reach = R * (.35 + 1.15 * h(vec2(id, 7.))), w = 0., wa = 0.; vec4 s = vec4(0.); ivec2 hi = textureSize(uNew, 0) - 1;
  for (int i = 0; i < 22; i++) { float f = (float(i) + .5) / 22., back = f * reach; vec2 c = base - dir * back + nrm * (lane + A * (vn(vec2((along - back) * om, ph)) - .5)); vec4 t = texelFetch(uNew, clamp(ivec2(c), ivec2(0), hi), 0); float g = 1. - .75 * f, m = g * min(t.a, .5); s += vec4(t.rgb * m, t.a * g); w += m; wa += g; }
  if (w < .001) { o = v; return; } float ridge = (sin(fr * 6.2832) * .5 + hold - .5) * .16 * min(1., s.a / wa * 1.6);          // the furrows the hairs leave
  o = vec4(mix(v.rgb, s.rgb / w, k), max(0., mix(v.a, s.a / wa, k * .55) + ridge * k));
}`
const FS_TAPE = `#version 300 es
precision highp float; precision highp int; uniform sampler2D uNew, uOld; uniform vec2 uPts[${TAPE}]; uniform int uEnds[8]; uniform int uIn, uAll, uScrape; uniform float uK; out vec4 o;
bool inside(vec2 p, int a, int b) { bool c = false; int j = b - 1; for (int i = a; i < b; i++) { vec2 A = uPts[i], B = uPts[j]; if ((A.y > p.y) != (B.y > p.y) && p.x < (B.x - A.x) * (p.y - A.y) / (B.y - A.y) + A.x) c = !c; j = i; } return c; }
void main() {
  vec2 q = gl_FragCoord.xy / uK, p = (q + .38 * vec2(sin(q.y * .31) + sin(q.y * .83 + 2.), sin(q.x * .29 + 1.) + sin(q.x * .79))) * uK;   // tape pressed on canvas never gives a ruled line
  bool in_ = uIn == 0, out_ = false; int a = 0; for (int i = 0; i < uAll; i++) { bool h = inside(p, a, uEnds[i]); if (i < uIn) in_ = in_ || h; else out_ = out_ || h; a = uEnds[i]; }
  vec4 n = texelFetch(uNew, ivec2(gl_FragCoord.xy), 0), v = texelFetch(uOld, ivec2(gl_FragCoord.xy), 0); bool on = in_ && !out_;
  if (uScrape == 1) n = vec4(v.rgb, min(v.a, .16 + .1 * v.a)); o = on ? n : v;
}`
export class PaintEngine {
  readonly gl: WebGL2RenderingContext
  private progs: Record<'bristle' | 'canvas' | 'brush' | 'render' | 'renderTooth' | 'level' | 'smear' | 'push' | 'strip' | 'stripRidged' | 'stripShade' | 'stripRidgedShade' | 'hair' | 'shrink' | 'kshade' | 'canvasBlade' | 'slump' | 'mark' | 'smearBlade', Prog>
  private quad: WebGLVertexArrayObject
  private bristleVao: WebGLVertexArrayObject
  private instBuf: WebGLBuffer
  private stripVao: WebGLVertexArrayObject
  private stripBuf: WebGLBuffer
  /** the canvas the paint is worked on, `fine` times the picture's size each way: ridges and glints are thinner than a pixel */
  W = 0
  H = 0
  fine = 1
  seed = 0
  private P: WebGLTexture[] = []
  private Pfbo: WebGLFramebuffer[] = []
  private C0: WebGLTexture | null = null
  private C1: WebGLTexture | null = null
  private Cfbo: WebGLFramebuffer | null = null
  private B: WebGLTexture[] = []
  private Bfbo: WebGLFramebuffer[] = []
  private Hair: WebGLTexture[] = []
  private Hfbo: WebGLFramebuffer[] = []
  private G: WebGLTexture | null = null
  private groundTex: WebGLTexture | null = null
  private cur = 0
  private bcur = 0
  private rand: () => number = rng(1)
  /** the painter's brushes and the paint left in each */
  private brushes = new Map<string, BrushPaint>()

  constructor() {
    const el = new OffscreenCanvas(16, 16)
    el.width = 16
    el.height = 16
    const gl = el.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false })
    if (!gl) throw new Error('Painting needs WebGL2, which this computer\'s graphics don\'t offer.')
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Painting needs float render targets (EXT_color_buffer_float).')
    gl.getExtension('EXT_float_blend')
    this.gl = gl
    this.quad = gl.createVertexArray()!
    gl.bindVertexArray(this.quad)
    const qb = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, qb)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.bristleVao = gl.createVertexArray()!
    gl.bindVertexArray(this.bristleVao)
    const cb = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, cb)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.instBuf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf)
    gl.bufferData(gl.ARRAY_BUFFER, MAXB * 32, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0)
    gl.vertexAttribDivisor(1, 1)
    gl.enableVertexAttribArray(2)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16)
    gl.vertexAttribDivisor(2, 1)
    this.stripVao = gl.createVertexArray()!
    gl.bindVertexArray(this.stripVao)
    this.stripBuf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stripBuf)
    gl.bufferData(gl.ARRAY_BUFFER, 4 * 20, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16)
    gl.bindVertexArray(null)
    this.progs = {
      shrink: this.compile(VS_QUAD, FS_SHRINK), strip: this.compile(VS_STRIP, FS_STRIP), stripRidged: this.compile(VS_STRIP, FS_STRIP.replace('#version 300 es\n', '#version 300 es\n#define RIDGES\n')), stripShade: this.compile(VS_STRIP, FS_STRIP.replace('#version 300 es\n', '#version 300 es\n#define SHADE\n')), stripRidgedShade: this.compile(VS_STRIP, FS_STRIP.replace('#version 300 es\n', '#version 300 es\n#define RIDGES\n#define SHADE\n')), hair: this.compile(VS_QUAD, FS_HAIR),
      bristle: this.compile(VS_BRISTLE, FS_BRISTLE), canvas: this.compile(VS_QUAD, FS_CANVAS), canvasBlade: this.compile(VS_QUAD, FS_CANVAS.replace('#version 300 es\n', '#version 300 es\n#define BLADE\n')), brush: this.compile(VS_QUAD, FS_BRUSH),
      render: this.compile(VS_QUAD, FS_RENDER), renderTooth: this.compile(VS_QUAD, FS_RENDER.replace('#version 300 es\n', '#version 300 es\n#define TOOTH\n')), level: this.compile(VS_QUAD, FS_LEVEL), smear: this.compile(VS_QUAD, FS_SMEAR), kshade: this.compile(VS_QUAD, FS_KSHADE), slump: this.compile(VS_QUAD, FS_SLUMP), mark: this.compile(VS_QUAD, FS_MARK), smearBlade: this.compile(VS_QUAD, FS_SMEAR.replace('#version 300 es\n', '#version 300 es\n#define BLADE\n')), push: this.compile(VS_QUAD, FS_PUSH)
    }
  }

  // ---------------------------------------------------------------- GL plumbing
  private compile(vs: string, fsrc: string): Prog {
    const gl = this.gl
    const mk = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`paint shader: ${gl.getShaderInfoLog(s)}`)
      return s
    }
    const p = gl.createProgram()!
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs))
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fsrc))
    gl.bindAttribLocation(p, 0, 'aPos')
    gl.bindAttribLocation(p, 0, 'aCorner')
    gl.bindAttribLocation(p, 1, 'aI0')
    gl.bindAttribLocation(p, 2, 'aI1')
    gl.bindAttribLocation(p, 0, 'aStrip')
    gl.bindAttribLocation(p, 1, 'aPress')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`paint program: ${gl.getProgramInfoLog(p)}`)
    const u: Prog['u'] = {}
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!
      u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name)
    }
    return { p, u }
  }
  private Surf: WebGLTexture | null = null
  private alongTex: WebGLTexture | null = null
  private Sh: WebGLTexture | null = null
  private Shfbo: WebGLFramebuffer | null = null
  private surfSize = 1
  private M: WebGLTexture | null = null   // a blade stroke's footprint, kept while the stroke is made
  private Mfbo: WebGLFramebuffer | null = null
  private surfs: { t: WebGLTexture; size: number; perPx: number; flow: Float32Array | null }[] = []
  private useSample(i: number): void { const v = this.surfs[i] ?? this.surfs[0]; if (v) { this.Surf = v.t; this.surfSize = v.size; this.surfPerPx = v.perPx; this.surfFlow = v.flow } }
  private surfFlow: Float32Array | null = null
  private surfPerPx = 4
  /** A square sample of a real paint surface: its light and shade as bytes (128 = flat), the brush running along x.
   *  perPx: sample texels per picture pixel. Call after setup(). */
  setSurface(data: Uint8Array, size: number, perPx = 4, flow: Float32Array | null = null, index = 0): void {
    this.surfFlow = flow   // optional: the direction the real brush ran (radians), on a square grid over the sample
    const gl = this.gl
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, data)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    this.Surf = t; this.surfSize = size; this.surfPerPx = perPx
    this.surfs[index] = { t, size, perPx, flow }   // several samples (thin scrubbed paint, thick paste ...): a stroke's `sample` picks one
    if (index > 0 || this.Shfbo) { this.useSample(0); if (this.Shfbo) return }
    this.Sh = this.tex(this.W, this.H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(this.W * this.H * 4).fill(128))
    this.Shfbo = this.fbo(this.Sh)
  }
  private tex(w: number, h: number, internal: number, format: number, type: number, data: ArrayBufferView | null = null): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data)
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST)
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE)
    return t
  }
  private fbo(...ts: WebGLTexture[]): WebGLFramebuffer {
    const gl = this.gl
    const f = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    ts.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0))
    gl.drawBuffers(ts.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('paint: framebuffer incomplete')
    return f
  }
  private bind(prog: Prog, unit: number, name: string, t: WebGLTexture | null): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.uniform1i(prog.u[name] ?? null, unit)
  }
  private gauss(): number {
    let u = 0
    while (!u) u = this.rand()
    const v = this.rand()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }
  private smoothNoise(w: number, h: number, scale: number): Float32Array {
    const gw = Math.ceil(w / scale) + 2
    const gh = Math.ceil(h / scale) + 2
    const grid = Float32Array.from({ length: gw * gh }, () => this.rand())
    const out = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const fx = x / scale, fy = y / scale, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty)
        const a = grid[iy * gw + ix], b = grid[iy * gw + ix + 1], c = grid[(iy + 1) * gw + ix], d = grid[(iy + 1) * gw + ix + 1]
        out[y * w + x] = (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy
      }
    }
    return out
  }

  /** Lets go of everything on the graphics card; the engine can't paint after. */
  dispose(): void {
    this.free()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private free(): void {
    if (this.T) { this.gl.deleteTexture(this.T); this.gl.deleteFramebuffer(this.Tfbo); this.T = null; this.Tfbo = null }
    if (this.M) { this.gl.deleteTexture(this.M); this.gl.deleteFramebuffer(this.Mfbo); this.M = null; this.Mfbo = null }
    const gl = this.gl
    for (const t of [...this.P, ...this.B, ...this.Hair, this.C0, this.C1, this.G, this.groundTex]) if (t) gl.deleteTexture(t)
    for (const f of [...this.Pfbo, ...this.Bfbo, ...this.Hfbo, this.Cfbo]) if (f) gl.deleteFramebuffer(f)
    this.P = []
    this.B = []
    this.Pfbo = []
    this.Bfbo = []
    this.Hair = []
    this.Hfbo = []
    this.C0 = this.C1 = this.Cfbo = this.G = this.groundTex = null
  }

  /** Sizes the canvas (bare, no paint) for a layer of w by h pixels; its weave comes from seed. */
  setup(lw: number, lh: number, seed: number, forceFine = 0): void {
    const gl = this.gl
    this.free()
    this.fine = forceFine > 0 ? forceFine : lw * lh * 4 <= MAX_PAINT_PIXELS ? 2 : 1   // forceFine: bench trials of a large picture worked at two cells per pixel
    const w = lw * this.fine, h = lh * this.fine
    this.W = w
    this.H = h
    this.seed = seed
    this.rand = rng(seed)
    this.brushes = new Map()
    this.P = [0, 1].map(() => this.tex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT))
    this.Pfbo = this.P.map(t => this.fbo(t))
    this.C0 = this.tex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT)
    this.C1 = this.tex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT)
    this.Cfbo = this.fbo(this.C0, this.C1)
    this.B = [0, 1].map(() => this.tex(MAXB, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT))
    this.Bfbo = this.B.map(t => this.fbo(t))
    this.Hair = [0, 1].map(() => this.tex(MAXB, 2, gl.RGBA32F, gl.RGBA, gl.FLOAT))
    this.Hfbo = this.Hair.map(t => this.fbo(t))
    // canvas weave: over-and-under threads with slubs, 0..1
    const n1 = this.smoothNoise(w, h, 1.6 * this.fine), n2 = this.smoothNoise(w, h, 9 * this.fine), n3 = this.smoothNoise(w, h, 40 * this.fine)
    const g = new Float32Array(w * h)
    // hand-woven linen, not a printed grid: every thread its own thickness, wandering, with slubs along it
    const period = 4.1 * this.fine
    const thick = (n: number, k: number): number => { const v = Math.sin(n * 127.1 + k * 311.7 + seed * 0.013) * 43758.5453; return 0.35 + 0.65 * (v - Math.floor(v)) }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        const xw = x + (n3[i] - 0.5) * 9 * this.fine + (n2[i] - 0.5) * 2.5 * this.fine, yw = y + (n3[w * h - 1 - i] - 0.5) * 9 * this.fine + (n2[i] - 0.5) * 2.5 * this.fine
        const warp = Math.sin((xw / period) * Math.PI) ** 2, weft = Math.sin((yw / period) * Math.PI) ** 2
        const over = (Math.floor(xw / period) + Math.floor(yw / period)) & 1
        const thread = over ? warp * thick(Math.floor(xw / period), 1) : weft * thick(Math.floor(yw / period), 2)
        g[i] = Math.min(1, 0.62 * thread + 0.3 * n1[i] + 0.22 * n2[i])
      }
    }
    this.G = this.tex(w, h, gl.R32F, gl.RED, gl.FLOAT, g)
    this.cur = 0
    this.bcur = 0
  }

  /** The wet paint as it is: colour (linear reflectance) and volume per pixel, rows from the top. */
  readState(): Float32Array {
    const gl = this.gl
    const out = new Float32Array(this.W * this.H * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[this.cur])
    gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.FLOAT, out)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return out
  }
  /** Puts wet paint back as readState gave it. */
  writeState(state: Float32Array): void {
    const gl = this.gl
    for (const t of this.P) {
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.W, this.H, gl.RGBA, gl.FLOAT, state)
    }
  }
  /** The paint left in the brushes (to keep with the wet paint), and putting it back. */
  brushState(): Map<string, BrushPaint> {
    return new Map([...this.brushes].map(([k, v]) => [k, { n: v.n, data: v.data.slice() }]))
  }
  setBrushState(m: Map<string, BrushPaint> | null): void {
    this.brushes = m ? new Map([...m].map(([k, v]) => [k, { n: v.n, data: v.data.slice() }])) : new Map()
  }
  /** A picture under the paint in place of the toned ground (linear RGB, rows from the top), or none. */
  setGroundPicture(rgb: Float32Array | null): void {
    const gl = this.gl
    if (this.groundTex) gl.deleteTexture(this.groundTex)
    this.groundTex = null
    if (!rgb) return
    const rgba = new Float32Array(this.W * this.H * 4)
    const k = this.fine, lw = this.W / k
    for (let i = 0; i < rgba.length; i += 4) {
      const q = i / 4, j = (Math.floor(Math.floor(q / this.W) / k) * lw + Math.floor((q % this.W) / k)) * 3
      rgba[i] = rgb[j]
      rgba[i + 1] = rgb[j + 1]
      rgba[i + 2] = rgb[j + 2]
      rgba[i + 3] = 1
    }
    this.groundTex = this.tex(this.W, this.H, gl.RGBA32F, gl.RGBA, gl.FLOAT, rgba)
  }

  // ---------------------------------------------------------------- the brush
  // A brush is a bundle of bristles. Each has a place across the brush, a length (long ones touch first and lift last),
  // a stiffness (how far it lags and wanders), and its own paint.
  private makeBrush(s: PaintStroke, width: number, tool: PaintTool, key: string): Bristle[] {
    const gl = this.gl
    const knife = tool === 'knife'
    const body = s.body ?? (knife ? 1.1 : 0.6)
    const thick = Math.max(0, body - 1)
    // no two brushes alike: some full, some worn thin, some that clump more
    const wear = 0.8 + 0.4 * this.rand()
    const clumpy = 0.5 + this.rand()
    const n = knife
      ? Math.min(MAXB, Math.max(16, Math.round(width * 1.2)))
      : Math.min(MAXB, Math.max(12, Math.round((width * (s.density ?? 3.2) * wear * (tool === 'flat' ? 1.2 : 1)) / (1 + 1.8 * thick))))
    const bristles: Bristle[] = []
    const still = { wander: 0, wv: 0 }
    // a knife is held at a slant, so one side of the blade meets the paint first: its marks are slanted, not rectangles
    const tilt = knife ? (this.rand() < 0.5 ? -1 : 1) * (0.15 + 0.25 * this.rand()) : 0
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n) * 2 - 1 + (knife ? 0 : (this.gauss() * 0.6) / n)
      const r = this.rand()
      // long bristles touch first and lift last: a round's outer ones are a little shorter, a filbert's much shorter
      const len = knife ? 1 - tilt * (u * 0.5 + 0.5) - (tilt < 0 ? -tilt : 0) - 0.06 * r : tool === 'flat' ? 0.88 + 0.12 * r : tool === 'filbert' ? 0.85 + 0.15 * r - 0.3 * u * u : 0.75 + 0.25 * r - 0.12 * u * u
      bristles.push({
        u, len, stiff: knife ? 1 : tool === 'round' ? 0.6 + 0.4 * this.rand() : 0.7 + 0.3 * this.rand(),
        wander: 0, wv: 0, lagJ: knife ? 0 : this.gauss() * 0.15, rad: knife ? 1 : 0.6 + 0.8 * this.rand() ** 2, clump: still
      })
    }
    // clumps: neighbouring bristles stick together with wet paint and move as one; heavy paint glues a few fat ones
    let i0 = 0
    while (!knife && i0 < n) {
      const size = 2 + Math.floor(this.rand() * (7 * clumpy + thick * 14))
      const cu = bristles[Math.min(n - 1, i0 + (size >> 1))].u
      const pull = Math.min(0.95, 0.3 + 0.5 * this.rand() + thick * 0.6)
      const clump = { wander: 0, wv: 0 }
      for (let k = i0; k < Math.min(n, i0 + size); k++) {
        bristles[k].u = bristles[k].u * (1 - pull) + cu * pull
        bristles[k].clump = clump
      }
      i0 += size
    }
    // load each bristle. Dipped: the colour (and on one side the side colour, and some bristles streaks of others picked up
    // on the palette), over what's left in the brush from its last stroke unless it was washed. Not dipped: what's left.
    const dip = s.dip !== false && !s.blend
    const main = hexLin(s.color)
    const side = s.side ? hexLin(s.side) : null
    const extra = (s.streaks ?? []).map(hexLin)
    const old = s.wash || s.blend ? undefined : this.brushes.get(key)
    const data = new Float32Array(MAXB * 4)
    let k = 0
    while (k < n) {
      const run = 1 + Math.floor(this.rand() * 4)
      const other = extra.length && this.rand() < (s.streakAmount ?? 0.3) ? extra[Math.floor(this.rand() * extra.length)] : null
      const w = other ? 0.25 + 0.5 * this.rand() : 0
      const load = (s.load ?? 1) * (0.75 + 0.5 * this.rand())
      for (let r = 0; r < run && k < n; r++, k++) {
        let c = side ? kmMix(main, 1 - smooth(-0.6, 0.6, bristles[k].u), side, smooth(-0.6, 0.6, bristles[k].u)) : main
        if (other) c = kmMix(c, 1 - w, other, w)
        c = c.map(v => v * Math.exp(this.gauss() * 0.03))
        let amount = dip ? load * (0.9 + 0.2 * this.rand()) : 0
        if (old) {
          // the paint left deep in the bristles: most of it stays when the brush is dipped again
          const j = Math.min(old.n - 1, Math.floor(((k + 0.5) / n) * old.n))
          const left = old.data[j * 4 + 3] * (dip ? 0.45 : 1)
          c = kmMix(c, amount, [old.data[j * 4], old.data[j * 4 + 1], old.data[j * 4 + 2]], left)
          amount += left
        }
        data.set([...c, amount], k * 4)
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.B[this.bcur])
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAXB, 1, gl.RGBA, gl.FLOAT, data)
    return bristles
  }

  /** Paints one stroke. Points are in the canvas's pixels, [x, y, pressure 0..1]. */
  stroke(s: PaintStroke): void {
    const tape = (s as Taped).in?.length || (s as Taped).out?.length
    if (s.touch === ('scrape' as never)) return void (tape && this.tapeOff(s as Taped, true))
    if (tape) this.tapeOn()
    if (s.touch === ('spatter' as never)) this.spatter(s); else if (s.touch === ('stipple' as never)) this.stipple(s); else if (s.touch === ('blend' as never)) this.fan(s); else this.freeStroke(s)
    if (tape) this.tapeOff(s as Taped, false)
  }
  // Masking tape: the canvas is kept before the stroke, and what the tape covered is put back after it.
  private T: WebGLTexture | null = null
  private Tfbo: WebGLFramebuffer | null = null
  private tprog: Prog | null = null
  private tapeOn(): void {
    const gl = this.gl
    if (!this.T) { this.T = this.tex(this.W, this.H, gl.RGBA32F, gl.RGBA, gl.FLOAT); this.Tfbo = this.fbo(this.T) }
    gl.disable(gl.SCISSOR_TEST); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.Pfbo[this.cur]); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.Tfbo)
    gl.blitFramebuffer(0, 0, this.W, this.H, 0, 0, this.W, this.H, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  private tapeOff(s: Taped, scrape: boolean): void {
    const gl = this.gl
    if (scrape) this.tapeOn()
    this.tprog ??= this.compile(VS_QUAD, FS_TAPE)
    const pts = new Float32Array(2 * TAPE), ends = new Int32Array(8), k = this.fine; let n = 0, m = 0
    const put = (list?: number[][][]): number => { let c = 0; for (const poly of (list ?? []).slice(0, 4)) { if (n + poly.length > TAPE) break; for (const [x, y] of poly) { pts[2 * n] = x * k; pts[2 * n++ + 1] = y * k } ends[m++] = n; c++ } return c }
    const ins = put(s.in), all = ins + put(s.out)
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur]); gl.viewport(0, 0, this.W, this.H); gl.useProgram(this.tprog.p); gl.bindVertexArray(this.tapeVao ??= this.quadVao())
    this.bind(this.tprog, 0, 'uNew', this.P[this.cur]); this.bind(this.tprog, 1, 'uOld', this.T)
    const u = this.tprog.u; gl.uniform2fv(u.uPts, pts); gl.uniform1iv(u.uEnds, ends); gl.uniform1i(u.uIn, ins); gl.uniform1i(u.uAll, all); gl.uniform1f(u.uK, k); gl.uniform1i(u.uScrape, scrape ? 1 : 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindVertexArray(null); this.cur = 1 - this.cur
  }
  // Paint flicked off a loaded brush: drops of every size, most of them tiny, thick near the start of the path and thinning out along it. width: how far they spread to each side.
  private spatter(s: PaintStroke): void {
    const R = rng((s.seed ?? 1) * 7 + 3), P = s.points, seg = P.slice(1).map((p, i) => Math.hypot(p[0] - P[i][0], p[1] - P[i][1])), len = seg.reduce((a, b) => a + b, 0) || 1, n = Math.round(Math.min(110, Math.max(14, 10 + (len * s.width) / 130) * (0.4 + (P[0][2] ?? 0.7))))
    for (let i = 0; i < n; i++) {
      const t = R() ** 1.5; let d = t * len, k = 0; while (k < seg.length - 1 && d > seg[k]) d -= seg[k++]
      const f = d / (seg[k] || 1), a = P[k], b = P[k + 1], dx = (b[0] - a[0]) / (seg[k] || 1), dy = (b[1] - a[1]) / (seg[k] || 1), side = (R() + R() - 1) * s.width * (0.35 + 0.65 * t), x = a[0] + (b[0] - a[0]) * f - dy * side, y = a[1] + (b[1] - a[1]) * f + dx * side
      const r = 0.9 + 4.6 * R() ** 5 * (1 - 0.5 * t), l = r * (0.3 + 1.1 * R())
      this.freeStroke({ points: [[x, y, 0.8], [x + dx * l + 0.3, y + dy * l + 0.3, 0.7]], width: r, color: s.across?.length ? s.across[Math.floor(R() * s.across.length)] : s.color, touch: 'dab', seed: (s.seed ?? 1) + i * 13, wash: true })
    }
  }
  private fprog: Prog | null = null
  private fan(s: PaintStroke): void {
    const gl = this.gl, k = this.fine, P = s.points.slice(0, 12), pts = new Float32Array(36); P.forEach((p, i) => pts.set([p[0] * k, p[1] * k, p[2] ?? 0.6], i * 3)); this.fprog ??= this.compile(VS_QUAD, FS_FAN)
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND)
    for (let pass = 0; pass < 2; pass++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur]); gl.viewport(0, 0, this.W, this.H); gl.useProgram(this.fprog.p); gl.bindVertexArray(this.tapeVao ??= this.quadVao()); this.bind(this.fprog, 0, 'uNew', this.P[this.cur])
      const u = this.fprog.u; gl.uniform3fv(u.uPts, pts); gl.uniform1i(u.uN, P.length); gl.uniform1f(u.uW, s.width * k); gl.uniform1f(u.uHair, Math.max(1.7, Math.min(3.4, s.width * 0.03)) * k); gl.uniform1f(u.uSeed, ((s.seed ?? 1) % 97) + pass * 3.7); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindVertexArray(null); this.cur = 1 - this.cur
    }
  }
  // An old split brush jabbed along the path, turned a little each time: uneven specks, crowded in the middle, broken at the edge. Pressure is how closely they lie.
  private stipple(s: PaintStroke): void {
    const R = rng((s.seed ?? 1) * 11 + 5), P = s.points, seg = P.slice(1).map((p, i) => Math.hypot(p[0] - P[i][0], p[1] - P[i][1])), len = seg.reduce((a, b) => a + b, 0) || 1, w = s.width, n = Math.round(Math.min(260, Math.max(12, (len + w) / Math.max(w, 6) * 46)))
    let ga = 0, gf = 0, gd = 0
    for (let i = 0; i < n; i++) {
      if (i % 7 === 0) gd = R() * len; let d = Math.min(len, Math.max(0, gd + (R() - 0.5) * w * 0.3)), k = 0; while (k < seg.length - 1 && d > seg[k]) d -= seg[k++]
      const f = d / (seg[k] || 1), a = P[k], b = P[k + 1], press = (a[2] ?? 0.7) * (1 - f) + (b[2] ?? 0.7) * f; if (R() > 0.25 + press) continue
      if (i % 7 === 0) { ga = R() * 6.2832; gf = R() ** 0.75 }      // hairs stick together: specks come in clumps, not evenly
      const an = ga + (R() - 0.5) * 1.1, far = Math.min(1, Math.max(0, gf + (R() - 0.5) * 0.34)) * w * 0.5, x = a[0] + (b[0] - a[0]) * f + Math.cos(an) * far, y = a[1] + (b[1] - a[1]) * f + Math.sin(an) * far, out = far / (w * 0.5), r = Math.max(0.9, w * (0.028 + 0.17 * R() ** 3.2) * (1 - 0.5 * out)), t = an + 1.2 + R() * 1.6, l = r * (0.5 + 1.7 * R() ** 2)
      const col = s.across?.length ? s.across[Math.min(s.across.length - 1, Math.floor(R() * s.across.length))] : s.color
      this.freeStroke({ points: [[x - Math.cos(t) * l, y - Math.sin(t) * l, 0.75], [x + Math.cos(t + 0.5) * l * 0.2, y + Math.sin(t + 0.5) * l * 0.2, 0.8], [x + Math.cos(t + 0.8) * l, y + Math.sin(t + 0.8) * l, 0.5]], width: r * 1.5, color: col, tool: 'round', body: 0.4, load: 1.1, soft: R() < 0.45 ? 0.75 : 0.15, grit: 0.25, stiff: 0.2, level: 0.4, attack: 0.1, release: 0.3, hide: 0.85, pick: 0.1, seed: (s.seed ?? 1) + i * 17, wash: true })
    }
  }
  private tapeVao: WebGLVertexArrayObject | null = null
  private quadVao(): WebGLVertexArrayObject { const gl = this.gl, v = gl.createVertexArray()!, b = gl.createBuffer(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); return v }
  private freeStroke(s: PaintStroke): void {
    s = withTouch(s)
    const k = this.fine
    const fine = k === 1 ? s : { ...s, width: s.width * k, points: s.points.map(([x, y, ...more]) => [x * k, y * k, ...more]) as PaintStroke['points'] }
    if (this.surfs.length > 1) this.useSample(s.sample ?? 0)
    if (s.tool === 'knife' || s.blend || (s.blade ?? 0) > 0) this.bristleStroke(fine)   // blade on a brush: its bristles plough the paint the same way (worked paint)
    else this.combStroke(fine)
  }

  // the paint in the brush across its width: its colour, the side colour, streaks of others picked up on the palette, over
  // what its last stroke left in it. Runs of hairs share a colour, a few pixels wide.
  private loadHairs(s: PaintStroke, width: number, key: string): void {
    const gl = this.gl
    const R = this.rand
    const main = hexLin(s.color), side = s.side ? hexLin(s.side) : null, extra = (s.streaks ?? []).map(hexLin)
    const load = (s.across ?? []).map(hexLin)
    const dip = s.dip !== false
    const old = s.wash ? undefined : this.brushes.get(key)
    const data = new Float32Array(MAXB * 8)
    const perPx = MAXB / Math.max(width / this.fine, 1)
    for (let k = 0; k < MAXB;) {
      const run = Math.max(1, Math.round((1.5 + 7 * R() ** 1.5) * perPx))
      const other = extra.length && R() < (s.streakAmount ?? 0.3) ? extra[Math.floor(R() * extra.length)] : null
      const most = other ? 0.15 + 0.35 * R() : 0
      const shade = Math.exp(this.gauss() * (0.03 + 0.1 * (s.grit ?? 0.5)))
      // paints loaded side by side: where two meet, runs of hairs carry one or the other, so they lie in streaks
      const stray = this.gauss() * 0.35
      const amount = dip ? (s.load ?? 1) * (0.8 + 0.4 * R()) : 0
      for (let r = 0; r < run && k < MAXB; r++, k++) {
        const u = ((k + 0.5) / MAXB) * 2 - 1
        // a streak of another colour is worked into the paint beside it: strongest in its middle, no hard sides
        const w = most * Math.sin((Math.PI * (r + 0.5)) / run)
        let c = side ? kmMix(main, 1 - smooth(-0.6, 0.6, u), side, smooth(-0.6, 0.6, u)) : main
        if (load.length > 1) {
          const q = Math.max(0, Math.min(load.length - 1, ((u + 1) / 2) * (load.length - 1) + stray)), i = Math.min(load.length - 2, Math.floor(q))
          const f = smooth(0.15, 0.85, q - i)
          c = kmMix(load[i], 1 - f, load[i + 1], f)
        }
        if (other) c = kmMix(c, 1 - w, other, w)
        c = c.map(v => v * shade)
        let a = amount
        if (old) {
          const j = Math.min(old.n - 1, Math.floor(((k + 0.5) / MAXB) * old.n))
          const left = old.data[j * 4 + 3] * (dip ? 0.3 : 1)
          c = kmMix(c, a, [old.data[j * 4], old.data[j * 4 + 1], old.data[j * 4 + 2]], left)
          a += left
        }
        data.set([...c, a], k * 4)
        data.set([...c, a], (MAXB + k) * 4)
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.Hair[0])
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAXB, 2, gl.RGBA, gl.FLOAT, data)
  }

  // A brush stroke: one slab of paint, combed by the hairs as it's laid, with paint squeezed out at its sides.
  private combStroke(s: PaintStroke): void {
    const gl = this.gl
    const { W, H } = this
    const path = catmull(s.points.map(p => [p[0], p[1], p[2] ?? 0.85, p[3] ?? 0]), 1.2 * this.fine)
    if (path.length < 3) return
    if (s.seed !== undefined) this.rand = rng(s.seed)
    const R = this.rand
    const tool = s.tool ?? 'round'
    const body = s.body ?? 0.6
    const leave = R()
    let attack = s.attack ?? 0.02 + 0.06 * R()
    let release = s.release ?? (leave < 0.5 ? 0.08 + 0.12 * R() : 0.2 + 0.3 * R())
    // every mark lands and lifts its own way: slanted or square, slid in thin or planted, lifted fast or drawn off.
    // Drawn from its own sequence so strokes without it paint exactly as they always have
    const vary = s.vary ?? 0, V = rng(((s.seed ?? 1) * 7919 + 13) >>> 0)
    const skew = [vary * (V() - 0.5) * 1.6, vary * (V() - 0.5) * 1.6]
    const slide = vary > 0 && V() < 0.45 * vary
    if (vary > 0) { attack = Math.min(0.5, attack * (1 - vary) + vary * (slide ? 0.15 + 0.3 * V() : 0.01 + 0.06 * V())); release = Math.min(0.7, release * (1 - vary) + vary * (0.04 + 0.6 * V() ** 1.5)) }
    const endHeap = vary > 0 ? (slide ? 0.15 : 0.3 + 1.0 * V()) : 1
    const width = s.width * (0.94 + 0.12 * R()), half = width / 2
    const firm = 0.88 + 0.2 * R(), f1 = 1 + 1.6 * R(), ph1 = R(), wob = 0.04 + 0.06 * R()
    const key = brushKey(s)
    this.loadHairs(s, width, key)
    // the hairs and ridges are a size on the picture, whatever the canvas is worked at
    const px = this.fine, halfU = half / px, widthU = width / px
    let at: number[] = [0]
    for (let i = 1; i < path.length; i++) at.push(at[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]) / px)
    const len = at[at.length - 1]
    // the fringe pushed out where the brush lands (and, less, where it lifts) lies beyond the stroke's ends: the brush's
    // path runs on past them, straight, far enough to paint it
    const heavy = Math.min(1, Math.max(0, body - 0.15) * 1.4) * Math.min(1, halfU / 14) ** 2
    // planted into heavy paint, a brush pushes a fringe of spikes out a few pixels; slid in, it lands with only a lip.
    // The fringe is the hairs' length pressed flat, so it doesn't grow with the stroke's width
    const planted = R() < 0.65 && !slide
    const heap = [(planted ? 0.85 + 0.5 * R() : 0.35 + 0.4 * R()) * endHeap, (R() < 0.5 ? -1 : 1) * (0.3 + 0.7 * R())]
    const fringe = [(planted ? Math.min(widthU * (0.08 + 0.08 * R()), 6 + 4 * R()) : Math.min(widthU * 0.04, 2.5)) * heavy * endHeap, 0]
    fringe[1] = fringe[0] * (leave < 0.5 ? 0.45 : 0.2)
    // stopLip: a plain, fairly square landing, and the heavy rolled lip with spiky tips at the end where the brush stops. Off (0) it paints as it always has
    const stopLip = s.stopLip ?? 0
    if (stopLip > 0) { heap[0] *= 0.15; fringe[0] = Math.min(fringe[0], 1.5); fringe[1] = Math.min(widthU * 0.09, 12) * heavy * stopLip }
    {
      const n = path.length, [ax, ay] = path[0], [bx, by] = path[1], [cx, cy] = path[n - 2], [ex, ey] = path[n - 1]
      const la = Math.hypot(bx - ax, by - ay) || 1, le = Math.hypot(ex - cx, ey - cy) || 1
      const e0 = (fringe[0] + 3) * px, e1 = (fringe[1] + 3) * px
      path.unshift([ax - ((bx - ax) / la) * e0, ay - ((by - ay) / la) * e0, path[0][2], path[0][3]])
      path.push([ex + ((ex - cx) / le) * e1, ey + ((ey - cy) / le) * e1, path[n - 1][2], path[n - 1][3]])
      at = [-e0 / px, ...at, len + e1 / px]
    }
    // a flat lands and leaves nearly square, a filbert rounded, a round rounder still
    const round = Math.min(1, len / widthU) * (tool === 'flat' ? 0.45 : tool === 'filbert' ? 0.5 : 0.85)
    const shape = [round * (0.7 + 0.5 * R()), round * (0.7 + 0.5 * R())]
    if ((s.stopLip ?? 0) > 0) { shape[0] *= 0.6; shape[1] *= 1.5 }   // corners rounded unevenly: a tighter one where it lands, a fuller one where it stops
    const small = Math.min(1, halfU / 12)
    const ragged = [(0.8 + 1.5 * R()) * small, Math.min(len * 0.3, (1 + 2 * R()) * small + release * widthU * 0.15)]
    // paint squeezes out at the sides, more on the side the hand leans to
    const lean = R(), out = Math.max(0, body - 0.25) * 1.1 * small ** 2 // a small brush hasn't the paint to heap a rim: its marks lie flat
    const rake = 1 - 0.9 * Math.max(0, ((s.stiff ?? 0.3) - 0.5) * 2) // stiff hairs rake the paint flat to its edges: no rolled rim
    const lip = [out * (0.25 + 0.75 * lean) * rake, out * (1 - 0.75 * lean) * rake]
    const seed = R() * 50
    const { hair } = this.progs
    const stripMain = (s.ridges ?? 0) > 0 ? this.progs.stripRidged : this.progs.strip   // the ridges build of the shader is only used when asked for
    const stripShade = (s.ridges ?? 0) > 0 ? this.progs.stripRidgedShade : this.progs.stripShade
    let alongN: [number, number] | null = null
    if (s.along && s.along.length >= 2 && s.along[0].length >= 1) {
      const rows = Math.min(s.along.length, 32), cols = Math.min(s.along[0].length, 8), d = new Float32Array(rows * cols * 4)
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const l = hexLin(s.along[r][Math.min(c, s.along[r].length - 1)]); d.set([l[0], l[1], l[2], 1], (r * cols + c) * 4) }
      if (this.alongTex) gl.deleteTexture(this.alongTex)
      this.alongTex = this.tex(cols, rows, gl.RGBA16F, gl.RGBA, gl.FLOAT, d)
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR)
      alongN = [cols, rows]
    }
    const over = 1 + 3 / halfU
    // the bend at each point (signed turn per unit of travel, times half the brush): where the paint is carried round a corner and heaps
    const bendAt: number[] = path.map((_, i) => {
      const a = Math.max(0, i - 6), b = Math.min(path.length - 1, i + 6)
      if (b - a < 4 || at[b] - at[a] < 1e-3) return 0
      const m = Math.round((a + b) / 2)
      const ux = path[m][0] - path[a][0], uy = path[m][1] - path[a][1], vx = path[b][0] - path[m][0], vy = path[b][1] - path[m][1]
      const ang = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
      return (ang / (at[b] - at[a])) * halfU
    })
    let hcur = 0, dx = path[1][0] - path[0][0], dy = path[1][1] - path[0][1]
    let last: number[] | null = null, travel = 0
    let bx0 = W, by0 = H, bx1 = 0, by1 = 0
    for (let i = 0; i < path.length; i++) {
      const [x, y, pr, turnDeg] = path[i]
      if (i > 0) {
        const ddx = x - path[i - 1][0], ddy = y - path[i - 1][1], l = Math.hypot(ddx, ddy) || 1
        dx = dx * 0.6 + (ddx / l) * 0.4
        dy = dy * 0.6 + (ddy / l) * 0.4
      }
      const dl = Math.hypot(dx, dy) || 1
      dx /= dl
      dy /= dl
      const turn = (turnDeg * Math.PI) / 180
      // angle: the brush edge is held at one angle by the hand, whatever way the path goes
      const hold = s.angle !== undefined ? (s.angle * Math.PI) / 180 : null
      const nx = hold !== null ? Math.cos(hold) : -dy * Math.cos(turn) + dx * Math.sin(turn), ny = hold !== null ? Math.sin(hold) : dx * Math.cos(turn) + dy * Math.sin(turn)
      const f = Math.min(1, Math.max(0, at[i] / len))
      const press = Math.max(0.05, Math.min(1.1, pr * firm * (1 + wob * Math.sin(2 * Math.PI * (f * f1 + ph1))) * (0.6 + 0.4 * Math.min(1, f / attack)) * (1 - 0.6 * Math.max(0, (f - 1 + release) / release))))
      const wobbleK = 1 + (s.wobble ?? 0) * (0.6 * Math.sin((2 * Math.PI * at[i]) / (widthU * 1.3) + 1.7 * ph1) + 0.4 * Math.sin((2 * Math.PI * at[i]) / (widthU * 0.55) + 4 * ph1))   // the band's long edges bulge and waver
      const hw = wobbleK * half * (tool === 'flat' ? 0.96 + 0.05 * press : tool === 'filbert' ? 0.82 + 0.22 * press : 0.65 + 0.42 * press)
      // a filbert or round lands on its tip and opens as it's pressed down: its stroke starts narrow
      const opened = tool === 'flat' ? 1 : 0.6 + 0.4 * Math.min(1, Math.max(0, at[i]) / (widthU * 0.8)) ** 0.7
      const now = [x + nx * hw * opened * over, y + ny * hw * opened * over, x - nx * hw * opened * over, y - ny * hw * opened * over, at[i], press]
      if (last) {
        const v = new Float32Array([last[0], last[1], over, last[4], last[5], last[2], last[3], -over, last[4], last[5], now[0], now[1], over, now[4], now[5], now[2], now[3], -over, now[4], now[5]])
        const sx0 = Math.max(0, Math.floor(Math.min(v[0], v[5], v[10], v[15])) - 1), sy0 = Math.max(0, Math.floor(Math.min(v[1], v[6], v[11], v[16])) - 1)
        const sx1 = Math.min(W, Math.ceil(Math.max(v[0], v[5], v[10], v[15])) + 1), sy1 = Math.min(H, Math.ceil(Math.max(v[1], v[6], v[11], v[16])) + 1)
        // the wet paint is moved in whole-pixel jumps every few pixels of travel
        travel += at[i] - at[i - 1]
        if ((s.drag ?? 0) > 0 && travel >= 2.5 * px) { this.push(x, y, dx, dy, hw * over, Math.round(travel), Math.min(0.9, (s.drag ?? 0) * 0.6 * press), seed); travel = 0 }
        if (sx1 > sx0 && sy1 > sy0) {
          // the strip of canvas the brush has just passed over
          for (const shadePass of this.Shfbo ? [true, false] : [false]) {   // with a surface sample loaded, each strip is drawn twice: first its light and shade, then the paint
          const strip = shadePass ? stripShade : stripMain
          gl.bindFramebuffer(gl.FRAMEBUFFER, shadePass ? this.Shfbo : this.Pfbo[1 - this.cur])
          if (shadePass) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA) }
          gl.viewport(0, 0, W, H)
          gl.useProgram(strip.p)
          this.bind(strip, 0, 'uP', this.P[this.cur])
          this.bind(strip, 1, 'uB', this.Hair[hcur])
          this.bind(strip, 2, 'uG', this.G)
          gl.uniform2f(strip.u.uSize, W, H)
          gl.uniform1f(strip.u.uHalf, halfU)
          gl.uniform1f(strip.u.uPx, px)
          gl.uniform1f(strip.u.uLen, len)
          gl.uniform1f(strip.u.uBody, body)
          gl.uniform1f(strip.u.uFilm, s.film ?? 0.03)
          gl.uniform1f(strip.u.uSeed, seed)
          gl.uniform2f(strip.u.uShape, shape[0], shape[1])
          gl.uniform2f(strip.u.uSkew, skew[0], skew[1])
          gl.uniform2f(strip.u.uRagged, ragged[0], ragged[1])
          gl.uniform2f(strip.u.uLip, lip[0], lip[1])
          gl.uniform2f(strip.u.uFringe, fringe[0], fringe[1])
          gl.uniform2f(strip.u.uHeap, heap[0], heap[1])
          gl.uniform1f(strip.u.uStiff, s.stiff ?? 0.3)
          if ((s.ridges ?? 0) > 0) { gl.uniform1f(strip.u.uRidges, s.ridges!); gl.uniform1f(strip.u.uStopLip, s.stopLip ?? 0); gl.uniform1f(strip.u.uClot, s.clot ?? 0); gl.uniform1f(strip.u.uLift, s.lift ?? 0); gl.uniform1f(strip.u.uBead, s.bead ?? 0); gl.uniform1f(strip.u.uRough, s.rough ?? 1); gl.uniform1f(strip.u.uPad, s.pad ?? 0); gl.uniform1f(strip.u.uClotSm, s.clotSmooth ?? 0); gl.uniform1f(strip.u.uPile, s.pile ?? 0); gl.uniform1f(strip.u.uBend, bendAt[i]); gl.uniform1f(strip.u.uMelt, s.melt ?? 0); gl.uniform1f(strip.u.uFray, s.fray ?? 0); gl.uniform1f(strip.u.uStreak, s.streak ?? 0) }
          gl.uniform1f(strip.u.uGrit, s.grit ?? 0.5)
          gl.uniform1f(strip.u.uLoose, s.loose ?? 0)
          gl.uniform1f(strip.u.uMixIn, s.mixIn ?? 0)
          this.bind(strip, 5, 'uAlong', alongN ? this.alongTex : this.G)
          gl.uniform1f(strip.u.uAlongOn, alongN ? 1 : 0)
          if (alongN) gl.uniform2f(strip.u.uAlongN, alongN[0], alongN[1])
          gl.uniform1f(strip.u.uSurface, this.Surf ? (s.surface ?? 0) : 0)
          this.bind(strip, 3, 'uSurf', this.Surf ?? this.G)
          if (this.Surf) {
            const au = 0.15 + 0.7 * ((seed * 0.618) % 1), av = 0.15 + 0.7 * ((seed * 0.381) % 1)
            let ang = 0
            if (this.surfFlow) { const n = Math.round(Math.sqrt(this.surfFlow.length)); ang = this.surfFlow[Math.min(n - 1, Math.floor(av * n)) * n + Math.min(n - 1, Math.floor(au * n))] + ((seed * 0.137) % 1 < 0.5 ? Math.PI : 0) }
            gl.uniform2f(strip.u.uSurfAt, au, av); gl.uniform2f(strip.u.uSurfRot, Math.cos(ang), Math.sin(ang)); gl.uniform1f(strip.u.uSurfScale, this.surfPerPx / this.surfSize)
          }
          gl.uniform1f(strip.u.uSoft, s.soft ?? 0.6)
          gl.uniform1f(strip.u.uHide, s.hide ?? 0)
          gl.uniform1f(strip.u.uDrag, s.drag ?? 0)
          gl.uniform2f(strip.u.uDirP, dx, dy)
          gl.uniform1f(strip.u.uCushion, heavy * 0.9 * rake * (stopLip > 0 ? 1 + 0.8 * stopLip : 1))
          gl.bindVertexArray(this.stripVao)
          gl.bindBuffer(gl.ARRAY_BUFFER, this.stripBuf)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, v)
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
          if (shadePass) gl.disable(gl.BLEND)
          }
          this.stripBack(v)
          bx0 = Math.min(bx0, sx0)
          by0 = Math.min(by0, sy0)
          bx1 = Math.max(bx1, sx1)
          by1 = Math.max(by1, sy1)
        }
        // the hairs give up paint and take up what they're about to meet, just ahead
        const ds = at[i] - at[i - 1]
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Hfbo[1 - hcur])
        gl.viewport(0, 0, MAXB, 2)
        gl.useProgram(hair.p)
        this.bind(hair, 0, 'uP', this.P[this.cur])
        this.bind(hair, 1, 'uB', this.Hair[hcur])
        gl.uniform2f(hair.u.uAt, x + dx * 1.5, y + dy * 1.5)
        gl.uniform2f(hair.u.uAcross, nx * hw, ny * hw)
        gl.uniform2f(hair.u.uSizeP, W, H)
        gl.uniform2f(hair.u.uShape, shape[0], shape[1])
        gl.uniform2f(hair.u.uSkew, skew[0], skew[1])
        gl.uniform2f(hair.u.uRagged, ragged[0], ragged[1])
        gl.uniform1f(hair.u.uS, at[i])
        gl.uniform1f(hair.u.uDs, ds)
        gl.uniform1f(hair.u.uSpend, (s.spend ?? 0.1) / widthU)
        gl.uniform1f(hair.u.uFeed, (s.feed ?? 2.6 * (1 - 0.9 * (s.carry ?? 0))) / widthU)
        gl.uniform1f(hair.u.uCarry, s.carry ?? 0)
        gl.uniform1f(hair.u.uTake, (s.pick ?? 0.25 + 0.75 * (s.soft ?? 0.6)) / widthU)
        gl.uniform1f(hair.u.uHalf, halfU)
        gl.uniform1f(hair.u.uLen, len)
        gl.uniform1f(hair.u.uSeed, seed)
        gl.uniform1f(hair.u.uPressH, press)
        gl.bindVertexArray(this.quad)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        hcur = 1 - hcur
      }
      last = now
    }
    // thin paint flows out level once the brush has gone; paint with body keeps its ridges
    const thin = Math.max(0, 1 - body)
    this.settle(bx0, by0, bx1, by1, s.level ?? 0.2 + 0.5 * thin, s.settle ?? Math.round(8 * thin))
    if ((s.slump ?? 0) > 0 && bx1 > bx0) {
      // paint the brush stood up in a wall thinner than it could hold (the rim at its sides) slumps into a rounded ridge
      const gl = this.gl, sp = this.progs.slump, pad = Math.ceil(6 * this.fine), x0 = Math.max(0, bx0 - pad), y0 = Math.max(0, by0 - pad), x1 = Math.min(this.W, bx1 + pad), y1 = Math.min(this.H, by1 + pad)
      for (let k = 0; k < Math.round(14 * this.fine); k++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
        gl.viewport(0, 0, this.W, this.H)
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(x0, y0, x1 - x0, y1 - y0)
        gl.useProgram(sp.p)
        this.bind(sp, 0, 'uP', this.P[this.cur])
        this.bind(sp, 1, 'uM', this.G)
        gl.uniform1f(sp.u.uReach, 0)
        gl.uniform1f(sp.u.uTalus, (s.slump ?? 0) / this.fine)
        gl.bindVertexArray(this.quad)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        this.copyBack(x0, y0, x1, y1)
        gl.disable(gl.SCISSOR_TEST)
      }
    }
    const left = new Float32Array(MAXB * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.Hfbo[hcur])
    gl.readPixels(0, 0, MAXB, 1, gl.RGBA, gl.FLOAT, left)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.brushes.set(key, { n: MAXB, data: left })
  }

  // keep both copies of the canvas the same: the strip just painted, copied back by its bounds (what's outside it in the
  // other copy is unchanged, so the bounds are safe to copy whole)
  private stripBack(v: Float32Array): void {
    const xs = [v[0], v[5], v[10], v[15]], ys = [v[1], v[6], v[11], v[16]]
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1)
    const x1 = Math.min(this.W, Math.ceil(Math.max(...xs)) + 1), y1 = Math.min(this.H, Math.ceil(Math.max(...ys)) + 1)
    this.copyBack(x0, y0, x1, y1)
  }

  // a knife, and a clean brush blending: bristles (or a blade) worked into the paint step by step
  private bristleStroke(s: PaintStroke): void {
    const gl = this.gl
    const { W, H } = this
    const path = catmull(s.points.map(p => [p[0], p[1], p[2] ?? 0.85, p[3] ?? 0]), 0.7)
    if (path.length < 3) return
    // a stroke with a seed always makes the same mark (painting a picture again from its strokes)
    if (s.seed !== undefined) this.rand = rng(s.seed)
    const tool = s.tool ?? 'round'
    const knife = tool === 'knife'
    const R = this.rand
    // the hand, different every stroke: how it lands, how firmly it presses and how that wavers, and how it leaves:
    // set down and stopped, flicked off (a quick lift and a dry tail) or eased off
    const attack = s.attack ?? 0.015 + 0.13 * R() ** 2
    const leave = R()
    const release = s.release ?? (leave < 0.25 ? 0.04 + 0.06 * R() : leave < 0.55 ? 0.15 + 0.25 * R() : 0.2 + 0.35 * R())
    const fall = leave < 0.25 ? 2.5 : leave < 0.55 ? 0.55 : 1.4
    const firm = 0.82 + 0.26 * R()
    const f1 = 1 + 1.6 * R(), f2 = 3 + 4 * R(), ph1 = R(), ph2 = R(), wob = knife ? 0.03 : 0.05 + 0.1 * R()
    const width = s.width * (knife ? 1 : 0.92 + 0.16 * R())
    const key = brushKey(s)
    const bristles = this.makeBrush(s, width, tool, key)
    const n = bristles.length
    const halfW = width / 2
    // body: how thick and stiff the paint is. Thin paint: soft, flat, fuses with wet paint. Thick: stands up in combed ridges.
    const body = s.body ?? (knife ? 1.1 : 0.6)
    const thin = Math.max(0, 1 - body)
    let r = Math.max(0.8, Math.min(7, (halfW / n) * 2.4 * (1 + 1.4 * thin + 2.4 * Math.max(0, body - 1))))
    if (knife) r = Math.max(r, (2 * halfW) / n + 0.5) // a blade: one even edge, no gaps
    const inst = new Float32Array(MAXB * 8)
    const tips = new Float32Array(MAXB * 4)
    const floor = s.floor ?? ((s.blade ?? 0) > 0 ? 0.35 : knife ? 0.1 : 0.35 / Math.max(body, 0.3))
    // a brush in thin paint hardly shoves it into ridges (they read as outlines); thick paint and knives do
    const push = s.push ?? (knife ? 0.08 : Math.min(0.3, 0.18 * Math.min(body, 1.5) ** 1.6))
    const dep = (s.dep ?? (knife ? 0.12 : 0.06)) * (0.45 + 0.55 * Math.min(body, 1.6))
    const pick = s.pick ?? (s.blend ? 0.006 : 0.02)
    const mixSeed = R() * 100
    // how far it drags: a parcel of paint travels about contact length * smear / (1 - smear) with the brush
    const smear = s.smear ?? (!knife && (s.blade ?? 0) > 0 ? 0.3 : knife ? 0.6 : s.blend ? 0.6 : 0.22 + 0.25 * thin)
    const progs = this.progs
    let dx = 1, dy = 0, bx0 = W, by0 = H, bx1 = 0, by1 = 0
    const crust = s.crust ?? 0
    const blade = s.blade ?? 0
    const bladeTilt = blade > 0 ? (R() < 0.5 ? -1 : 1) * (0.35 + 0.4 * R()) : 0   // (no draws from the stroke's random numbers unless it is a blade: older strokes must come out as before)
    // a blade's edge is not ruled: its sides come away from the paint and back, each in its own slow wave
    const edgeSeed = blade > 0 ? R() * 100 : 0
    const wave = (t: number): number => { const i = Math.floor(t), fr = t - i, h = (k: number): number => { const x = Math.sin(k * 127.1 + edgeSeed) * 43758.5453; return x - Math.floor(x) }; return h(i) + (h(i + 1) - h(i)) * fr * fr * (3 - 2 * fr) }
    // where in the sample of real paint this stroke takes its surface from, turned so the sample's brushwork runs along the stroke
    const kSeed = s.seed ?? 1, kAu = 0.15 + 0.7 * ((kSeed * 0.618) % 1), kAv = 0.15 + 0.7 * ((kSeed * 0.381) % 1)
    let kAng = Math.atan2(path[path.length - 1][1] - path[0][1], path[path.length - 1][0] - path[0][0])
    if (this.surfFlow) { const m = Math.round(Math.sqrt(this.surfFlow.length)); kAng = this.surfFlow[Math.min(m - 1, Math.floor(kAv * m)) * m + Math.min(m - 1, Math.floor(kAu * m))] - kAng }
    // crustOn: a second trip along the same path once the paint has settled, marking it with the hairs' fine ridges and nothing else
    const pass = (crustOn: boolean): void => {
    dx = 1; dy = 0
    for (let i = 1; i < path.length; i++) {
      const [x, y, pr, turnDeg] = path[i]
      const [px, py] = path[i - 1]
      const ddx = x - px, ddy = y - py, len = Math.hypot(ddx, ddy) || 1
      dx = dx * 0.6 + (ddx / len) * 0.4
      dy = dy * 0.6 + (ddy / len) * 0.4
      const dl = Math.hypot(dx, dy) || 1
      dx /= dl
      dy /= dl
      // the row of bristles: square across the stroke, or turned toward its edge (a flat on its edge paints a line)
      const turn = (knife ? 0 : turnDeg) * Math.PI / 180
      const nx = -dy * Math.cos(turn) + dx * Math.sin(turn), ny = dx * Math.cos(turn) + dy * Math.sin(turn)
      const f = i / (path.length - 1)
      const waver = 1 + wob * (Math.sin(2 * Math.PI * (f * f1 + ph1)) + 0.6 * Math.sin(2 * Math.PI * (f * f2 + ph2)))
      const press = Math.min(1.1, pr * firm * waver * Math.min(1, f / attack) ** 0.6 * (1 - 0.95 * Math.max(0, (f - 1 + release) / release) ** fall))
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
      for (let b = 0; b < n; b++) {
        const br = bristles[b]
        // bristles wander a little, each its own way, so the streaks aren't ruled lines
        const cl = br.clump
        if (!knife && cl.t !== i) {
          cl.t = i
          cl.wv = cl.wv * 0.92 + this.gauss() * 0.06
          cl.wander = Math.max(-1.2, Math.min(1.2, cl.wander * 0.985 + cl.wv))
        }
        if (!knife) {
          br.wv = br.wv * 0.9 + this.gauss() * 0.03 * (1.2 - br.stiff)
          br.wander = Math.max(-0.5, Math.min(0.5, br.wander * 0.98 + br.wv))
        }
        // pressing harder splays a round brush; a flat or filbert hardly, a blade not at all
        const spread = halfW * (knife ? 1 : tool === 'flat' ? 0.97 + 0.08 * press : tool === 'filbert' ? 0.85 + 0.25 * press : 0.75 + 0.45 * press)
        const across = br.u * spread + (br.wander + cl.wander * 2) * (halfW / n) * 3
        // how far back along the stroke a bristle lies on the canvas; a blade lies flat, as long as it's pressed
        const lag = knife ? halfW * (0.4 + 0.8 * press) : halfW * (0.25 + 0.6 * press) * (1 + br.lagJ) * (1.1 - br.stiff * 0.3)
        const tx = x + nx * across - dx * lag * 0.15, ty = y + ny * across - dy * lag * 0.15
        // long bristles touch first and lift last; a blade touches all at once
        // (the shorter outer bristles only reach the canvas once the brush is pressed down, so a round or filbert's strokes
        // start and end rounded and tapered as it lands and lifts; a flat's bristles are all long, so its ends are square)
        const touch = knife ? Math.max(0, Math.min(1, (press - (1 - br.len) * 1.6 - 0.05) / 0.12)) : Math.max(0, Math.min(1, (press - (1 - br.len) * 1.3 - 0.05) / 0.22))
        const touchB = blade > 0 && Math.abs(br.u) > 1 - 0.32 * wave((i * 0.7) / (9 * this.fine) + (br.u > 0 ? 50 : 0)) - 0.04 * wave((i * 0.7) / (2.5 * this.fine) + (br.u > 0 ? 150 : 90)) ? 0 : blade > 0 ? touch * (1 - 0.85 * Math.max(0, Math.min(1, (Math.abs(br.u) - 0.62) / 0.38)) ** 1.5) : touch
        const lc = Math.max(1, lag * touchB)
        inst.set([tx, ty, dx, dy, r * br.rad, lc, touchB, b], b * 8)
        tips.set([tx, ty, touchB, 1], b * 4)
        if (touchB > 0) {
          x0 = Math.min(x0, tx)
          y0 = Math.min(y0, ty)
          x1 = Math.max(x1, tx)
          y1 = Math.max(y1, ty)
        }
      }
      if (x1 < x0) continue
      const pad = halfW * 1.2 + 6
      const sx0 = Math.max(0, Math.floor(Math.min(x0, x0 - dx * halfW) - pad)), sy0 = Math.max(0, Math.floor(Math.min(y0, y0 - dy * halfW) - pad))
      const sx1 = Math.min(W, Math.ceil(Math.max(x1, x1 - dx * halfW) + pad)), sy1 = Math.min(H, Math.ceil(Math.max(y1, y1 - dy * halfW) + pad))
      if (sx1 <= sx0 || sy1 <= sy0) continue
      // 1) contact: every touching bristle's capsule, with the paint it carries
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Cfbo)
      gl.viewport(0, 0, W, H)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(sx0, sy0, sx1 - sx0, sy1 - sy0)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(progs.bristle.p)
      gl.uniform2f(progs.bristle.u.uSize, W, H)
      gl.uniform1f(progs.bristle.u.uMixSeed, mixSeed)
      gl.uniform1f(progs.bristle.u.uHairGroup, (2.2 * this.fine * n) / Math.max(width, 1))
      gl.uniform1f(progs.bristle.u.uHairN, n)
      this.bind(progs.bristle, 0, 'uB', this.B[this.bcur])
      gl.bindVertexArray(this.bristleVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst.subarray(0, n * 8))
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n)
      gl.disable(gl.BLEND)
      gl.bindVertexArray(this.quad)
      if (!crustOn) {
      // 2) the bristles give and take (reads the canvas before this step)
      gl.disable(gl.SCISSOR_TEST)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Bfbo[1 - this.bcur])
      gl.viewport(0, 0, MAXB, 1)
      gl.useProgram(progs.brush.p)
      this.bind(progs.brush, 0, 'uB', this.B[this.bcur])
      this.bind(progs.brush, 1, 'uP', this.P[this.cur])
      gl.uniform4fv(progs.brush.u.uTip, tips)
      gl.uniform1f(progs.brush.u.uDep, dep * (s.spend ?? (knife ? 0.025 : 0.05)))
      gl.uniform1f(progs.brush.u.uPick, pick)
      gl.uniform1f(progs.brush.u.uDirty, s.dirty ?? 0.03)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      // 3) the brush drags the wet paint under it along
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
      gl.viewport(0, 0, W, H)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(sx0, sy0, sx1 - sx0, sy1 - sy0)
      if (smear > 0 && !crustOn) {
        const sp = blade > 0 ? progs.smearBlade : progs.smear
        gl.useProgram(sp.p)
        this.bind(sp, 0, 'uP', this.P[this.cur])
        this.bind(sp, 1, 'uC0', this.C0)
        gl.uniform2f(sp.u.uDir, dx, dy)
        gl.uniform1f(sp.u.uSmear, smear * Math.min(1, press * 1.2))
        gl.uniform1f(sp.u.uStep, 0.7)
        gl.uniform1f(sp.u.uSoften, s.blend ? 1 : 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        this.copyBack(sx0, sy0, sx1, sy1)
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
      }
      // 4) the canvas: shoved, given to, taken from
      const cp = blade > 0 ? progs.canvasBlade : progs.canvas
      gl.useProgram(cp.p)
      this.bind(cp, 0, 'uP', this.P[this.cur])
      this.bind(cp, 1, 'uC0', this.C0)
      this.bind(cp, 2, 'uC1', this.C1)
      this.bind(cp, 3, 'uG', this.G)
      gl.uniform2f(cp.u.uDir, dx, dy)
      gl.uniform1f(cp.u.uFloor, floor * (1.2 - press))
      gl.uniform1f(cp.u.uPush, crustOn ? 0 : push)
      gl.uniform1f(cp.u.uDep, crustOn ? 0 : dep)
      gl.uniform1f(cp.u.uPick, crustOn ? 0 : pick)
      gl.uniform1f(cp.u.uFilm, s.film ?? (knife ? 0.12 : 0.07 + 0.2 * thin))
      gl.uniform1f(cp.u.uFwd, s.fwd ?? 0.15)
      gl.uniform1f(cp.u.uSeed, mixSeed)
      gl.uniform1f(cp.u.uDepth, 0.2 + 0.4 * body)
      gl.uniform1f(cp.u.uCrust, crustOn ? crust : 0)
      gl.uniform1f(cp.u.uBlade, blade)
      gl.uniform1f(cp.u.uTilt, bladeTilt)
      gl.uniform2f(cp.u.uAtB, x, y); gl.uniform1f(cp.u.uHalfB, halfW); gl.uniform1f(cp.u.uLay, knife ? 0 : 1)
      gl.uniform1f(cp.u.uSkip, (s.skip ?? 0) * Math.max(0, Math.min(1, 1.6 - 1.5 * press)))
      gl.uniform1f(cp.u.uPx, this.fine)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      this.copyBack(sx0, sy0, sx1, sy1)
      if (blade > 0) {
        if (!this.M) { this.M = this.tex(W, H, gl.R8, gl.RED, gl.UNSIGNED_BYTE); this.Mfbo = this.fbo(this.M) }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Mfbo)
        gl.useProgram(progs.mark.p)
        this.bind(progs.mark, 0, 'uC0', this.C0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      if (this.Shfbo && !crustOn) {
        // with a sample of real paint loaded: the tool leaves its light and shade where it touches (none of it without surface)
        const kp = progs.kshade
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Shfbo)
        gl.useProgram(kp.p)
        this.bind(kp, 0, 'uC0', this.C0)
        this.bind(kp, 1, 'uSurf', this.Surf ?? this.G)
        gl.uniform2f(kp.u.uSurfAt, kAu, kAv); gl.uniform2f(kp.u.uSurfRot, Math.cos(kAng), Math.sin(kAng)); gl.uniform2f(kp.u.uOrigin, path[0][0], path[0][1])
        gl.uniform1f(kp.u.uSurfScale, this.surfPerPx / this.surfSize); gl.uniform1f(kp.u.uSurface, this.Surf && blade <= 0 ? s.surface ?? 0 : 0); gl.uniform1f(kp.u.uPx, this.fine)
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.disable(gl.BLEND)
      }
      gl.disable(gl.SCISSOR_TEST)
      if (!crustOn) this.bcur = 1 - this.bcur
      bx0 = Math.min(bx0, sx0)
      by0 = Math.min(by0, sy0)
      bx1 = Math.max(bx1, sx1)
      by1 = Math.max(by1, sy1)
    }
    }
    pass(false)
    // thin and medium paint flows level once the brush has gone (its combing stays soft); thick paint keeps its ridges;
    // a knife leaves a flat, smooth slab
    // a blending brush flattens the paint it works, so the edges of the strokes under it don't stand up as rims
    const level = s.blend ? 0.9 : blade > 0 ? 0 : knife ? 0.6 : body >= 1 ? 0.35 : Math.min(0.9, 0.45 + 0.8 * thin)
    this.settle(bx0, by0, bx1, by1, s.level ?? level, s.settle ?? (s.blend ? 10 : blade > 0 ? 0 : knife ? 6 : body >= 1 ? 2 : Math.round(3 + 14 * thin)))
    if (blade > 0 && bx1 > bx0) {
      // what the blade piled at its sides and where it lifted slumps into ridges
      const pad = Math.ceil(12 * this.fine), x0 = Math.max(0, bx0 - pad), y0 = Math.max(0, by0 - pad), x1 = Math.min(W, bx1 + pad), y1 = Math.min(H, by1 + pad), sp = progs.slump
      for (let k = 0; k < Math.round(26 * this.fine); k++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
        gl.viewport(0, 0, W, H)
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(x0, y0, x1 - x0, y1 - y0)
        gl.useProgram(sp.p)
        this.bind(sp, 0, 'uP', this.P[this.cur])
        this.bind(sp, 1, 'uM', this.M)
        gl.uniform1f(sp.u.uReach, 4 * this.fine)
        gl.uniform1f(sp.u.uTalus, (s.talus ?? 0.2) / this.fine)
        gl.bindVertexArray(this.quad)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        this.copyBack(x0, y0, x1, y1)
        gl.disable(gl.SCISSOR_TEST)
      }
    }
    if (blade > 0 && this.Mfbo && bx1 > bx0) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.Mfbo); gl.enable(gl.SCISSOR_TEST); gl.scissor(bx0, by0, bx1 - bx0, by1 - by0); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.SCISSOR_TEST) }
    if (crust > 0) pass(true)
    // what's left in the brush stays in it for its next stroke
    const left = new Float32Array(MAXB * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.Bfbo[this.bcur])
    gl.readPixels(0, 0, MAXB, 1, gl.RGBA, gl.FLOAT, left)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.brushes.set(key, { n, data: left.slice(0, n * 4) })
  }

  // keep both copies of the canvas the same outside a step's area: copy the changed area back
  private copyBack(x0: number, y0: number, x1: number, y1: number): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.Pfbo[1 - this.cur])
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.Pfbo[this.cur])
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
  }

  // the brush carries the wet paint under and ahead of it forward, and shoves it out at its sides
  private push(x: number, y: number, dx: number, dy: number, half: number, step: number, k: number, seed: number): void {
    if (k <= 0 || step <= 0) return
    const gl = this.gl, pp = this.progs.push, R = half * 1.6 + step + 2
    const x0 = Math.max(0, Math.floor(x - R)), y0 = Math.max(0, Math.floor(y - R)), x1 = Math.min(this.W, Math.ceil(x + R)), y1 = Math.min(this.H, Math.ceil(y + R))
    if (x1 <= x0 || y1 <= y0) return
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
    gl.viewport(0, 0, this.W, this.H)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(x0, y0, x1 - x0, y1 - y0)
    gl.useProgram(pp.p)
    this.bind(pp, 0, 'uP', this.P[this.cur])
    gl.uniform2f(pp.u.uAt, x, y)
    gl.uniform2f(pp.u.uDirP, dx, dy)
    gl.uniform1f(pp.u.uHalfP, half)
    gl.uniform1f(pp.u.uStep, step)
    gl.uniform1f(pp.u.uK, k)
    gl.uniform1f(pp.u.uSeed, seed)
    gl.bindVertexArray(this.quad)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    this.copyBack(x0, y0, x1, y1)
    gl.disable(gl.SCISSOR_TEST)
  }

  // wet paint slumps a little once the brush has gone: its height evens out, thin paint most
  private settle(x0: number, y0: number, x1: number, y1: number, amount: number, iters: number): void {
    if (x1 <= x0 || y1 <= y0) return
    const gl = this.gl
    const lp = this.progs.level
    for (let k = 0; k < iters; k++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
      gl.viewport(0, 0, this.W, this.H)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(x0, y0, x1 - x0, y1 - y0)
      gl.useProgram(lp.p)
      this.bind(lp, 0, 'uP', this.P[this.cur])
      gl.uniform1f(lp.u.uLevel, amount)
      gl.bindVertexArray(this.quad)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      this.copyBack(x0, y0, x1, y1)
      gl.disable(gl.SCISSOR_TEST)
    }
  }

  /** The picture: sRGB pixels, rows from the top, opaque. */
  render(ground: string, relief = 2.6, sheen = 0.14, cast = 0, cavity = 0, tint = 0, glint = 0, tooth = 0, ridgeLit = 0, thick = 0, crumb = 0, crumbDir = 0): Uint8ClampedArray {
    const gl = this.gl
    const { W, H } = this
    const lit = this.tex(W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), lf = this.fbo(lit)
    const w = W / this.fine, h = H / this.fine
    const rp = tooth > 0 || crumb > 0 ? this.progs.renderTooth : this.progs.render
    gl.useProgram(rp.p)
    gl.viewport(0, 0, W, H)
    this.bind(rp, 0, 'uP', this.P[this.cur])
    this.bind(rp, 1, 'uG', this.G)
    this.bind(rp, 2, 'uGroundTex', this.groundTex ?? this.G)
    this.bind(rp, 4, 'uShade', this.Sh ?? this.G)
    gl.uniform1f(rp.u.uShadeOn, this.Sh ? 1 : 0)
    gl.uniform1f(rp.u.uUseTex, this.groundTex ? 1 : 0)
    gl.uniform3fv(rp.u.uGround, hexLin(ground))
    gl.uniform1f(rp.u.uRelief, relief)
    gl.uniform1f(rp.u.uSheen, sheen)
    gl.uniform1f(rp.u.uCast, cast)
    gl.uniform1f(rp.u.uCavity, cavity)
    gl.uniform1f(rp.u.uTint, tint)
    gl.uniform1f(rp.u.uGlint, glint)
    gl.uniform1f(rp.u.uRidgeLit, ridgeLit)
    gl.uniform1f(rp.u.uThick, thick)
    if (tooth > 0 || crumb > 0) { gl.uniform1f(rp.u.uTooth, tooth); gl.uniform1f(rp.u.uCrumb, crumb); gl.uniform1f(rp.u.uCrumbDir, crumbDir) }
    gl.uniform1f(rp.u.uPx, this.fine)
    gl.bindVertexArray(this.quad)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const t = this.tex(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), f = this.fbo(t)
    const sp = this.progs.shrink
    gl.useProgram(sp.p)
    gl.viewport(0, 0, w, h)
    this.bind(sp, 0, 'uT', lit)
    gl.uniform1i(sp.u.uN, this.fine)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.deleteFramebuffer(lf)
    gl.deleteTexture(lit)
    const px = new Uint8ClampedArray(w * h * 4)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(f)
    gl.deleteTexture(t)
    return px
  }
}

function lerp(a: Pt, b: Pt, t: number): Pt {
  return a.map((v, i) => v + (b[i] - v) * t)
}
/** A smooth path through the points (Catmull-Rom), resampled every `step` pixels. */
function catmull(pts: Pt[], step: number): Pt[] {
  if (pts.length < 2) return pts
  const P = pts.length === 2 ? [pts[0], lerp(pts[0], pts[1], 1 / 3), lerp(pts[0], pts[1], 2 / 3), pts[1]] : pts
  const ext = [P[0].map((v, i) => 2 * v - P[1][i]), ...P, P[P.length - 1].map((v, i) => 2 * v - P[P.length - 2][i])]
  const dense: Pt[] = []
  for (let i = 1; i < ext.length - 2; i++) {
    const [p0, p1, p2, p3] = [ext[i - 1], ext[i], ext[i + 1], ext[i + 2]]
    const m = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.4))
    for (let k = 0; k < m; k++) {
      const t = k / m, t2 = t * t, t3 = t2 * t
      dense.push(p1.map((_, j) => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)))
    }
  }
  dense.push(P[P.length - 1])
  const out = [dense[0]]
  let acc = 0
  for (let i = 1; i < dense.length; i++) {
    acc += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1])
    if (acc >= step) {
      out.push(dense[i])
      acc = 0
    }
  }
  return out
}
