import type { Look } from './avatar.ts'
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

export const isRoundOver = (phase?: GamePhase) => phase === 'ROUND_RESULTS' || phase === 'GAME_RESULTS'

export const GAME_MODES = [
  'classic',
  'time_attack',
  'one_stroke',
  'battle_royale',
  'skribbl',
] as const

export type GameMode = (typeof GAME_MODES)[number]

export const GAME_MODE_LABELS: Record<GameMode, string> = {
  classic: 'Classic',
  time_attack: 'Time Attack',
  one_stroke: 'One Stroke',
  battle_royale: 'Battle Royale',
  skribbl: 'Skribbl',
}

/** Modes that require local DoodleNet AI inference in each player's browser. */
export const modeRequiresAi = (mode: GameMode) => mode !== 'skribbl'

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 32

export type MatchSettings = {
  mode: GameMode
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
  mode: 'classic',
  roundDurationSec: 60,
  roundCount: 10,
  wordSelectionMs: 10_000,
  countdownMs: 3_000,
  roundResultsMs: 7_000,
})

export function roundDurationForRound(settings: MatchSettings, round: number): number {
  if (settings.mode !== 'battle_royale') return settings.roundDurationSec
  return Math.max(15, settings.roundDurationSec - Math.max(0, round - 1) * 10)
}

export function totalTicksForDuration(roundDurationSec: number): number {
  return Math.round((roundDurationSec * 1000) / tickMs)
}

export type PublicPlayerState = {
  look?: Look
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
  eliminated: boolean
  eliminatedRound: number | null
  solvedCount: number
}

/** During a drawing round, players who are done can watch the ones this holds for. */
export function isStillDrawing(player: Pick<PublicPlayerState, 'connected' | 'solved' | 'eliminated'>): boolean {
  return player.connected && !player.solved && !player.eliminated
}

export type RoundPlayerSummary = {
  playerId: string
  name: string
  target: Choice | null
  solved: boolean
  solvedTick: number | null
  roundPoints: number
  totalScore: number
  eliminated?: boolean
}

export type RoundSummary = {
  round: number
  endedReason: 'all_solved' | 'timeout' | 'drawer_left'
  players: RoundPlayerSummary[]
  /** Skribbl mode: 1-indexed turn within `round`. */
  turn?: number
  /** Skribbl mode: total turns scheduled in `round`. */
  totalTurns?: number
  /** Skribbl mode: player who drew this turn. */
  drawerId?: string
  /** Skribbl mode: secret word revealed when the turn ends. */
  word?: Choice | null
}

/** Public turn state for Skribbl mode. Omitted in AI modes. */
export type SkribblRoomState = {
  drawerId: string | null
  turn: number
  totalTurns: number
  /** 1-to-1 masked word during COUNTDOWN/DRAWING (preserving spaces/hyphens), full word in ROUND_RESULTS, or null. */
  wordHint: string | null
  /** Letter count per space-separated word segment, or null when no word is active. */
  wordLengths: number[] | null
  /** Next drawer during ROUND_RESULTS when another turn follows, otherwise null. */
  nextDrawerId: string | null
}

export type LeaderboardEntry = {
  id: string
  name: string
  score: number
  rank: number
  eliminated?: boolean
  eliminatedRound?: number | null
  solvedCount?: number
}

export type PublicRoomState = {
  code: string
  /** Never goes down. Updates can overtake each other between server instances; keep the highest. */
  rev: number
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
  skribbl?: SkribblRoomState
}

export type PrivatePlayerState = {
  roomCode: string
  playerId: string
  reconnectToken: string
  round: number
  /** Skribbl mode: 1-indexed turn within `round`. */
  turn?: number
  offers?: Offers
  selectedWord?: Choice
}
