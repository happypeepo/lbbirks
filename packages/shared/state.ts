import { tickMs, type Choice, type Offers } from './game.ts'

export const GAME_PHASES = [
  'LOBBY',
  'WORD_SELECTION',
  'COUNTDOWN',
  'DRAWING',
  'ROUND_RESULTS',
  'GAME_RESULTS',
] as const

export type GamePhase = (typeof GAME_PHASES)[number]

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 32

export type MatchSettings = {
  roundDurationSec: number
  roundCount: number
  wordSelectionMs: number
  countdownMs: number
  roundResultsMs: number
}

export const MATCH_SETTINGS_BOUNDS = {
  roundDurationSec: { min: 15, max: 180 },
  roundCount: { min: 1, max: 20 },
  wordSelectionMs: { min: 1_000, max: 60_000 },
  countdownMs: { min: 0, max: 15_000 },
  roundResultsMs: { min: 0, max: 30_000 },
} as const

export const DEFAULT_MATCH_SETTINGS: Readonly<MatchSettings> = Object.freeze({
  roundDurationSec: 60,
  roundCount: 10,
  wordSelectionMs: 10_000,
  countdownMs: 3_000,
  roundResultsMs: 4_000,
})

export function totalTicksForDuration(roundDurationSec: number): number {
  return Math.round((roundDurationSec * 1000) / tickMs)
}

export type PublicPlayerState = {
  id: string
  name: string
  score: number
  connected: boolean
  ready: boolean
  modelReady: boolean
  wordSelected: boolean
  solved: boolean
  solvedTick: number | null
  roundPoints: number
}

export type RoundPlayerSummary = {
  playerId: string
  name: string
  target: Choice | null
  solved: boolean
  solvedTick: number | null
  roundPoints: number
  totalScore: number
}

export type RoundSummary = {
  round: number
  endedReason: 'all_solved' | 'timeout'
  players: RoundPlayerSummary[]
}

export type LeaderboardEntry = {
  id: string
  name: string
  score: number
  rank: number
}

export type PublicRoomState = {
  code: string
  phase: GamePhase
  hostId: string
  settings: MatchSettings
  round: number
  totalRounds: number
  totalTicks: number
  phaseEndsAt: number | null
  roundStartAt: number | null
  players: PublicPlayerState[]
  roundSummary: RoundSummary | null
  leaderboard: LeaderboardEntry[]
}

export type PrivatePlayerState = {
  roomCode: string
  playerId: string
  reconnectToken: string
  round: number
  offers?: Offers
  selectedWord?: Choice
}
