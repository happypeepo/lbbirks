import { qualifies, type Guess } from '../../../../packages/shared/game.ts'

// Call with the full softmax vector in model order. No target word enters inference.
export function bestGuess(scores: Float32Array, tick: number): Guess | null {
  if (scores.length !== 345) throw new RangeError('Expected 345 probabilities')
  let id = 0
  for (let i = 0; i < scores.length; i++) {
    if (!Number.isFinite(scores[i]) || scores[i] < 0 || scores[i] > 1) return null
    if (scores[i] > scores[id]) id = i
  }
  const guess = { id, tick, confidence: scores[id] }
  return qualifies(guess) ? guess : null
}
