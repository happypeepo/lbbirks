import { sortLeaderboard } from '../../../../packages/shared/scoring.ts'
import { categories, type Choice } from '../../../../packages/shared/game.ts'

// Mirrors parseName / parseRoomCode in packages/shared/protocol.ts so errors appear before a round trip.
export type Checked = { ok: true; value: string } | { ok: false; message: string }

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/
const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/

export function checkName(input: string): Checked {
  const value = input.trim()
  if (!value) return { ok: false, message: 'Enter a name so others know who you are.' }
  if (value.length > 24) return { ok: false, message: 'Use 24 characters or fewer.' }
  if (CONTROL_CHAR_RE.test(value)) return { ok: false, message: 'Use only visible characters.' }
  return { ok: true, value }
}

export function checkCode(input: string): Checked {
  const value = input.trim().toUpperCase()
  if (!value) return { ok: false, message: 'Enter the room code your host shared.' }
  if (!ROOM_CODE_RE.test(value)) {
    return { ok: false, message: 'Room codes are 4–8 letters or numbers, like INK4.' }
  }
  return { ok: true, value }
}

export type LobbyPlayer = { id: string; name: string; ready: boolean; loading: boolean }

export function startBlocker({isHost, players}: {isHost: boolean; players: readonly LobbyPlayer[]}) {
  if (!isHost) return 'Only the host can start the game.'
  if (players.length < 2) return 'Waiting for at least 2 players.'
  const loading = players.find(p => p.loading)
  if (loading) return `${loading.name} is still loading.`
  const waiting = players.find(p => !p.ready)
  if (waiting) return `${waiting.name} is not ready yet.`
  return null
}

export const minSlots = 8
export const lobbySlots = (players: number) => Math.max(minSlots, players)

export type RoundRow = { playerId: string; name: string; roundPoints: number; totalScore: number }

export function rankRound<T extends RoundRow>(players: readonly T[]) {
  return sortLeaderboard(players.map(p => ({ ...p, id: p.playerId, score: p.totalScore })))
}

export function rankFinal<T extends { id: string; name: string; score: number }>(players: readonly T[]) {
  return sortLeaderboard(players)
}

/** Only the 345 bundled DoodleNet labels, with matching id and label, can be picked. */
export function isValidChoice(choice: Choice) {
  return Number.isInteger(choice.id) && categories[choice.id] === choice.label
}
