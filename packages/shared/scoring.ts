import { categories, roundTicks, type Guess } from './game.ts'
import type { GameMode } from './state.ts'

export type RankedEntry<T> = T & { rank: number }

export type LeaderboardSortable = {
  id: string
  name: string
  score: number
  eliminated?: boolean
  eliminatedRound?: number | null
}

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

function sameStanding(a: LeaderboardSortable, b: LeaderboardSortable, mode: GameMode): boolean {
  if (mode === 'battle_royale') {
    return (
      Boolean(a.eliminated) === Boolean(b.eliminated) &&
      (a.eliminatedRound ?? null) === (b.eliminatedRound ?? null) &&
      a.score === b.score
    )
  }
  return a.score === b.score
}

export function sortLeaderboard<T extends LeaderboardSortable>(
  players: readonly T[],
  mode: GameMode = 'classic'
): Array<RankedEntry<T>> {
  const sorted = [...players].sort((a, b) => {
    if (mode === 'battle_royale') {
      const elimDiff = Number(Boolean(a.eliminated)) - Number(Boolean(b.eliminated))
      if (elimDiff !== 0) return elimDiff
      const roundDiff = (b.eliminatedRound ?? 0) - (a.eliminatedRound ?? 0)
      if (roundDiff !== 0) return roundDiff
    }
    if (b.score !== a.score) return b.score - a.score
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    if (byName !== 0) return byName
    return a.id.localeCompare(b.id)
  })
  let prev: T | null = null
  let lastRank = 0
  return sorted.map((player, index) => {
    const rank = prev !== null && sameStanding(prev, player, mode) ? lastRank : index + 1
    prev = player
    lastRank = rank
    return { ...player, rank }
  })
}
