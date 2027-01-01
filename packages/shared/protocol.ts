import { isLook, type Look } from './avatar.ts'
import type { DrawingSubmitPayload, RoundDrawing } from './drawings.ts'
import { categories, type Choice } from './game.ts'
import { MAX_CHAT_LENGTH } from './skribbl.ts'
import {
  GAME_MODES,
  MATCH_SETTINGS_BOUNDS,
  type GameMode,
  type MatchSettings,
  type PrivatePlayerState,
  type PublicRoomState,
} from './state.ts'
import { validateStrokes, type SharedStroke } from './strokes.ts'

/** Vercel serves `api/socket-io.ts` here, so every environment uses the same path. */
export const SOCKET_PATH = '/api/socket-io/socket.io'

export type ErrorCode =
  | 'INVALID_PAYLOAD'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'GAME_IN_PROGRESS'
  | 'NOT_IN_ROOM'
  | 'NOT_HOST'
  | 'INVALID_PHASE'
  | 'NOT_ENOUGH_PLAYERS'
  | 'PLAYERS_NOT_READY'
  | 'MODELS_NOT_READY'
  | 'INVALID_CHOICE'
  | 'ALREADY_SELECTED'
  | 'STALE_ROUND'
  | 'ALREADY_SOLVED'
  | 'INVALID_TICK'
  | 'FUTURE_TICK'
  | 'STALE_TICK'
  | 'BELOW_THRESHOLD'
  | 'INVALID_RECONNECT'
  | 'SKIP_COOLDOWN'
  | 'PLAYER_ELIMINATED'
  | 'RATE_LIMITED'
  | 'SERVER_UNAVAILABLE'

export type AckErr = { ok: false; code: ErrorCode; message: string }
export type AckOk<T extends object = object> = { ok: true } & T
export type AckResult<T extends object = object> = AckOk<T> | AckErr

export type RoomCreatePayload = {
  look?: Look
  name: string
  settings?: Partial<MatchSettings>
}

export type RoomJoinPayload = {
  look?: Look
  code: string
  name: string
}

export type RoomReconnectPayload = {
  code: string
  playerId: string
  reconnectToken: string
}

export type RoomUpdateSettingsPayload = {
  settings: Partial<MatchSettings>
}

export type PlayerSetReadyPayload = {
  ready: boolean
}

export type PlayerSetModelReadyPayload = {
  modelReady: boolean
}

export type WordSelectPayload = {
  round: number
  categoryId: number
}

export type WordSkipPayload = {
  round: number
}

export type GuessSubmitPayload = {
  round: number
  tick: number
  categoryId: number
  confidence: number
}

export type ClockSyncPayload = {
  clientSentAt: number
}

export type DrawingWatchPayload = {
  round: number
  playerId: string
}

export type DrawingSharePayload = {
  round: number
  strokes: SharedStroke[]
}

export type ChatSendPayload = {
  text: string
}

export type ChatSendOutcome = 'chat' | 'correct' | 'close' | 'blocked'

export type ChatSendAck = {
  outcome: ChatSendOutcome
  points?: number
}

export type ChatMessageKind = 'chat' | 'correct' | 'close' | 'system'

export type ChatMessageEvent = {
  id: string
  roomCode: string
  round: number
  turn: number
  kind: ChatMessageKind
  playerId: string | null
  playerName: string | null
  text: string
  /** True when delivered only to this player (e.g. close-guess hint or spoiler warning). */
  private?: boolean
  points?: number
  at: number
}

export type RoomSessionAck = {
  room: PublicRoomState
  playerId: string
  reconnectToken: string
}

export type RoomStateAck = {
  room: PublicRoomState
}

export type WordSelectAck = {
  round: number
  selectedWord: Choice
}

export type WordSkipAck = {
  round: number
  nextWord: Choice
}

export type GuessSubmitAck = {
  round: number
  tick: number
  matched: boolean
  solved: boolean
  points: number
  nextWord?: Choice
}

export type DrawingListAck = {
  drawings: RoundDrawing[]
}

export type ClockSyncAck = {
  serverTime: number
  clientSentAt: number
}

export type PlayerSolvedEvent = {
  roomCode: string
  round: number
  playerId: string
  solvedTick: number
  points: number
  solvedCount?: number
}

