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
import type { PaintStroke, PaintTool } from '../../../../shared/design/paint'
import { FS_BRISTLE, FS_BRUSH, FS_CANVAS, FS_LEVEL, FS_RENDER, FS_SMEAR, VS_BRISTLE, VS_QUAD } from './shaders'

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
  const R = Math.min(0.996, Math.max(0.03, r))
  return ((1 - R) * (1 - R)) / (2 * R)
}
const refl = (k: number): number => 1 + k - Math.sqrt(k * k + 2 * k)
/** paints mixed as pigments: a and b in amounts wa and wb */
const kmMix = (a: number[], wa: number, b: number[], wb: number): number[] =>
  wa + wb <= 1e-6 ? a : a.map((v, i) => refl((wa * ks(v) + wb * ks(b[i])) / (wa + wb)))
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
/** which of the painter's brushes paints a stroke: one per tool and size */
const brushKey = (s: PaintStroke): string => `${s.tool ?? 'round'}:${Math.round(Math.log2(Math.max(2, s.width)) * 3)}`

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
export const hexLin = (h: string): number[] => [1, 3, 5].map(i => toLinear(parseInt(h.slice(i, i + 2), 16) / 255))
export const srgbLin = toLinear

export class PaintEngine {
  readonly gl: WebGL2RenderingContext
  private progs: Record<'bristle' | 'canvas' | 'brush' | 'render' | 'level' | 'smear', Prog>
  private quad: WebGLVertexArrayObject
  private bristleVao: WebGLVertexArrayObject
  private instBuf: WebGLBuffer
  W = 0
  H = 0
  seed = 0
  private P: WebGLTexture[] = []
  private Pfbo: WebGLFramebuffer[] = []
  private C0: WebGLTexture | null = null
  private C1: WebGLTexture | null = null
  private Cfbo: WebGLFramebuffer | null = null
  private B: WebGLTexture[] = []
  private Bfbo: WebGLFramebuffer[] = []
  private G: WebGLTexture | null = null
  private groundTex: WebGLTexture | null = null
  private cur = 0
  private bcur = 0
  private rand: () => number = rng(1)
  /** the painter's brushes and the paint left in each */
  private brushes = new Map<string, BrushPaint>()

