import { categories, roundTicks, type Guess } from './game.ts'

export type RankedEntry<T> = T & { rank: number }

export function thresholdForTick(tick: number, totalTicks = roundTicks): number {
  return tick < totalTicks / 2 ? 0.70 : 0.35
}

export function qualifiesForRound(guess: Guess, totalTicks = roundTicks): boolean {
  if (!Number.isInteger(totalTicks) || totalTicks < 1) return false
  return Number.isInteger(guess.id) && guess.id >= 0 && guess.id < categories.length &&
    Number.isInteger(guess.tick) && guess.tick >= 1 && guess.tick <= totalTicks &&
    Number.isFinite(guess.confidence) && guess.confidence <= 1 &&
    guess.confidence >= Math.fround(thresholdForTick(guess.tick, totalTicks))
}

export function classicPoints(tick: number, totalTicks = roundTicks): number {
  if (!Number.isInteger(totalTicks) || totalTicks < 1) return 0
  if (!Number.isInteger(tick) || tick < 1 || tick > totalTicks) return 0
  return 100 + Math.round(400 * (totalTicks - tick) / totalTicks)
}

export function sortLeaderboard<T extends { id: string; name: string; score: number }>(
  players: readonly T[]
): Array<RankedEntry<T>> {
  const sorted = [...players].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    if (byName !== 0) return byName
    return a.id.localeCompare(b.id)
  })
  let lastScore: number | null = null
  let lastRank = 0
  return sorted.map((player, index) => {
    const rank = lastScore !== null && player.score === lastScore ? lastRank : index + 1
    lastScore = player.score
    lastRank = rank
    return { ...player, rank }
  })
}
