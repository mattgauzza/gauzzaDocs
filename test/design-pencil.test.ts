import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitStroke, pressureAlong, simplifyPoints } from '../src/shared/design/fit'
import { parsePath, pathMeasure, type PathPoint } from '../src/shared/design/path'

test('a semicircle fits in at most four cubics within the sampling error', () => {
  const pts = Array.from({ length: 50 }, (_, i) => {
    const angle = Math.PI * i / 49
    return { x: 100 * Math.cos(angle), y: 100 * Math.sin(angle) }
  })
  const fit = fitStroke(pts, 1)
  assert.ok(fit)
  const [move, ...curves] = parsePath(fit.d)
  assert.equal(move.c, 'M')
  assert.ok(curves.length > 0 && curves.length <= 4)
  assert.ok(curves.every(curve => curve.c === 'C'))
  const path = pathMeasure(fit.d)
  assert.ok(path)
  assert.equal(fit.length, path.length)
  for (let i = 0; i < 100; i++) {
    const point: PathPoint = path.at(path.length * i / 99)
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 100) <= 1.5)
  }
})

test('a straight run fits in one segment with the original endpoints', () => {
  const pts = Array.from({ length: 20 }, (_, i) => ({ x: i * 2 - 3.25, y: i + 1.17 }))
  const fit = fitStroke(pts, 1)
  assert.ok(fit)
  const [move, ...segments] = parsePath(fit.d)
  assert.equal(segments.length, 1)
  assert.deepEqual(move.v, [-3.25, 1.17])
  assert.deepEqual(segments[0].v.slice(-2), [34.75, 20.17])
})

test('perpendicular runs keep their V tip even when smoothing could round it', () => {
  const pts = [{ x: -10, y: 10 }, { x: -1, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 1 }, { x: 10, y: 10 }]
  const fit = fitStroke(pts, 4)
  assert.ok(fit)
  const [, ...segments] = parsePath(fit.d)
  assert.ok(segments.some(segment => {
    const [x, y] = segment.v.slice(-2)
    return Math.hypot(x, y) <= 1
  }))
})

test('a stroke needs at least two points and enough length', () => {
  assert.equal(fitStroke([{ x: 1, y: 0 }], 1), null)
  assert.equal(fitStroke([{ x: 0, y: 0 }, { x: 0.5, y: 0 }], 1), null)
  assert.equal(fitStroke([{ x: 2, y: 2 }, { x: 2, y: 2 }], 0), null)
})

test('a stroke can return to its starting point despite repeated coordinates', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 0 }]
  const fit = fitStroke(pts, 1)
  assert.ok(fit)
  const segments = parsePath(fit.d)
  assert.ok(segments.some(segment => segment.v.slice(-2).join(',') === '4,0'))
  assert.deepEqual(segments.at(-1)?.v.slice(-2), [0, 0])
  assert.equal(fit.length, 8)
})

test('pressure is linearly sampled along the stroke', () => {
  assert.deepEqual(pressureAlong([{ x: 0, y: 0, p: 0 }, { x: 1, y: 0, p: 1 }, { x: 2, y: 0, p: 0 }], 5),
    [0, 0.5, 1, 0.5, 0])
  assert.deepEqual(pressureAlong([{ x: 0, y: 0, p: 0 }, { x: 1, y: 0, p: 1 }, { x: 3, y: 0, p: 0 }], 5),
    [0, 0.75, 0.75, 0.38, 0])
  assert.equal(pressureAlong([{ x: 1, y: 0 }], 5), null)
})

test('simplifying uses the last retained point and preserves the final pressure', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 0, p: 0.5 }, { x: 1, y: 0, p: 1 }]
  assert.deepEqual(simplifyPoints(pts, 1), [pts[0], pts[2], pts[3]])
})

test('a long uneven coil stays compact when worst-error splits are unbalanced', () => {
  const pts = Array.from({ length: 10000 }, (_, i) => {
    const angle = Math.PI * 24 * (i / 9999) ** 2
    const radius = 20 + i / 100
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) }
  })
  const fit = fitStroke(pts, 0.25)
  assert.ok(fit)
  const [, ...curves] = parsePath(fit.d)
  assert.ok(curves.length <= 256, `too many curves: ${curves.length}`)
})

function assertNearSampledStroke(pts: { x: number; y: number }[], d: string, maxDistance: number): void {
  const measured = pathMeasure(d)
  assert.ok(measured)
  for (let i = 0; i <= 100; i++) {
    const point: PathPoint = measured.at(measured.length * i / 100)
    const nearSampledStroke = pts.slice(1).some((b, j) => {
      const a = pts[j], dx = b.x - a.x, dy = b.y - a.y
      const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)))
      return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t)) <= maxDistance
    })
    assert.ok(nearSampledStroke, `fitted point strays from the input: ${point.x}, ${point.y}`)
  }
}

test('uneven spacing cannot send a fitted curve far outside the sampled stroke', () => {
  const pts = [
    [0, 0],
    [-2.171299184131371, 25.488761120772825],
    [-0.6501240241394504, 27.804342265341784],
    [-3.486435752197018, 40.97125736477664],
    [-0.26776022750781037, 59.48121928177225],
    [1.0506528435189515, 66.39025041839216],
    [4.093547054494793, 69.78930230859497],
    [28.001397069252004, 78.7275930948993],
    [42.17075908165278, 71.52632144825718]
  ].map(([x, y]) => ({ x, y }))
  const fitted = fitStroke(pts, 1)
  assert.ok(fitted)
  assertNearSampledStroke(pts, fitted.d, 4)
})

test('a nearly straight five-point stroke fits without retracing its length', () => {
  const pts = [[0, 0], [-2, 25], [-1, 28], [-3, 41], [0, 59]].map(([x, y]) => ({ x, y }))
  const fitted = fitStroke(pts, 1)
  assert.ok(fitted)
  assert.ok(fitted.length <= 62, `fitted length is ${fitted.length} for a sampled length of about 60`)
})

test('a fit must stay near the stroke between its samples', () => {
  const pts = [[0, 0], [8, -1], [31, 6], [33, 5], [34, 5], [57, 14], [58, 16]].map(([x, y]) => ({ x, y }))
  const fitted = fitStroke(pts, 1)
  assert.ok(fitted)
  assertNearSampledStroke(pts, fitted.d, 2)
})