  constructor() {
    const el = document.createElement('canvas')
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
    gl.bindVertexArray(null)
    this.progs = {
      bristle: this.compile(VS_BRISTLE, FS_BRISTLE), canvas: this.compile(VS_QUAD, FS_CANVAS), brush: this.compile(VS_QUAD, FS_BRUSH),
      render: this.compile(VS_QUAD, FS_RENDER), level: this.compile(VS_QUAD, FS_LEVEL), smear: this.compile(VS_QUAD, FS_SMEAR)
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

  private free(): void {
    const gl = this.gl
    for (const t of [...this.P, ...this.B, this.C0, this.C1, this.G, this.groundTex]) if (t) gl.deleteTexture(t)
    for (const f of [...this.Pfbo, ...this.Bfbo, this.Cfbo]) if (f) gl.deleteFramebuffer(f)
    this.P = []
    this.B = []
    this.Pfbo = []
    this.Bfbo = []
    this.C0 = this.C1 = this.Cfbo = this.G = this.groundTex = null
  }

  /** Sizes the canvas (bare, no paint) for a layer of w by h pixels; its weave comes from seed. */
  setup(w: number, h: number, seed: number): void {
    const gl = this.gl
    this.free()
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
    // canvas weave: over-and-under threads with slubs, 0..1
    const n1 = this.smoothNoise(w, h, 1.6), n2 = this.smoothNoise(w, h, 9), n3 = this.smoothNoise(w, h, 40)
    const g = new Float32Array(w * h)
    const period = 3.2
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        const xw = x + (n3[i] - 0.5) * 3, yw = y + (n2[i] - 0.5) * 1.5
        const warp = Math.sin((xw / period) * Math.PI) ** 2, weft = Math.sin((yw / period) * Math.PI) ** 2
        const over = (Math.floor(xw / period) + Math.floor(yw / period)) & 1
        g[i] = Math.min(1, 0.55 * (over ? warp : weft) + 0.25 * n1[i] + 0.2 * n2[i])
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
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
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
    const floor = s.floor ?? (knife ? 0.1 : 0.35 / Math.max(body, 0.3))
    // a brush in thin paint hardly shoves it into ridges (they read as outlines); thick paint and knives do
    const push = s.push ?? (knife ? 0.08 : Math.min(0.3, 0.18 * Math.min(body, 1.5) ** 1.6))
    const dep = (s.dep ?? (knife ? 0.12 : 0.06)) * (0.45 + 0.55 * Math.min(body, 1.6))
    const pick = s.pick ?? (s.blend ? 0.006 : 0.02)
    const mixSeed = R() * 100
    // how far it drags: a parcel of paint travels about contact length * smear / (1 - smear) with the brush
    const smear = s.smear ?? (knife ? 0.6 : s.blend ? 0.6 : 0.22 + 0.25 * thin)
    const progs = this.progs
    let dx = 1, dy = 0, bx0 = W, by0 = H, bx1 = 0, by1 = 0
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
        const lc = Math.max(1, lag * touch)
        inst.set([tx, ty, dx, dy, r * br.rad, lc, touch, b], b * 8)
        tips.set([tx, ty, touch, 1], b * 4)
        if (touch > 0) {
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
      this.bind(progs.bristle, 0, 'uB', this.B[this.bcur])
      gl.bindVertexArray(this.bristleVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst.subarray(0, n * 8))
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n)
      gl.disable(gl.BLEND)
      gl.bindVertexArray(this.quad)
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
      // 3) the brush drags the wet paint under it along
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.Pfbo[1 - this.cur])
      gl.viewport(0, 0, W, H)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(sx0, sy0, sx1 - sx0, sy1 - sy0)
      if (smear > 0) {
        const sp = progs.smear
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
      const cp = progs.canvas
      gl.useProgram(cp.p)
      this.bind(cp, 0, 'uP', this.P[this.cur])
      this.bind(cp, 1, 'uC0', this.C0)
      this.bind(cp, 2, 'uC1', this.C1)
      this.bind(cp, 3, 'uG', this.G)
      gl.uniform2f(cp.u.uDir, dx, dy)
      gl.uniform1f(cp.u.uFloor, floor * (1.2 - press))
      gl.uniform1f(cp.u.uPush, push)
      gl.uniform1f(cp.u.uDep, dep)
      gl.uniform1f(cp.u.uPick, pick)
      gl.uniform1f(cp.u.uFilm, s.film ?? (knife ? 0.12 : 0.07 + 0.2 * thin))
      gl.uniform1f(cp.u.uFwd, s.fwd ?? 0.15)
      gl.uniform1f(cp.u.uSeed, mixSeed)
      gl.uniform1f(cp.u.uDepth, 0.2 + 0.4 * body)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      this.copyBack(sx0, sy0, sx1, sy1)
      gl.disable(gl.SCISSOR_TEST)
      this.bcur = 1 - this.bcur
      bx0 = Math.min(bx0, sx0)
      by0 = Math.min(by0, sy0)
      bx1 = Math.max(bx1, sx1)
      by1 = Math.max(by1, sy1)
    }
    // thin and medium paint flows level once the brush has gone (its combing stays soft); thick paint keeps its ridges;
    // a knife leaves a flat, smooth slab
    // a blending brush flattens the paint it works, so the edges of the strokes under it don't stand up as rims
    const level = s.blend ? 0.9 : knife ? 0.6 : body >= 1 ? 0.35 : Math.min(0.9, 0.45 + 0.8 * thin)
    this.settle(bx0, by0, bx1, by1, s.level ?? level, s.settle ?? (s.blend ? 10 : knife ? 6 : body >= 1 ? 2 : Math.round(3 + 14 * thin)))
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
  render(ground: string, relief = 2.6, sheen = 0.14): Uint8ClampedArray {
    const gl = this.gl
    const { W, H } = this
    const t = this.tex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
    const f = this.fbo(t)
    const rp = this.progs.render
    gl.useProgram(rp.p)
    gl.viewport(0, 0, W, H)
    this.bind(rp, 0, 'uP', this.P[this.cur])
    this.bind(rp, 1, 'uG', this.G)
    this.bind(rp, 2, 'uGroundTex', this.groundTex ?? this.G)
    gl.uniform1f(rp.u.uUseTex, this.groundTex ? 1 : 0)
    gl.uniform3fv(rp.u.uGround, hexLin(ground))
    gl.uniform1f(rp.u.uRelief, relief)
    gl.uniform1f(rp.u.uSheen, sheen)
    gl.bindVertexArray(this.quad)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const px = new Uint8ClampedArray(W * H * 4)
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px)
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
