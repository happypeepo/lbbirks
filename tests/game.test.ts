import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { categories, offers, qualifies } from '../packages/shared/game.ts'
import { bestGuess } from '../apps/web/src/ai/predict.ts'

test('exact DoodleNet order, spelling and membership', () => {
  assert.equal(new Set(categories).size, 345)
  assert.equal(createHash('sha256').update(categories.join('\n')).digest('hex'),
    '86691e69c56b664058010f056f3bf2de7cbbf02c7c76d4a475297856792bdc89')
})
test('offers require three unique model IDs', () => {
  assert.equal(offers([0,1,344])[0].label, 'flashlight')
  assert.throws(() => offers([1,1,2]))
  assert.throws(() => offers([1,2,345]))
})
test('unchanged canvas qualifies exactly halfway', () => {
  const scores = new Float32Array(345)
  scores[42] = .35
  assert.equal(bestGuess(scores,59), null)
  assert.equal(bestGuess(scores,60)?.id,42)
  scores[13] = .70
  scores[42] = .30
  assert.equal(bestGuess(scores,1)?.id,13)
  scores[13] = .6999
  assert.equal(bestGuess(scores,1), null)
})
test('invalid predictions never score', () => {
  assert.throws(() => bestGuess(new Float32Array(344),1))
  assert.equal(bestGuess(new Float32Array(345).fill(NaN),1),null)
  for (const tick of [0,121,1.5]) assert.equal(qualifies({id:0,tick,confidence:1}),false)
  for (const confidence of [.3499,NaN,Infinity,1.1])
    assert.equal(qualifies({id:0,tick:120,confidence}),false)
})
