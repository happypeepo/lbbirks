import test from 'node:test'
import assert from 'node:assert/strict'
import { floodFill } from '../apps/web/src/canvas/fill.ts'
import { lineArt } from '../apps/web/src/canvas/paint.ts'

type Rgba = [number, number, number, number]

/** A blank board with one soft-edged ring on it, blended the way a canvas blends ink. */
function board(size: number, radius: number, ink: [number, number, number], paper: Rgba = [0, 0, 0, 0]) {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const fromLine = Math.abs(Math.hypot((i % size) - size / 2, Math.floor(i / size) - size / 2) - radius)
    const cover = Math.min(1, Math.max(0, 2.5 - fromLine))
    const under = (paper[3] / 255) * (1 - cover)
    const alpha = cover + under
    if (alpha > 0) {
      data.set([0, 1, 2].map(c => (ink[c] * cover + paper[c] * under) / alpha).concat(alpha * 255), i * 4)
    }
  }
  const at = (x: number, y: number) => [...data.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]
  return { width: size, height: size, data, at }
}

test('a fill covers the area up to the line, and nothing on the other side', () => {
  const image = board(100, 30, [0, 0, 0])
  assert.equal(floodFill(image, 50, 50, '#ef130b'), true)
  assert.deepEqual(image.at(50, 50), [239, 19, 11, 255])
  assert.deepEqual(image.at(70, 60), [239, 19, 11, 255])
  assert.deepEqual(image.at(80, 50), [0, 0, 0, 255], 'the line stays')
  assert.deepEqual(image.at(2, 2), [0, 0, 0, 0])

  const outside = board(100, 30, [0, 0, 0])
  floodFill(outside, 0, 99, '#ef130b')
  for (const [x, y] of [[0, 0], [99, 0], [99, 99]]) assert.equal(outside.at(x, y)[3], 255, 'around the ring too')
  assert.deepEqual(outside.at(50, 50), [0, 0, 0, 0])
})

test('no pale halo is left along a line, on paper or on top of an earlier fill', () => {
  for (const ink of [[0, 0, 0], [99, 48, 13], [255, 228, 0]] as [number, number, number][]) {
    const image = board(100, 30, ink)
    for (const color of ['#0e0865', '#ef130b', '#004619']) {
      floodFill(image, 50, 50, color)
      const fill = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16))
      // Walking out from the middle, every pixel is the fill, the line, or a mix of just those two.
      for (let x = 50; x <= 80; x++) {
        image.at(x, 50).slice(0, 3).forEach((value, c) => {
          assert.ok(value >= Math.min(fill[c], ink[c]) - 20, `${color} by ${ink} at ${x}`)
          assert.ok(value <= Math.max(fill[c], ink[c]) + 20, `${color} by ${ink} at ${x}`)
        })
      }
    }
  }
})

test('pale lines hold a fill in, and a line can be recolored itself', () => {
  const image = board(100, 30, [193, 193, 193])
  floodFill(image, 50, 50, '#00b2ff')
  assert.deepEqual(image.at(2, 2), [0, 0, 0, 0], 'light gray on white is still a wall')
  floodFill(image, 80, 50, '#000000')
  assert.deepEqual(image.at(20, 50), [0, 0, 0, 255])
  assert.deepEqual(image.at(50, 50), [0, 178, 255, 255])
})

test('filling an area with the color it already has changes nothing', () => {
  const image = board(100, 30, [0, 0, 0], [239, 19, 11, 255])
  const before = image.data.slice()
  assert.equal(floodFill(image, 50, 50, '#ef130b'), false)
  assert.deepEqual(image.data, before)
  assert.equal(floodFill(board(100, 30, [0, 0, 0]), 50, 50, '#ffffff'), false, 'blank paper is white')
})

test('the AI gets black lines only, with white ink as an eraser', () => {
  const stroke = { points: [{ x: 1, y: 2 }], tool: 'pen' as const, width: 10, color: '#ffe400' }
  const drawn = [
    stroke,
    { ...stroke, tool: 'fill' as const },
    { ...stroke, color: '#ffffff' },
    { ...stroke, tool: 'eraser' as const },
  ]
  assert.deepEqual(
    lineArt(drawn).map(({ tool, color }) => [tool, color]),
    [['pen', '#000000'], ['eraser', '#000000'], ['eraser', '#000000']],
  )
})
