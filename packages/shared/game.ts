import labels from '../vocabulary/categories.json' with { type: 'json' }
import type { DrawingStroke } from './strokes.ts'

export const categories: readonly string[] = Object.freeze(labels)
export const tickMs = 500
export const roundTicks = 120
export type Choice = { id: number; label: string }
export type Offers = readonly [Choice, Choice, Choice]
export type Guess = { id: number; confidence: number; tick: number }
export type Player = { id: string; name: string; score: number }
export type Drawing = {
  /** Pixels for the AI: lines only, all black. To show a drawing, paint its `strokes()`. */
  snapshot(): ImageData
  /** What is on the board now, oldest first, including a line still being drawn. */
  strokes(): readonly DrawingStroke[]
  clear(): void
}
export type Room = { code: string; players: Player[] }

export function threshold(tick: number) {
  return tick < roundTicks / 2 ? 0.70 : 0.35
}

export function qualifies({id, tick, confidence}: Guess) {
  return Number.isInteger(id) && id >= 0 && id < categories.length &&
    Number.isInteger(tick) && tick >= 1 && tick <= roundTicks &&
    Number.isFinite(confidence) && confidence <= 1 && confidence >= Math.fround(threshold(tick))
}

export function offers(ids: readonly [number, number, number]): Offers {
  if (new Set(ids).size !== 3 || ids.some(id => !Number.isInteger(id) || !categories[id])) {
    throw new RangeError('Expected three distinct DoodleNet labels')
  }
  const choice = (id: number) => ({id, label: categories[id]})
  return [choice(ids[0]), choice(ids[1]), choice(ids[2])]
}
