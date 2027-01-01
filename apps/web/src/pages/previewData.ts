// Fixture data for the offline preview only. Never import this from production components.
import { sampleRoom } from '../networking/fixtures.ts'
import { classicPoints } from '../../../../packages/shared/scoring.ts'
import type { RoundPlayerSummary } from '../../../../packages/shared/state.ts'
import type { LobbyPlayer } from './logic.ts'

export const ME = 'me'
export const HOST_GUEST_VIEW = sampleRoom.players[0].id
export const ROUNDS = 3
export const PICK_SECONDS = 10
export const NET_DELAY = 400

export type Scores = 'spread' | 'tie' | 'zero'

/** Solve ticks for [me, ...sampleRoom.players]; null means missed. */
const solveTicks: Record<Scores, (number | null)[]> = {
  spread: [24, 60, null], tie: [42, 42, null], zero: [null, null, null],
}

export function lobbyPlayers(myName: string, iAmHost: boolean): LobbyPlayer[] {
  const me = { id: ME, name: myName, ready: false, loading: false }
  const others = sampleRoom.players.map((p, i) => ({ id: p.id, name: p.name, ready: i === 0, loading: i > 0 }))
  return iAmHost ? [me, ...others] : [...others, me]
}

export function roundSummary(players: readonly LobbyPlayer[], previous: Record<string, number>, scores: Scores) {
  const totals = { ...previous }
  const order = [ME, ...sampleRoom.players.map(p => p.id)]
  const summary: RoundPlayerSummary[] = order.map((id, i) => {
    const tick = solveTicks[scores][i]
    const roundPoints = tick === null ? 0 : classicPoints(tick)
    totals[id] = (totals[id] ?? 0) + roundPoints
    return { playerId: id, name: players.find(p => p.id === id)!.name, target: null,
      solved: tick !== null, solvedTick: tick, roundPoints, totalScore: totals[id] }
  })
  return { summary, totals }
}
