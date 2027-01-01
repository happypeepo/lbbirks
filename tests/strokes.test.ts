import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_DRAWING_CHARS,
  MAX_STROKES,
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

test('sharing rounds points, drops crowded ones and keeps both ends and single dots', () => {
  const [stroke, dot] = shareStrokes([line(6), line(1)])
  assert.deepEqual(stroke.points, [0, 101, 2, 101, 4, 101, 5, 101])
  assert.deepEqual(dot.points, [0, 101])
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
  assert.equal(validateStrokes([{ ...good, points: [-40, 600] }]).ok, true)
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
    [{ ...good, points: [1.5, 2] }],
    [{ ...good, points: [1, 9_999] }],
    [{ ...good, points: Array(8_000).fill(100) }],
    Array(MAX_STROKES + 1).fill(good),
  ]) {
    assert.equal(validateStrokes(bad).ok, false)
  }
})
