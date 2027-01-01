import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_DRAWING_CHARS,
  MAX_STROKES,
  settleStroke,
  shareStrokes,
  validateStrokes,
  type DrawingStroke,
} from '../packages/shared/strokes.ts'

const line = (length: number, step = 1): DrawingStroke => ({
  tool: 'pen',
  width: 10,
  color: '#111827',
  points: Array.from({ length }, (_, i) => ({ x: (i * step) % 512 + 0.4, y: 100.6 })),
})

test('sharing rounds points, drops needless ones and keeps corners, both ends and single dots', () => {
  const corner = { ...line(0), points: [...line(6).points, { x: 5.42, y: 90 }] }
  const still = { ...line(0), points: [{ x: 7, y: 8 }, { x: 7.01, y: 8 }] }
  const [stroke, bent, dot, held] = shareStrokes([line(6), corner, line(1), still])
  assert.deepEqual(stroke.points, [0.4, 100.6, 5.4, 100.6])
  assert.deepEqual(bent.points, [0.4, 100.6, 5.4, 100.6, 5.4, 90])
  assert.deepEqual(dot.points, [0.4, 100.6])
  assert.deepEqual(held.points, [7, 8], 'a press that barely moved is a dot, or nothing would be painted')
})

/** A hand-drawn ring: a slightly wobbly circle, as the pointer reports it. */
const ring = (n: number, radius = 40): DrawingStroke => ({
  ...line(0),
  points: Array.from({ length: 61 }, (_, i) => {
    const angle = (i / 60) * Math.PI * 2
    const r = radius + Math.sin(i * 1.7 + n)
    return { x: 60 + ((n * 83) % 390) + Math.cos(angle) * r, y: 60 + ((n * 47) % 390) + Math.sin(angle) * r }
  }),
})
const fill: DrawingStroke = { ...line(0), tool: 'fill', color: '#ef130b', points: [{ x: 60, y: 60 }] }

/** Draws these one after the other, the way the board stores them. */
const draw = (strokes: DrawingStroke[]) =>
  strokes.reduce<DrawingStroke[]>((drawn, stroke) => [...drawn, settleStroke(stroke, drawn)], [])

test('others get exactly the lines and fills the artist sees, even in a busy drawing', () => {
  const drawn = draw(Array.from({ length: 25 }, (_, n) => [ring(n), fill]).flat())
  const shared = shareStrokes(drawn)
  assert.deepEqual(shared.map(s => s.points), drawn.map(s => s.points.flatMap(({ x, y }) => [x, y])))
  assert.equal(shared.filter(s => s.tool === 'fill').length, 25)
  assert.equal(validateStrokes(shared).ok, true)
})

test('a drawing too big to send whole goes without fills, which could pour through a missing line', () => {
  const many = shareStrokes(draw([...Array.from({ length: MAX_STROKES }, () => line(4)), fill]))
  assert.equal(many.length, MAX_STROKES)
  const detailed = shareStrokes(draw([...Array.from({ length: 60 }, (_, n) => ring(n, 50)), fill]))
  assert.equal(detailed.length, 60)
  for (const shared of [many, detailed]) {
    assert.ok(shared.every(stroke => stroke.tool === 'pen'))
    assert.equal(validateStrokes(shared).ok, true)
  }
})

test('even a frantic drawing fits in one message and passes validation', () => {
  const scribble = (n: number): DrawingStroke => ({
    ...line(0),
    points: Array.from({ length: 2_000 }, (_, i) => ({ x: (i * 197 + n) % 512, y: (i * 311) % 512 })),
  })
  const shared = shareStrokes(Array.from({ length: MAX_STROKES + 30 }, (_, n) => scribble(n)))
  assert.equal(shared.length, MAX_STROKES)
  assert.ok(JSON.stringify(shared).length <= MAX_DRAWING_CHARS)
  assert.equal(validateStrokes(shared).ok, true)
})

test('validation refuses anything that is not a plain, bounded drawing', () => {
  const good = shareStrokes([line(3)])[0]
  assert.equal(validateStrokes([]).ok, true)
  assert.equal(validateStrokes([{ ...good, points: [-40, 600.5] }]).ok, true)
  const bucket = { ...good, tool: 'fill' }
  for (const points of [[0, 0], [511, 511]]) assert.equal(validateStrokes([{ ...bucket, points }]).ok, true)
  for (const bad of [
    null,
    { 0: good, length: 1 },
    [null],
    [{ ...good, image: 'data:image/png;base64,AAAA' }],
    [{ ...good, tool: 'spray' }],
    [{ ...good, width: 400 }],
    [{ ...good, width: Number.NaN }],
    [{ ...good, color: 'url(https://example.com)' }],
    [{ ...good, points: [] }],
    [{ ...good, points: [1, 2, 3] }],
    [{ ...good, points: [1.55, 2] }],
    [{ ...good, points: ['1', 2] }],
    [{ ...good, points: [Number.NaN, 2] }],
    [{ ...good, points: [1, 9_999] }],
    [{ ...good, points: Array(8_000).fill(100) }],
    Array(MAX_STROKES + 1).fill(good),
    [{ ...bucket, points: [] }],
    [{ ...bucket, points: [1] }],
    [{ ...bucket, points: [1, 2, 3, 4] }],
    [{ ...bucket, points: [-1, 2] }],
    [{ ...bucket, points: [1, 512] }],
    [{ ...bucket, points: [1.5, 2] }],
    [{ ...bucket, color: 'red' }],
    [{ ...bucket, width: 400 }],
  ]) {
    assert.equal(validateStrokes(bad).ok, false)
  }
})