/** Tells a drawer to share their drawing (again, if it repeats: someone new is watching) or to stop. */
export type DrawingWatchedEvent = {
  round: number
  watched: boolean
}

/** Everything on a watched player's board now. Never says which word it is. */
export type DrawingLiveEvent = {
  round: number
  playerId: string
  strokes: SharedStroke[]
}

export type RoomClosedEvent = {
  roomCode: string
  reason: 'empty' | 'expired' | 'shutdown'
}

export type ServerConfigEvent = {
  categories: number
  tickMs: number
}

export interface ServerToClientEvents {
  config: (config: ServerConfigEvent) => void
  'room:state': (room: PublicRoomState) => void
  'player:private': (state: PrivatePlayerState) => void
  'round:playerSolved': (event: PlayerSolvedEvent) => void
  'round:drawing': (drawing: RoundDrawing) => void
  'room:closed': (event: RoomClosedEvent) => void
  'drawing:watched': (event: DrawingWatchedEvent) => void
  'drawing:live': (event: DrawingLiveEvent) => void
  'chat:message': (event: ChatMessageEvent) => void
}

export interface ClientToServerEvents {
  'room:create': (payload: RoomCreatePayload, ack?: (res: AckResult<RoomSessionAck>) => void) => void
  'room:join': (payload: RoomJoinPayload, ack?: (res: AckResult<RoomSessionAck>) => void) => void
  'room:reconnect': (payload: RoomReconnectPayload, ack?: (res: AckResult<RoomSessionAck>) => void) => void
  'room:leave': (ack?: (res: AckResult) => void) => void
  'room:updateSettings': (payload: RoomUpdateSettingsPayload, ack?: (res: AckResult<RoomStateAck>) => void) => void
  'player:setReady': (payload: PlayerSetReadyPayload, ack?: (res: AckResult<RoomStateAck>) => void) => void
  'player:setModelReady': (payload: PlayerSetModelReadyPayload, ack?: (res: AckResult<RoomStateAck>) => void) => void
  'match:start': (ack?: (res: AckResult<RoomStateAck>) => void) => void
  'word:select': (payload: WordSelectPayload, ack?: (res: AckResult<WordSelectAck>) => void) => void
  'word:skip': (payload: WordSkipPayload, ack?: (res: AckResult<WordSkipAck>) => void) => void
  'guess:submit': (payload: GuessSubmitPayload, ack?: (res: AckResult<GuessSubmitAck>) => void) => void
  'chat:send': (payload: ChatSendPayload, ack?: (res: AckResult<ChatSendAck>) => void) => void
  'drawing:submit': (payload: DrawingSubmitPayload, ack?: (res: AckResult) => void) => void
  'drawing:list': (ack?: (res: AckResult<DrawingListAck>) => void) => void
  'drawing:watch': (payload: DrawingWatchPayload, ack?: (res: AckResult) => void) => void
  'drawing:share': (payload: DrawingSharePayload, ack?: (res: AckResult) => void) => void
  'match:rematch': (ack?: (res: AckResult<RoomStateAck>) => void) => void
  'clock:sync': (payload: ClockSyncPayload, ack?: (res: AckResult<ClockSyncAck>) => void) => void
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/

function isPlainRecord(value: unknown, maxKeys = 10): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.keys(value).length <= maxKeys
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) return false
  }
  return true
}

function parseName(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') return { ok: false, message: 'Name must be a string' }
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 24 || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, message: 'Name must be 1–24 visible characters' }
  }
  return { ok: true, value: trimmed }
}

function parseRoomCode(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string') return { ok: false, message: 'Room code must be a string' }
  const normalized = value.trim().toUpperCase()
  if (!ROOM_CODE_RE.test(normalized)) {
    return { ok: false, message: 'Room code must be 4–8 letters or numbers' }
  }
  return { ok: true, value: normalized }
}

function parseToken(value: unknown, label: string): ValidationResult<string> {
  if (typeof value !== 'string') return { ok: false, message: `${label} must be a string` }
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, message: `Invalid ${label}` }
  }
  return { ok: true, value: trimmed }
}

