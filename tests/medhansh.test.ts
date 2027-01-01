import test from 'node:test'
import assert from 'node:assert/strict'
import { StrokeHistory } from '../apps/web/src/canvas/history.ts'
import { formatRemainingTime, removeConsecutiveGuessDuplicates } from '../apps/web/src/gameplay/presentation.ts'

const stroke = (x: number) => ({
  points: [{ x, y: 10 }],
  tool: 'pen' as const,
  width: 10,
  color: '#111827',
})

test('stroke history makes each stroke undoable and drops redo after a new stroke', () => {
  const history = new StrokeHistory()
  assert.equal(history.undo(), false)
  history.add(stroke(1))
  history.add(stroke(2))
  assert.deepEqual(history.visibleStrokes.map(item => item.points[0].x), [1, 2])
  assert.equal(history.undo(), true)
  assert.deepEqual(history.visibleStrokes.map(item => item.points[0].x), [1])
  assert.equal(history.redo(), true)
  assert.deepEqual(history.visibleStrokes.map(item => item.points[0].x), [1, 2])
  assert.equal(history.undo(), true)
  history.add(stroke(3))
  assert.deepEqual(history.visibleStrokes.map(item => item.points[0].x), [1, 3])
  assert.equal(history.canRedo, false)
})

test('clear is reversible and reset discards all history', () => {
  const history = new StrokeHistory()
  history.add(stroke(1))
  history.add(stroke(2))
  assert.equal(history.clear(), true)
  assert.equal(history.visibleStrokes.length, 0)
  assert.equal(history.undo(), true)
  assert.deepEqual(history.visibleStrokes.map(item => item.points[0].x), [1, 2])
  assert.equal(history.redo(), true)
  assert.equal(history.visibleStrokes.length, 0)
  assert.equal(history.clear(), false)
  history.reset()
  assert.equal(history.undo(), false)
  assert.equal(history.redo(), false)
  assert.equal(history.visibleStrokes.length, 0)
})

test('round time rounds up, clamps expired rounds, and handles missing clocks', () => {
  assert.equal(formatRemainingTime(60_000), '01:00')
  assert.equal(formatRemainingTime(14_001), '00:15')
  assert.equal(formatRemainingTime(0), '00:00')
  assert.equal(formatRemainingTime(-10), '00:00')
  assert.equal(formatRemainingTime(null), '—')
  assert.equal(formatRemainingTime(Number.NaN), '—')
})

test('guess history removes adjacent duplicate labels without hiding later guesses', () => {
  const guesses = [
    { label: 'Bicycle', confidence: 0.81, tick: 1 },
    { label: ' bicycle ', confidence: 0.82, tick: 2 },
    { label: 'cat', confidence: 0.76, tick: 3 },
    { label: 'bicycle', confidence: 0.79, tick: 4 },
    { label: '   ', confidence: 0.5, tick: 5 },
  ]
  assert.deepEqual(
    removeConsecutiveGuessDuplicates(guesses).map(guess => guess.label),
    ['Bicycle', 'cat', 'bicycle'],
  )
})
