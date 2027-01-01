import test from 'node:test'
import assert from 'node:assert/strict'
import { StrokeHistory } from '../apps/web/src/canvas/history.ts'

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