export function validatePartialSettings(value: unknown): ValidationResult<Partial<MatchSettings>> {
  if (!isPlainRecord(value, 7)) return { ok: false, message: 'Settings must be an object' }
  const allowed = [
    'mode',
    'roundDurationSec',
    'roundCount',
    'wordSelectionMs',
    'countdownMs',
    'roundResultsMs',
  ] as const
  if (!hasOnlyKeys(value, allowed)) {
    return { ok: false, message: 'Unknown setting key' }
  }
  const out: Partial<MatchSettings> = {}
  if (value.mode !== undefined) {
    if (typeof value.mode !== 'string' || !(GAME_MODES as readonly string[]).includes(value.mode)) {
      return { ok: false, message: `mode must be one of ${GAME_MODES.join(', ')}` }
    }
    out.mode = value.mode as GameMode
  }
  const numericKeys = ['roundDurationSec', 'roundCount', 'wordSelectionMs', 'countdownMs', 'roundResultsMs'] as const
  for (const key of numericKeys) {
    if (value[key] === undefined) continue
    const raw = value[key]
    const bounds = MATCH_SETTINGS_BOUNDS[key]
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < bounds.min || raw > bounds.max) {
      return { ok: false, message: `${key} must be an integer between ${bounds.min} and ${bounds.max}` }
    }
    out[key] = raw
  }
  return { ok: true, value: out }
}

export function validateRoomCreate(payload: unknown): ValidationResult<RoomCreatePayload> {
  if (!isPlainRecord(payload, 3) || !hasOnlyKeys(payload, ['name', 'settings', 'look'])) {
    return { ok: false, message: 'Invalid room:create payload' }
  }
  if (payload.look !== undefined && !isLook(payload.look)) return { ok: false, message: 'Invalid avatar' }
  const avatar = payload.look ? { look: payload.look } : {}
  const name = parseName(payload.name)
  if (!name.ok) return name
  if (payload.settings === undefined) return { ok: true, value: { name: name.value, ...avatar } }
  const settings = validatePartialSettings(payload.settings)
  if (!settings.ok) return settings
  return { ok: true, value: { name: name.value, ...avatar, settings: settings.value } }
}

export function validateRoomJoin(payload: unknown): ValidationResult<RoomJoinPayload> {
  if (!isPlainRecord(payload, 3) || !hasOnlyKeys(payload, ['code', 'name', 'look'])) {
    return { ok: false, message: 'Invalid room:join payload' }
  }
  const code = parseRoomCode(payload.code)
  if (!code.ok) return code
  if (payload.look !== undefined && !isLook(payload.look)) return { ok: false, message: 'Invalid avatar' }
  const avatar = payload.look ? { look: payload.look } : {}
  const name = parseName(payload.name)
  if (!name.ok) return name
  return { ok: true, value: { code: code.value, name: name.value, ...avatar } }
}

export function validateRoomReconnect(payload: unknown): ValidationResult<RoomReconnectPayload> {
  if (!isPlainRecord(payload, 4) || !hasOnlyKeys(payload, ['code', 'playerId', 'reconnectToken'])) {
    return { ok: false, message: 'Invalid room:reconnect payload' }
  }
  const code = parseRoomCode(payload.code)
  if (!code.ok) return code
  const playerId = parseToken(payload.playerId, 'playerId')
  if (!playerId.ok) return playerId
  const reconnectToken = parseToken(payload.reconnectToken, 'reconnectToken')
  if (!reconnectToken.ok) return reconnectToken
  return { ok: true, value: { code: code.value, playerId: playerId.value, reconnectToken: reconnectToken.value } }
}

export function validateRoomUpdateSettings(payload: unknown): ValidationResult<RoomUpdateSettingsPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['settings'])) {
    return { ok: false, message: 'Invalid room:updateSettings payload' }
  }
  const settings = validatePartialSettings(payload.settings)
  if (!settings.ok) return settings
  return { ok: true, value: { settings: settings.value } }
}

export function validatePlayerSetReady(payload: unknown): ValidationResult<PlayerSetReadyPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['ready']) || typeof payload.ready !== 'boolean') {
    return { ok: false, message: 'ready must be a boolean' }
  }
  return { ok: true, value: { ready: payload.ready } }
}

export function validatePlayerSetModelReady(payload: unknown): ValidationResult<PlayerSetModelReadyPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['modelReady']) || typeof payload.modelReady !== 'boolean') {
    return { ok: false, message: 'modelReady must be a boolean' }
  }
  return { ok: true, value: { modelReady: payload.modelReady } }
}

export function validateWordSelect(payload: unknown): ValidationResult<WordSelectPayload> {
  if (!isPlainRecord(payload, 3) || !hasOnlyKeys(payload, ['round', 'categoryId'])) {
    return { ok: false, message: 'Invalid word:select payload' }
  }
  const { round, categoryId } = payload
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return { ok: false, message: 'round must be a positive integer' }
  }
  if (typeof categoryId !== 'number' || !Number.isInteger(categoryId) || categoryId < 0 || categoryId >= categories.length) {
    return { ok: false, message: 'categoryId must be a valid DoodleNet category ID' }
  }
  return { ok: true, value: { round, categoryId } }
}

export function validateWordSkip(payload: unknown): ValidationResult<WordSkipPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['round'])) {
    return { ok: false, message: 'Invalid word:skip payload' }
  }
  const { round } = payload
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return { ok: false, message: 'round must be a positive integer' }
  }
  return { ok: true, value: { round } }
}

export function validateGuessSubmit(payload: unknown): ValidationResult<GuessSubmitPayload> {
  // Reject any unexpected fields (e.g. image/canvas/pixel blobs) strictly at the trust boundary.
  if (!isPlainRecord(payload, 4) || !hasOnlyKeys(payload, ['round', 'tick', 'categoryId', 'confidence'])) {
    return { ok: false, message: 'Invalid guess:submit payload (only round, tick, categoryId, confidence allowed)' }
  }
  const { round, tick, categoryId, confidence } = payload
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return { ok: false, message: 'round must be a positive integer' }
  }
  if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 1) {
    return { ok: false, message: 'tick must be a positive integer' }
  }
  if (typeof categoryId !== 'number' || !Number.isInteger(categoryId) || categoryId < 0 || categoryId >= categories.length) {
    return { ok: false, message: 'categoryId must be a valid DoodleNet category ID' }
  }
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, message: 'confidence must be a finite number between 0 and 1' }
  }
  return { ok: true, value: { round, tick, categoryId, confidence } }
}

export function validateDrawingWatch(payload: unknown): ValidationResult<DrawingWatchPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['round', 'playerId'])) {
    return { ok: false, message: 'Invalid drawing:watch payload' }
  }
  const { round } = payload
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return { ok: false, message: 'round must be a positive integer' }
  }
  const playerId = parseToken(payload.playerId, 'playerId')
  if (!playerId.ok) return playerId
  return { ok: true, value: { round, playerId: playerId.value } }
}

export function validateDrawingShare(payload: unknown): ValidationResult<DrawingSharePayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['round', 'strokes'])) {
    return { ok: false, message: 'Invalid drawing:share payload' }
  }
  const { round } = payload
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) {
    return { ok: false, message: 'round must be a positive integer' }
  }
  const strokes = validateStrokes(payload.strokes)
  if (!strokes.ok) return strokes
  return { ok: true, value: { round, strokes: strokes.value } }
}

export function validateClockSync(payload: unknown): ValidationResult<ClockSyncPayload> {
  if (!isPlainRecord(payload, 2) || !hasOnlyKeys(payload, ['clientSentAt'])) {
    return { ok: false, message: 'Invalid clock:sync payload' }
  }
  if (typeof payload.clientSentAt !== 'number' || !Number.isFinite(payload.clientSentAt)) {
    return { ok: false, message: 'clientSentAt must be a finite number' }
  }
  return { ok: true, value: { clientSentAt: payload.clientSentAt } }
}

export function validateChatSend(payload: unknown): ValidationResult<ChatSendPayload> {
  if (!isPlainRecord(payload, 1) || !hasOnlyKeys(payload, ['text'])) {
    return { ok: false, message: 'Invalid chat:send payload' }
  }
  if (typeof payload.text !== 'string') {
    return { ok: false, message: 'Message must be a string' }
  }
  const trimmed = payload.text.trim()
  if (trimmed.length < 1 || trimmed.length > MAX_CHAT_LENGTH || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, message: `Message must be 1–${MAX_CHAT_LENGTH} visible characters` }
  }
  return { ok: true, value: { text: trimmed } }
}
