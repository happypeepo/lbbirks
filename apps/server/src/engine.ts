import type { Look } from '../../../packages/shared/avatar.ts'
import { randomBytes } from 'node:crypto'
import { DRAWING_GRACE_MS, MAX_SOLVED_DRAWINGS, type RoundDrawing } from '../../../packages/shared/drawings.ts'
import { categories, offers, tickMs, type Choice, type Offers } from '../../../packages/shared/game.ts'
import { classicPoints, qualifiesForRound, sortLeaderboard } from '../../../packages/shared/scoring.ts'
import {
  DEFAULT_MATCH_SETTINGS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  isRoundOver,
  isStillDrawing,
  modeRequiresAi,
  roundDurationForRound,
  totalTicksForDuration,
  type GamePhase,
  type MatchSettings,
  type PrivatePlayerState,
  type PublicPlayerState,
  type PublicRoomState,
  type RoundSummary,
  type SkribblRoomState,
} from '../../../packages/shared/state.ts'
import {
  buildHintSchedule,
  containsSpoiler,
  evaluateSkribblGuess,
  maskWord,
  skribblDrawerBonusDelta,
  skribblGuesserPoints,
  wordHintLengths,
  type HintReveal,
} from '../../../packages/shared/skribbl.ts'
import type {
  AckResult,
  ChatMessageEvent,
  ChatMessageKind,
  ChatSendAck,
  ChatSendPayload,
  ClockSyncAck,
  DrawingWatchPayload,
  ErrorCode,
  GuessSubmitAck,
  GuessSubmitPayload,
  PlayerSolvedEvent,
  RoomClosedEvent,
  RoomSessionAck,
  RoomStateAck,
  WordSelectAck,
  WordSelectPayload,
  WordSkipAck,
  WordSkipPayload,
} from '../../../packages/shared/protocol.ts'
import { systemClock, type Clock, type TimerHandle } from './clock.ts'

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE_LENGTH = 6
const TIME_ATTACK_SOLVE_POINTS = 100

/** The sockets that should see this player's drawing. Nobody means the drawer can stop sending. */
export type Audience = { playerId: string; round: number; watchers: string[] }

export type EngineHooks = {
  onRoomState?: (room: PublicRoomState) => void
  onPlayerPrivate?: (socketId: string, state: PrivatePlayerState) => void
  onPlayerSolved?: (event: PlayerSolvedEvent) => void
  onRoomClosed?: (event: RoomClosedEvent) => void
  onSocketDetached?: (socketId: string, roomCode: string) => void
  /** From the rooms, not the engine: a drawing that came in after its round ended. */
  onDrawing?: (roomCode: string, drawing: RoundDrawing) => void
  onAudience?: (drawerSocketId: string, audience: Audience) => void
  onChatMessage?: (event: ChatMessageEvent) => void
  onPlayerChatMessage?: (socketId: string, event: ChatMessageEvent) => void
}

export type EngineOptions = {
  clock?: Clock
  rng?: () => number
  tokenFactory?: () => string
  futureSkewToleranceTicks?: number
  maxLatencyToleranceTicks?: number
  disconnectGraceMs?: number
  /** Lobbies wait longer: sharing an invite sends a phone's browser to the background. */
  lobbyGraceMs?: number
  emptyRoomTtlMs?: number
  skipCooldownMs?: number
  hooks?: EngineHooks
}

type InternalPlayer = {
  id: string
  socketId: string | null
  reconnectToken: string
  name: string
  look?: Look
  score: number
  connected: boolean
  left: boolean
  graceExpired: boolean
  ready: boolean
  modelReady: boolean
  offers: Offers | null
  offeredCategoryIds: Set<number>
  selectedWord: Choice | null
  wordSelected: boolean
  solved: boolean
  solvedTick: number | null
  roundPoints: number
  eliminated: boolean
  eliminatedRound: number | null
  solvedCount: number
  /** Time Attack words this player may hand in a drawing for. */
  solvedWordIds: number[]
  lastSkipAt: number | null
  lastAcceptedTick: number
  watching: string | null
  disconnectAt: number | null
  disconnectTimer: TimerHandle | null
}

type InternalRoom = {
  code: string
  rev: number
  phase: GamePhase
  hostId: string
  settings: MatchSettings
  round: number
  matchStartAt: number | null
  phaseEndsAt: number | null
  roundStartAt: number | null
  roundEndedAt: number | null
  players: InternalPlayer[]
  playersById: Map<string, InternalPlayer>
  usedCategoryIds: Set<number>
  roundSummary: RoundSummary | null
  phaseTimer: TimerHandle | null
  emptyAt: number | null
  emptyTimer: TimerHandle | null
  /** Skribbl mode turn state (JSON-serializable except `hintTimer`). */
  turnOrder: string[]
  turnIndex: number
  drawerId: string | null
  revealedIndices: number[]
  hintSchedule: HintReveal[]
  hintTimer: TimerHandle | null
  chatSeq: number
}

/** A room as plain JSON. Deadlines are absolute, so another process can carry on from here. */
export type RoomSnapshot = Omit<
  InternalRoom,
  'players' | 'playersById' | 'usedCategoryIds' | 'phaseTimer' | 'emptyTimer' | 'hintTimer'
> & {
  nextPlayerSeq: number
  usedCategoryIds: number[]
  players: (Omit<InternalPlayer, 'offeredCategoryIds' | 'disconnectTimer'> & {
    offeredCategoryIds: number[]
  })[]
}

type SocketBinding = {
  roomCode: string
  playerId: string
}

function err(code: ErrorCode, message: string): AckResult<never> {
  return { ok: false, code, message }
}

function mergeSettings(base: MatchSettings, partial?: Partial<MatchSettings>): MatchSettings {
  if (!partial) return { ...base }
  const next: MatchSettings = { ...base }
  if (partial.mode !== undefined) next.mode = partial.mode
  if (partial.roundDurationSec !== undefined) next.roundDurationSec = partial.roundDurationSec
  if (partial.roundCount !== undefined) next.roundCount = partial.roundCount
  if (partial.wordSelectionMs !== undefined) next.wordSelectionMs = partial.wordSelectionMs
  if (partial.countdownMs !== undefined) next.countdownMs = partial.countdownMs
  if (partial.roundResultsMs !== undefined) next.roundResultsMs = partial.roundResultsMs
  return next
}

export class MultiplayerEngine {
  private readonly clock: Clock
  private readonly rng: () => number
  private readonly tokenFactory: () => string
  private readonly futureSkewToleranceTicks: number
  private readonly maxLatencyToleranceTicks: number
  private readonly disconnectGraceMs: number
  private readonly lobbyGraceMs: number
  private readonly emptyRoomTtlMs: number
  private readonly skipCooldownMs: number
  private readonly hooks: EngineHooks

  private readonly rooms = new Map<string, InternalRoom>()
  private readonly socketBindings = new Map<string, SocketBinding>()
  private nextPlayerSeq = 1

  constructor(options: EngineOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.rng = options.rng ?? Math.random
    this.tokenFactory = options.tokenFactory ?? (() => randomBytes(16).toString('hex'))
    this.futureSkewToleranceTicks = options.futureSkewToleranceTicks ?? 1
    this.maxLatencyToleranceTicks = options.maxLatencyToleranceTicks ?? 6
    this.disconnectGraceMs = options.disconnectGraceMs ?? 30_000
    this.lobbyGraceMs = options.lobbyGraceMs ?? 300_000
    this.emptyRoomTtlMs = options.emptyRoomTtlMs ?? 60_000
    this.skipCooldownMs = options.skipCooldownMs ?? 2_000
    this.hooks = options.hooks ?? {}
  }

  getRoomCount(): number {
    return this.rooms.size
  }

  getRoomState(code: string): PublicRoomState | null {
    const room = this.rooms.get(code)
    return room ? this.toPublicRoom(room) : null
  }

  getSocketRoomCode(socketId: string): string | null {
    return this.socketBindings.get(socketId)?.roomCode ?? null
  }

  exportRooms(): RoomSnapshot[] {
    return Array.from(this.rooms.values(), ({ playersById, phaseTimer, emptyTimer, hintTimer, ...room }) => ({
      ...room,
      nextPlayerSeq: this.nextPlayerSeq,
      usedCategoryIds: [...room.usedCategoryIds],
      players: room.players.map(({ disconnectTimer, ...player }) => ({
        ...player,
        offeredCategoryIds: [...player.offeredCategoryIds],
      })),
    }))
  }

  /** Restores a room and re-arms its deadlines; overdue ones fire on the clock's next turn. */
  importRoom({ nextPlayerSeq, ...snapshot }: RoomSnapshot): void {
    const players = snapshot.players.map(
      (p): InternalPlayer => ({
        ...p,
        // Rooms saved by the release before this field are still being played during a deployment.
        solvedWordIds: p.solvedWordIds ?? [],
        offeredCategoryIds: new Set(p.offeredCategoryIds),
        disconnectTimer: null,
      })
    )
    const room: InternalRoom = {
      ...snapshot,
      matchStartAt: snapshot.matchStartAt ?? null,
      turnOrder: snapshot.turnOrder ?? [],
      turnIndex: snapshot.turnIndex ?? -1,
      drawerId: snapshot.drawerId ?? null,
      revealedIndices: snapshot.revealedIndices ?? [],
      hintSchedule: snapshot.hintSchedule ?? [],
      chatSeq: snapshot.chatSeq ?? 0,
      players,
      playersById: new Map(players.map(p => [p.id, p])),
      usedCategoryIds: new Set(snapshot.usedCategoryIds),
      phaseTimer: null,
      emptyTimer: null,
      hintTimer: null,
    }
    this.nextPlayerSeq = Math.max(this.nextPlayerSeq, nextPlayerSeq)
    this.rooms.set(room.code, room)
    for (const player of players) {
      if (player.socketId) {
        this.socketBindings.set(player.socketId, { roomCode: room.code, playerId: player.id })
      }
      this.armDisconnectTimer(room, player)
    }
    this.armPhaseTimer(room)
    this.armHintTimer(room)
    this.armEmptyTimer(room)
  }

  clockSync(clientSentAt: number): AckResult<ClockSyncAck> {
    return { ok: true, serverTime: this.clock.now(), clientSentAt }
  }

  createRoom(
    socketId: string,
    name: string,
    partialSettings?: Partial<MatchSettings>,
    look?: Look
  ): AckResult<RoomSessionAck> {
    if (this.socketBindings.has(socketId)) {
      this.leaveRoom(socketId)
    }

    const code = this.generateUniqueRoomCode()
    const settings = mergeSettings(DEFAULT_MATCH_SETTINGS, partialSettings)
    const player = this.createPlayer(socketId, name, look)

    const room: InternalRoom = {
      code,
      rev: 0,
      phase: 'LOBBY',
      hostId: player.id,
      settings,
      round: 0,
      matchStartAt: null,
      phaseEndsAt: null,
      roundStartAt: null,
      roundEndedAt: null,
      players: [player],
      playersById: new Map([[player.id, player]]),
      usedCategoryIds: new Set(),
      roundSummary: null,
      phaseTimer: null,
      emptyAt: null,
      emptyTimer: null,
      turnOrder: [],
      turnIndex: -1,
      drawerId: null,
      revealedIndices: [],
      hintSchedule: [],
      hintTimer: null,
      chatSeq: 0,
    }

    this.rooms.set(code, room)
    this.socketBindings.set(socketId, { roomCode: code, playerId: player.id })

    const publicRoom = this.toPublicRoom(room)
    this.hooks.onRoomState?.(publicRoom)
    this.emitPrivate(room, player)

    return {
      ok: true,
      room: publicRoom,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
    }
  }

  joinRoom(socketId: string, code: string, name: string, look?: Look): AckResult<RoomSessionAck> {
    const room = this.rooms.get(code)
    if (!room) return err('ROOM_NOT_FOUND', `Room ${code} does not exist`)
    if (room.phase !== 'LOBBY') {
      return err('GAME_IN_PROGRESS', 'Cannot join a room after the match has started')
    }
    if (room.players.length >= MAX_PLAYERS) {
      return err('ROOM_FULL', `Room ${code} is full (max ${MAX_PLAYERS} players)`)
    }

    if (this.socketBindings.has(socketId)) {
      this.leaveRoom(socketId)
      if (!this.rooms.has(code)) return err('ROOM_NOT_FOUND', `Room ${code} no longer exists`)
    }

    this.clearEmptyTimer(room)
    const player = this.createPlayer(socketId, name, look)
    this.addPlayer(room, player)
    this.socketBindings.set(socketId, { roomCode: code, playerId: player.id })

    const host = room.playersById.get(room.hostId)
    if (!host || !host.connected) {
      room.hostId = player.id
    }

    const publicRoom = this.toPublicRoom(room)
    this.hooks.onRoomState?.(publicRoom)
    this.emitPrivate(room, player)

    return {
      ok: true,
      room: publicRoom,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
    }
  }

  reconnectPlayer(
    socketId: string,
    code: string,
    playerId: string,
    reconnectToken: string
  ): AckResult<RoomSessionAck> {
    const room = this.rooms.get(code)
    if (!room) return err('ROOM_NOT_FOUND', `Room ${code} does not exist`)

    const player = room.playersById.get(playerId)
    if (!player || player.left || player.reconnectToken !== reconnectToken) {
      return err('INVALID_RECONNECT', 'Invalid player ID or reconnect token')
    }

    const existingBinding = this.socketBindings.get(socketId)
    if (existingBinding && (existingBinding.roomCode !== code || existingBinding.playerId !== playerId)) {
      this.leaveRoom(socketId)
      if (!this.rooms.has(code)) return err('ROOM_NOT_FOUND', `Room ${code} no longer exists`)
    }

    if (player.socketId && player.socketId !== socketId) {
      const prevSocketId = player.socketId
      this.socketBindings.delete(prevSocketId)
      this.hooks.onSocketDetached?.(prevSocketId, room.code)
    }

    this.clearDisconnectTimer(player)
    this.clearEmptyTimer(room)
    // A returning watcher asks again; a returning drawer is told again.
    this.setWatching(room, player, null)

    player.socketId = socketId
    player.connected = true
    player.graceExpired = false
    this.socketBindings.set(socketId, { roomCode: room.code, playerId: player.id })
    if (room.settings.mode === 'skribbl' && room.phase === 'DRAWING') {
      this.syncSkribblAudience(room)
    } else if (room.players.some(p => p.watching === player.id)) {
      this.emitAudience(room, player)
    }

    const host = room.playersById.get(room.hostId)
    if (!host || !host.connected) {
      room.hostId = player.id
    }

    const publicRoom = this.toPublicRoom(room)
    this.hooks.onRoomState?.(publicRoom)
    this.emitPrivate(room, player)

    return {
      ok: true,
      room: publicRoom,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
    }
  }

  leaveRoom(socketId: string): AckResult {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')

    const { room, player } = resolved
    this.setWatching(room, player, null)
    this.endAudiences(room, [player])
    this.clearDisconnectTimer(player)
    this.socketBindings.delete(socketId)
    player.socketId = null
    this.hooks.onSocketDetached?.(socketId, room.code)

    if (room.phase === 'LOBBY') {
      this.removePlayer(room, player.id)
    } else {
      player.connected = false
      player.left = true
      player.graceExpired = true
      // Explicit leave forfeits reconnect ability for this session.
      player.reconnectToken = this.tokenFactory()
    }

    this.afterPlayerDeparture(room, /* explicitLeave */ true)
    return { ok: true }
  }

  handleDisconnect(socketId: string): void {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return

    const { room, player } = resolved
    this.setWatching(room, player, null)
    this.socketBindings.delete(socketId)
    player.socketId = null
    player.connected = false
    player.graceExpired = false

    this.clearDisconnectTimer(player)
    const graceMs = room.phase === 'LOBBY' ? this.lobbyGraceMs : this.disconnectGraceMs
    player.disconnectAt = this.clock.now() + graceMs
    this.armDisconnectTimer(room, player)

    this.afterPlayerDeparture(room, /* explicitLeave */ false)
  }

  updateSettings(socketId: string, partial: Partial<MatchSettings>): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.hostId !== player.id) return err('NOT_HOST', 'Only the host can update settings')
    if (room.phase !== 'LOBBY') return err('INVALID_PHASE', 'Settings can only be changed in the lobby')

    room.settings = mergeSettings(room.settings, partial)
    const publicRoom = this.toPublicRoom(room)
    this.hooks.onRoomState?.(publicRoom)
    return { ok: true, room: publicRoom }
  }

  setReady(socketId: string, ready: boolean): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.phase !== 'LOBBY') return err('INVALID_PHASE', 'Ready state can only be changed in the lobby')
    const changed = player.ready !== ready
    player.ready = ready

    const publicRoom = this.toPublicRoom(room)
    if (changed) this.hooks.onRoomState?.(publicRoom)
    return { ok: true, room: publicRoom }
  }

  setModelReady(socketId: string, modelReady: boolean): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    const changed = player.modelReady !== modelReady
    player.modelReady = modelReady

    const publicRoom = this.toPublicRoom(room)
    if (changed) this.hooks.onRoomState?.(publicRoom)
    return { ok: true, room: publicRoom }
  }

  startMatch(socketId: string): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.hostId !== player.id) return err('NOT_HOST', 'Only the host can start the match')
    if (room.phase !== 'LOBBY') return err('INVALID_PHASE', 'Match can only start from the lobby')

    const connected = room.players.filter(p => p.connected)
    if (connected.length < MIN_PLAYERS) {
      return err('NOT_ENOUGH_PLAYERS', `At least ${MIN_PLAYERS} connected players are required to start`)
    }
    if (connected.length > MAX_PLAYERS) {
      return err('ROOM_FULL', `At most ${MAX_PLAYERS} players are supported`)
    }
    if (modeRequiresAi(room.settings.mode) && connected.some(p => !p.modelReady)) {
      return err('MODELS_NOT_READY', 'Waiting for all players to finish loading DoodleNet')
    }
    if (connected.some(p => !p.ready)) {
      return err('PLAYERS_NOT_READY', 'Waiting for all players to be ready')
    }

    // Prune any disconnected lobby ghosts before round 1 starts.
    for (const p of room.players) {
      if (!p.connected) this.clearDisconnectTimer(p)
    }
    this.retainPlayers(room, connected)
    this.clearHintTimer(room)
    room.usedCategoryIds.clear()
    room.round = 0
    room.matchStartAt = this.clock.now()
    room.roundSummary = null
    room.turnOrder = []
    room.turnIndex = -1
    room.drawerId = null
    room.revealedIndices = []
    room.hintSchedule = []
    room.chatSeq = 0
    for (const p of room.players) {
      p.score = 0
      p.eliminated = false
      p.eliminatedRound = null
      p.solvedCount = 0
      p.solvedWordIds = []
      p.lastSkipAt = null
      p.offeredCategoryIds.clear()
    }

    if (room.settings.mode === 'time_attack') {
      this.startTimeAttack(room)
    } else if (room.settings.mode === 'skribbl') {
      this.startNextSkribblRound(room)
    } else {
      this.startNextRound(room)
    }
    return { ok: true, room: this.toPublicRoom(room) }
  }

  selectWord(socketId: string, payload: WordSelectPayload): AckResult<WordSelectAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.phase !== 'WORD_SELECTION') {
      return err('INVALID_PHASE', 'Words can only be selected during word selection')
    }
    if (room.settings.mode === 'skribbl' && player.id !== room.drawerId) {
      return err('INVALID_CHOICE', 'Only the current drawer can select a word')
    }
    if (player.eliminated) {
      return err('PLAYER_ELIMINATED', 'Eliminated players cannot select words')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (player.wordSelected) {
      return err('ALREADY_SELECTED', 'Word already selected for this round')
    }
    const offered = player.offers?.find(choice => choice.id === payload.categoryId)
    if (!offered) {
      return err('INVALID_CHOICE', 'Selected category is not in your private word offers')
    }

    player.selectedWord = offered
    player.wordSelected = true
    this.emitPrivate(room, player)

    if (this.allActiveSelected(room)) {
      this.enterCountdown(room)
    } else {
      this.hooks.onRoomState?.(this.toPublicRoom(room))
    }

    return { ok: true, round: room.round, selectedWord: offered }
  }

  skipWord(socketId: string, payload: WordSkipPayload): AckResult<WordSkipAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.settings.mode !== 'time_attack' || room.phase !== 'DRAWING') {
      return err('INVALID_PHASE', 'Word skip is only available during Time Attack drawing')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (player.eliminated || player.left) {
      return err('PLAYER_ELIMINATED', 'Inactive players cannot skip words')
    }

    const now = this.clock.now()
    if (player.lastSkipAt !== null && now - player.lastSkipAt < this.skipCooldownMs) {
      const waitMs = this.skipCooldownMs - (now - player.lastSkipAt)
      return err('SKIP_COOLDOWN', `Wait ${Math.ceil(waitMs / 1000)}s before skipping again`)
    }

    player.lastSkipAt = now
    const exclude = this.activeHeldCategoryIds(room)
    const nextWord = this.drawSingleWord(room, player, exclude)
    player.selectedWord = nextWord
    this.emitPrivate(room, player)

    return { ok: true, round: room.round, nextWord }
  }

  submitGuess(socketId: string, payload: GuessSubmitPayload): AckResult<GuessSubmitAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.settings.mode === 'skribbl') {
      return err('INVALID_PHASE', 'Use chat to guess in Skribbl mode')
    }
    if (room.phase !== 'DRAWING' || room.roundStartAt === null) {
      return err('INVALID_PHASE', 'Guesses are only accepted during the drawing phase')
    }
    if (player.eliminated) {
      return err('PLAYER_ELIMINATED', 'Eliminated players cannot submit guesses')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (room.settings.mode !== 'time_attack' && player.solved) {
      return err('ALREADY_SOLVED', 'Your drawing is already locked for this round')
    }
    if (!player.selectedWord) {
      return err('INVALID_PHASE', 'No target word assigned for this round')
    }

    const totalTicks = totalTicksForDuration(roundDurationForRound(room.settings, room.round))
    if (payload.tick < 1 || payload.tick > totalTicks) {
      return err('INVALID_TICK', `Tick must be between 1 and ${totalTicks}`)
    }

    const now = this.clock.now()
    const serverTick = Math.max(1, Math.floor((now - room.roundStartAt) / tickMs) + 1)
    if (payload.tick > serverTick + this.futureSkewToleranceTicks) {
      return err('FUTURE_TICK', `Tick ${payload.tick} is ahead of server tick ${serverTick}`)
    }
    if (payload.tick < serverTick - this.maxLatencyToleranceTicks) {
      return err('STALE_TICK', `Tick ${payload.tick} is too old relative to server tick ${serverTick}`)
    }
    if (payload.tick <= player.lastAcceptedTick) {
      return err('STALE_TICK', `Tick ${payload.tick} was already processed or is out of order`)
    }

    const qualifies = qualifiesForRound(
      { id: payload.categoryId, tick: payload.tick, confidence: payload.confidence },
      totalTicks
    )
    if (!qualifies) {
      return err('BELOW_THRESHOLD', 'Guess confidence does not meet the threshold for this tick')
    }

    player.lastAcceptedTick = payload.tick

    if (payload.categoryId !== player.selectedWord.id) {
      return {
        ok: true,
        round: room.round,
        tick: payload.tick,
        matched: false,
        solved: false,
        points: 0,
      }
    }

    if (room.settings.mode === 'time_attack') {
      const points = TIME_ATTACK_SOLVE_POINTS
      if (player.solvedWordIds.length < MAX_SOLVED_DRAWINGS) player.solvedWordIds.push(payload.categoryId)
      player.solvedCount += 1
      player.solvedTick = payload.tick
      player.roundPoints += points
      player.score += points

      const exclude = this.activeHeldCategoryIds(room)
      const nextWord = this.drawSingleWord(room, player, exclude)
      player.selectedWord = nextWord
      this.emitPrivate(room, player)

      this.hooks.onPlayerSolved?.({
        roomCode: room.code,
        round: room.round,
        playerId: player.id,
        solvedTick: payload.tick,
        points,
        solvedCount: player.solvedCount,
      })
      this.hooks.onRoomState?.(this.toPublicRoom(room))

      return {
        ok: true,
        round: room.round,
        tick: payload.tick,
        matched: true,
        solved: true,
        points,
        nextWord,
      }
    }

    const points = classicPoints(payload.tick, totalTicks)
    player.solved = true
    player.solvedTick = payload.tick
    player.roundPoints = points
    player.solvedCount += 1
    player.score += points

    this.hooks.onPlayerSolved?.({
      roomCode: room.code,
      round: room.round,
      playerId: player.id,
      solvedTick: payload.tick,
      points,
      solvedCount: player.solvedCount,
    })
    this.endAudiences(room, [player])

    if (this.allActiveSolved(room)) {
      this.finishRound(room, 'all_solved')
    } else {
      this.hooks.onRoomState?.(this.toPublicRoom(room))
    }

    return {
      ok: true,
      round: room.round,
      tick: payload.tick,
      matched: true,
      solved: true,
      points,
    }
  }

  sendChat(socketId: string, payload: ChatSendPayload): AckResult<ChatSendAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.settings.mode !== 'skribbl') {
      return err('INVALID_PHASE', 'Chat is only available in Skribbl mode')
    }
    if (player.left) {
      return err('NOT_IN_ROOM', 'Not currently in a room')
    }

    const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined
    const secretWord = drawer?.selectedWord ?? null

    if (room.phase === 'DRAWING' && drawer && secretWord) {
      const isDrawerOrSolved = player.id === drawer.id || player.solved
      if (isDrawerOrSolved) {
        if (containsSpoiler(payload.text, secretWord.label)) {
          this.emitPlayerChat(
            socketId,
            this.createChatMessage(room, 'system', "You can't share the secret word in chat.", {
              playerId: null,
              playerName: null,
              private: true,
            })
          )
          return { ok: true, outcome: 'blocked' }
        }
        // Route non-spoiler drawer/solved chat only to the drawer and solved players so unsolved guessers never get hints.
        const msg = this.createChatMessage(room, 'chat', payload.text, {
          playerId: player.id,
          playerName: player.name,
        })
        for (const p of room.players) {
          if (p.socketId && p.connected && !p.left && (p.id === drawer.id || p.solved)) {
            this.emitPlayerChat(p.socketId, msg)
          }
        }
        return { ok: true, outcome: 'chat' }
      }

      const verdict = evaluateSkribblGuess(payload.text, secretWord.label)
      if (verdict === 'exact') {
        const now = this.clock.now()
        const startAt = room.roundStartAt ?? now
        const endsAt = room.phaseEndsAt ?? startAt + roundDurationForRound(room.settings, room.round) * 1000
        const durationMs = Math.max(1, endsAt - startAt)
        const remainingMs = Math.max(0, endsAt - now)
        const totalTicks = totalTicksForDuration(roundDurationForRound(room.settings, room.round))
        const solvedTick = Math.min(totalTicks, Math.max(1, Math.floor((now - startAt) / tickMs) + 1))

        const totalGuessers = Math.max(
          1,
          room.players.filter(p => p.id !== drawer.id && !p.left && (p.connected || !p.graceExpired || p.solved)).length
        )
        const prevSolved = room.players.filter(p => p.id !== drawer.id && p.solved).length
        const guesserPts = skribblGuesserPoints(remainingMs, durationMs)
        const drawerBonus = skribblDrawerBonusDelta(prevSolved, prevSolved + 1, totalGuessers)

        player.solved = true
        player.solvedTick = solvedTick
        player.roundPoints += guesserPts
        player.solvedCount += 1
        player.score += guesserPts

        drawer.roundPoints += drawerBonus
        drawer.score += drawerBonus

        this.hooks.onPlayerSolved?.({
          roomCode: room.code,
          round: room.round,
          playerId: player.id,
          solvedTick,
          points: guesserPts,
          solvedCount: player.solvedCount,
        })
        this.hooks.onChatMessage?.(
          this.createChatMessage(room, 'correct', `${player.name} guessed the word!`, {
            playerId: player.id,
            playerName: player.name,
            points: guesserPts,
          })
        )

        if (this.allActiveSolved(room)) {
          this.finishRound(room, 'all_solved')
        } else {
          this.hooks.onRoomState?.(this.toPublicRoom(room))
        }
        return { ok: true, outcome: 'correct', points: guesserPts }
      }

      if (verdict === 'close') {
        this.emitPlayerChat(
          socketId,
          this.createChatMessage(room, 'close', `'${payload.text}' is close!`, {
            playerId: player.id,
            playerName: player.name,
            private: true,
          })
        )
        return { ok: true, outcome: 'close' }
      }

      this.hooks.onChatMessage?.(
        this.createChatMessage(room, 'chat', payload.text, {
          playerId: player.id,
          playerName: player.name,
        })
      )
      return { ok: true, outcome: 'chat' }
    }

    // Only the drawer is stopped: telling a guesser would confirm the word before the turn starts.
    if (room.phase === 'COUNTDOWN' && player.id === drawer?.id && secretWord && containsSpoiler(payload.text, secretWord.label)) {
      this.emitPlayerChat(
        socketId,
        this.createChatMessage(room, 'system', "You can't share the secret word in chat.", {
          playerId: null,
          playerName: null,
          private: true,
        })
      )
      return { ok: true, outcome: 'blocked' }
    }

    this.hooks.onChatMessage?.(
      this.createChatMessage(room, 'chat', payload.text, {
        playerId: player.id,
        playerName: player.name,
      })
    )
    return { ok: true, outcome: 'chat' }
  }

  watchPlayer(socketId: string, payload: DrawingWatchPayload): AckResult {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.settings.mode === 'time_attack' || room.settings.mode === 'skribbl' || room.phase !== 'DRAWING') {
      return err('INVALID_PHASE', 'Nobody can be watched right now')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (!player.solved && !player.eliminated) {
      return err('INVALID_PHASE', 'Finish your own drawing before you watch others')
    }
    const drawer = room.playersById.get(payload.playerId)
    if (!drawer || !isStillDrawing(drawer)) {
      return err('INVALID_CHOICE', 'That player is not drawing')
    }

    this.setWatching(room, player, drawer)
    return { ok: true }
  }

  /** Where this player's drawing belongs, if they may hand it in now. */
  acceptDrawing(
    socketId: string,
    payload: { round: number; categoryId: number }
  ): AckResult<{ code: string; playerId: string; roundStartAt: number }> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    const over = isRoundOver(room.phase)
    if ((room.phase !== 'DRAWING' && !over) || room.roundStartAt === null) {
      return err('INVALID_PHASE', 'There is no round to hand in a drawing for')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (over && this.clock.now() - (room.roundEndedAt ?? 0) > DRAWING_GRACE_MS) {
      return err('STALE_ROUND', 'The round ended too long ago')
    }
    const allowed =
      room.settings.mode === 'time_attack'
        ? player.solvedWordIds.includes(payload.categoryId)
        : room.settings.mode === 'skribbl'
          ? room.drawerId === player.id && player.selectedWord?.id === payload.categoryId
          : player.selectedWord?.id === payload.categoryId
    if (!allowed) return err('INVALID_CHOICE', 'That is not your word to hand in')

    return { ok: true, code: room.code, playerId: player.id, roundStartAt: room.roundStartAt }
  }

  /** The round whose drawings this player may see now. */
  openGallery(socketId: string): AckResult<{ code: string; roundStartAt: number | null; since?: number }> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { code, phase, roundStartAt, settings, matchStartAt } = resolved.room
    if (!isRoundOver(phase)) return err('INVALID_PHASE', 'Drawings stay hidden until the round is over')
    // One drawing per turn is too few for a final gallery, so Skribbl ends with the whole match.
    const wholeMatch = settings.mode === 'skribbl' && phase === 'GAME_RESULTS' && matchStartAt !== null
    return { ok: true, code, roundStartAt, ...(wholeMatch ? { since: matchStartAt } : {}) }
  }

  rematch(socketId: string): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.hostId !== player.id) return err('NOT_HOST', 'Only the host can start a rematch')
    if (room.phase !== 'GAME_RESULTS') return err('INVALID_PHASE', 'Rematch is only available after game results')

    this.clearPhaseTimer(room)
    this.clearHintTimer(room)
    for (const p of room.players) {
      if (!p.connected) this.clearDisconnectTimer(p)
    }
    this.retainPlayers(room, room.players.filter(p => p.connected))
    room.phase = 'LOBBY'
    room.round = 0
    room.matchStartAt = null
    room.phaseEndsAt = null
    room.roundStartAt = null
    room.roundSummary = null
    room.turnOrder = []
    room.turnIndex = -1
    room.drawerId = null
    room.revealedIndices = []
    room.hintSchedule = []
    room.chatSeq = 0
    room.usedCategoryIds.clear()

    for (const p of room.players) {
      p.score = 0
      p.left = false
      p.graceExpired = false
      p.ready = true
      p.offers = null
      p.offeredCategoryIds.clear()
      p.selectedWord = null
      p.wordSelected = false
      p.solved = false
      p.solvedTick = null
      p.roundPoints = 0
      p.eliminated = false
      p.eliminatedRound = null
      p.solvedCount = 0
      p.lastSkipAt = null
      p.lastAcceptedTick = 0
      this.emitPrivate(room, p)
    }

    const publicRoom = this.toPublicRoom(room)
    this.hooks.onRoomState?.(publicRoom)
    return { ok: true, room: publicRoom }
  }

  dispose(): void {
    for (const room of this.rooms.values()) {
      this.clearPhaseTimer(room)
      this.clearHintTimer(room)
      this.clearEmptyTimer(room)
      for (const player of room.players) {
        this.clearDisconnectTimer(player)
      }
    }
    this.rooms.clear()
    this.socketBindings.clear()
  }

  private startTimeAttack(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    room.round = 1
    room.roundSummary = null

    const roundOfferedIds = new Set<number>()
    for (const player of room.players) {
      player.offers = null
      player.wordSelected = !player.left
      player.solved = false
      player.solvedTick = null
      player.roundPoints = 0
      player.lastSkipAt = null
      player.lastAcceptedTick = 0
      player.selectedWord = player.left ? null : this.drawSingleWord(room, player, roundOfferedIds)
      this.emitPrivate(room, player)
    }

    const now = this.clock.now()
    const startAt = now + room.settings.countdownMs
    room.roundStartAt = startAt

    if (room.settings.countdownMs === 0) {
      this.enterDrawing(room)
      return
    }

    room.phase = 'COUNTDOWN'
    room.phaseEndsAt = startAt
    this.hooks.onRoomState?.(this.toPublicRoom(room))

    this.armPhaseTimer(room)
  }

  private startNextRound(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    room.round += 1
    room.phase = 'WORD_SELECTION'
    room.roundStartAt = null
    room.roundSummary = null
    room.phaseEndsAt = this.clock.now() + room.settings.wordSelectionMs

    const roundOfferedIds = new Set<number>()
    for (const player of room.players) {
      player.selectedWord = null
      player.wordSelected = false
      player.solved = false
      player.solvedTick = null
      player.roundPoints = 0
      player.lastAcceptedTick = 0
      player.offers =
        player.left || player.eliminated ? null : this.drawOffers(room, player, roundOfferedIds)
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))
    for (const player of room.players) {
      this.emitPrivate(room, player)
    }

    this.armPhaseTimer(room)
  }

  private startNextSkribblRound(room: InternalRoom): void {
    const seated = room.players.filter(p => this.isActivePlayer(p))
    if (seated.length < MIN_PLAYERS) {
      this.endSkribblMatch(room)
      return
    }
    room.round += 1
    room.turnOrder = seated.map(p => p.id)
    room.turnIndex = -1
    this.startNextSkribblTurn(room)
  }

  private startNextSkribblTurn(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    this.clearHintTimer(room)

    if (this.activeCount(room) < MIN_PLAYERS) {
      this.endSkribblMatch(room)
      return
    }

    let nextIndex = -1
    for (let i = room.turnIndex + 1; i < room.turnOrder.length; i++) {
      const candidate = room.playersById.get(room.turnOrder[i])
      if (candidate && this.isActivePlayer(candidate)) {
        nextIndex = i
        break
      }
    }

    if (nextIndex === -1) {
      if (room.round < room.settings.roundCount) {
        this.startNextSkribblRound(room)
        return
      }
      this.endSkribblMatch(room)
      return
    }

    room.turnIndex = nextIndex
    room.drawerId = room.turnOrder[nextIndex]
    room.phase = 'WORD_SELECTION'
    room.roundStartAt = null
    room.roundSummary = null
    room.revealedIndices = []
    room.hintSchedule = []
    room.phaseEndsAt = this.clock.now() + room.settings.wordSelectionMs

    const roundOfferedIds = new Set<number>()
    for (const player of room.players) {
      player.selectedWord = null
      player.wordSelected = false
      player.solved = false
      player.solvedTick = null
      player.roundPoints = 0
      player.lastAcceptedTick = 0
      player.offers = player.id === room.drawerId ? this.drawOffers(room, player, roundOfferedIds) : null
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))
    for (const player of room.players) {
      this.emitPrivate(room, player)
    }

    this.armPhaseTimer(room)
  }

  private endSkribblMatch(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    this.clearHintTimer(room)
    this.endSkribblAudience(room)
    room.phase = 'GAME_RESULTS'
    room.phaseEndsAt = null
    room.drawerId = null
    this.hooks.onRoomState?.(this.toPublicRoom(room))
  }

  private enterCountdown(room: InternalRoom): void {
    this.clearPhaseTimer(room)

    // Auto-pick from each remaining active player's private 3-word offer.
    for (const player of room.players) {
      if (!player.eliminated && !player.left && !player.wordSelected && player.offers) {
        const idx = Math.min(2, Math.floor(this.rng() * 3))
        player.selectedWord = player.offers[idx]
        player.wordSelected = true
        this.emitPrivate(room, player)
      }
    }

    const now = this.clock.now()
    const startAt = now + room.settings.countdownMs
    room.roundStartAt = startAt

    if (room.settings.countdownMs === 0) {
      this.enterDrawing(room)
      return
    }

    room.phase = 'COUNTDOWN'
    room.phaseEndsAt = startAt
    this.hooks.onRoomState?.(this.toPublicRoom(room))

    this.armPhaseTimer(room)
  }

  private enterDrawing(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    this.clearHintTimer(room)
    const now = this.clock.now()
    const roundStartAt = room.roundStartAt ?? now
    const totalTicks = totalTicksForDuration(roundDurationForRound(room.settings, room.round))
    const endsAt = roundStartAt + totalTicks * tickMs

    room.phase = 'DRAWING'
    room.roundStartAt = roundStartAt
    room.phaseEndsAt = endsAt

    if (room.settings.mode === 'skribbl') {
      const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined
      room.revealedIndices = []
      room.hintSchedule = drawer?.selectedWord
        ? buildHintSchedule(drawer.selectedWord.label, roundStartAt, endsAt - roundStartAt, this.rng)
        : []
      this.armHintTimer(room)
      this.hooks.onRoomState?.(this.toPublicRoom(room))
      if (drawer) {
        this.hooks.onChatMessage?.(
          this.createChatMessage(room, 'system', `${drawer.name} is drawing!`, {
            playerId: null,
            playerName: null,
          })
        )
      }
      this.syncSkribblAudience(room)
      this.armPhaseTimer(room)
      return
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))

    this.armPhaseTimer(room)
  }

  private applyBattleRoyaleElimination(room: InternalRoom): number {
    const roundPlayers = room.players.filter(p => !p.eliminated && !p.left)
    const leftContenders = room.players.filter(p => !p.eliminated && p.left)
    if (roundPlayers.length > 0) {
      for (const p of leftContenders) {
        p.eliminated = true
        p.eliminatedRound = room.round
      }
    }

    const solvedPlayers = roundPlayers.filter(p => p.solved)
    const unsolvedPlayers = roundPlayers.filter(p => !p.solved)

    if (unsolvedPlayers.length > 0 && solvedPlayers.length > 0) {
      for (const p of unsolvedPlayers) {
        p.eliminated = true
        p.eliminatedRound = room.round
      }
    } else if (unsolvedPlayers.length === 0 && roundPlayers.length > 1) {
      const targetCut = Math.max(1, Math.floor(roundPlayers.length * 0.25))
      const sortedDesc = [...solvedPlayers].sort((a, b) => (b.solvedTick ?? 0) - (a.solvedTick ?? 0))
      const cutTick = sortedDesc[targetCut - 1].solvedTick ?? 0
      let toEliminate = sortedDesc.filter(p => (p.solvedTick ?? 0) >= cutTick)
      if (toEliminate.length >= roundPlayers.length) {
        // Respect ties without wiping out everyone: only eliminate strictly slower than the tie group.
        toEliminate = sortedDesc.filter(p => (p.solvedTick ?? 0) > cutTick)
      }
      if (toEliminate.length > 0 && toEliminate.length < roundPlayers.length) {
        for (const p of toEliminate) {
          p.eliminated = true
          p.eliminatedRound = room.round
        }
      }
    }

    return room.players.filter(p => !p.eliminated && !p.left).length
  }

  private finishRound(room: InternalRoom, endedReason: 'all_solved' | 'timeout' | 'drawer_left'): void {
    this.clearPhaseTimer(room)
    this.clearHintTimer(room)
    room.roundEndedAt = this.clock.now()

    if (room.settings.mode === 'skribbl') {
      this.endSkribblAudience(room)
      const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined
      const word = drawer?.selectedWord ?? null

      room.roundSummary = {
        round: room.round,
        turn: Math.max(1, room.turnIndex + 1),
        totalTurns: room.turnOrder.length,
        ...(drawer ? { drawerId: drawer.id } : {}),
        word,
        endedReason,
        players: room.players.map(p => ({
          playerId: p.id,
          name: p.name,
          target: p.id === drawer?.id ? word : null,
          solved: p.solved,
          solvedTick: p.solvedTick,
          roundPoints: p.roundPoints,
          totalScore: p.score,
        })),
      }

      const notice =
        endedReason === 'drawer_left'
          ? `${drawer?.name ?? 'The drawer'} left the turn.${word ? ` The word was ${word.label}.` : ''}`
          : word
            ? `The word was ${word.label}!`
            : null
      if (notice) {
        this.hooks.onChatMessage?.(
          this.createChatMessage(room, 'system', notice, { playerId: null, playerName: null })
        )
      }

      if (this.activeCount(room) < MIN_PLAYERS) {
        room.phase = 'GAME_RESULTS'
        room.phaseEndsAt = null
        room.drawerId = null
        this.hooks.onRoomState?.(this.toPublicRoom(room))
        return
      }

      room.phase = 'ROUND_RESULTS'
      room.phaseEndsAt = this.clock.now() + room.settings.roundResultsMs
      this.hooks.onRoomState?.(this.toPublicRoom(room))
      this.armPhaseTimer(room)
      return
    }

    this.endAudiences(room, room.players)

    let battleRoyaleDone = false
    if (room.settings.mode === 'battle_royale') {
      const survivors = this.applyBattleRoyaleElimination(room)
      battleRoyaleDone = survivors <= 1 || room.round >= room.settings.roundCount
    }

    room.roundSummary = {
      round: room.round,
      endedReason,
      players: room.players.map(p => ({
        playerId: p.id,
        name: p.name,
        target: p.selectedWord,
        solved: room.settings.mode === 'time_attack' ? p.solvedCount > 0 : p.solved,
        solvedTick: p.solvedTick,
        roundPoints: p.roundPoints,
        totalScore: p.score,
        ...(room.settings.mode === 'battle_royale' ? { eliminated: p.eliminated } : {}),
      })),
    }

    if (room.settings.mode === 'time_attack' || battleRoyaleDone) {
      room.phase = 'GAME_RESULTS'
      room.phaseEndsAt = null
      this.hooks.onRoomState?.(this.toPublicRoom(room))
      return
    }

    room.phase = 'ROUND_RESULTS'
    room.phaseEndsAt = this.clock.now() + room.settings.roundResultsMs
    this.hooks.onRoomState?.(this.toPublicRoom(room))

    this.armPhaseTimer(room)
  }

  private afterPlayerDeparture(room: InternalRoom, explicitLeave: boolean): void {
    const connected = room.players.filter(p => p.connected)

    if (room.players.length === 0 || room.players.every(p => p.left)) {
      this.destroyRoom(room, 'empty')
      return
    }

    this.ensureConnectedHost(room)

    if (connected.length === 0) {
      this.scheduleEmptyRoomExpiry(room)
      this.hooks.onRoomState?.(this.toPublicRoom(room))
      return
    }

    if (room.settings.mode === 'skribbl') {
      const liveMatch = room.phase !== 'LOBBY' && room.phase !== 'GAME_RESULTS'
      const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined

      if (explicitLeave) {
        if (
          liveMatch &&
          drawer &&
          drawer.left &&
          (room.phase === 'WORD_SELECTION' || room.phase === 'COUNTDOWN' || room.phase === 'DRAWING')
        ) {
          this.finishRound(room, 'drawer_left')
          return
        }
        if (liveMatch && this.activeCount(room) < MIN_PLAYERS) {
          if (room.phase === 'ROUND_RESULTS') {
            this.endSkribblMatch(room)
          } else {
            this.finishRound(room, 'timeout')
          }
          return
        }
        if (room.phase === 'DRAWING') {
          this.syncSkribblAudience(room)
          if (this.allActiveSolved(room)) {
            this.finishRound(room, 'all_solved')
            return
          }
        }
      } else if (room.phase === 'DRAWING') {
        this.syncSkribblAudience(room)
      }

      this.hooks.onRoomState?.(this.toPublicRoom(room))
      return
    }

    if (explicitLeave) {
      const liveMatch = room.phase !== 'LOBBY' && room.phase !== 'GAME_RESULTS'
      if (
        liveMatch &&
        room.settings.mode === 'battle_royale' &&
        room.players.filter(p => !p.eliminated && !p.left).length <= 1
      ) {
        this.finishRound(room, 'timeout')
        return
      }

      if (room.phase === 'WORD_SELECTION' && this.allActiveSelected(room)) {
        this.enterCountdown(room)
        return
      }

      if (room.phase === 'DRAWING' && this.allActiveSolved(room)) {
        this.finishRound(room, 'all_solved')
        return
      }
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))
  }

  private scheduleEmptyRoomExpiry(room: InternalRoom): void {
    if (room.emptyAt !== null) return
    // An empty lobby must outlive its players' seats, or the seats are worth nothing.
    const ttlMs = room.phase === 'LOBBY' ? Math.max(this.lobbyGraceMs, this.emptyRoomTtlMs) : this.emptyRoomTtlMs
    room.emptyAt = this.clock.now() + ttlMs
    this.armEmptyTimer(room)
  }

  private destroyRoom(room: InternalRoom, reason: RoomClosedEvent['reason']): void {
    this.clearPhaseTimer(room)
    this.clearHintTimer(room)
    this.clearEmptyTimer(room)
    for (const player of room.players) {
      this.clearDisconnectTimer(player)
      if (player.socketId) {
        this.socketBindings.delete(player.socketId)
      }
    }
    this.rooms.delete(room.code)
    this.hooks.onRoomClosed?.({ roomCode: room.code, reason })
  }

  private ensureConnectedHost(room: InternalRoom): void {
    const host = room.playersById.get(room.hostId)
    if (host && host.connected) return
    const replacement = room.players.find(p => p.connected) ?? room.players[0]
    if (replacement) room.hostId = replacement.id
  }

  /** Includes anyone still within their time to reconnect. */
  private isActivePlayer(player: InternalPlayer): boolean {
    return !player.left && !player.eliminated && (player.connected || !player.graceExpired)
  }

  private activeCount(room: InternalRoom): number {
    return room.players.filter(p => this.isActivePlayer(p)).length
  }

  private allActiveSelected(room: InternalRoom): boolean {
    if (room.settings.mode === 'skribbl') {
      const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined
      return Boolean(drawer && drawer.wordSelected)
    }
    let hasActive = false
    for (const p of room.players) {
      if (!this.isActivePlayer(p)) continue
      hasActive = true
      if (!p.wordSelected) return false
    }
    return hasActive
  }

  private allActiveSolved(room: InternalRoom): boolean {
    if (room.settings.mode === 'time_attack') return false
    if (room.settings.mode === 'skribbl') {
      let hasGuesser = false
      for (const p of room.players) {
        if (p.id === room.drawerId || !this.isActivePlayer(p)) continue
        hasGuesser = true
        if (!p.solved) return false
      }
      return hasGuesser
    }
    let hasActive = false
    for (const p of room.players) {
      if (!this.isActivePlayer(p)) continue
      hasActive = true
      if (!p.solved) return false
    }
    return hasActive
  }

  private activeHeldCategoryIds(room: InternalRoom): Set<number> {
    const held = new Set<number>()
    for (const p of room.players) {
      if (!p.left && !p.eliminated && p.selectedWord) {
        held.add(p.selectedWord.id)
      }
    }
    return held
  }

  private sampleFromPool(pool: number[], count: number, out: number[]): number {
    const take = Math.min(count, pool.length)
    for (let i = 0; i < take; i++) {
      const swapIndex = i + Math.floor(this.rng() * (pool.length - i))
      const chosen = pool[swapIndex]
      pool[swapIndex] = pool[i]
      pool[i] = chosen
      out.push(chosen)
    }
    return take
  }

  private pickFairCategories(
    room: InternalRoom,
    player: InternalPlayer,
    excludeIds: Set<number>,
    count: number
  ): number[] {
    const tier1: number[] = [] // round-disjoint + player-unseen + globally unused
    const tier2: number[] = [] // round-disjoint + player-unseen + globally seen earlier
    let anyGlobalUnused = 0

    for (let id = 0; id < categories.length; id++) {
      if (excludeIds.has(id)) continue
      const globalUsed = room.usedCategoryIds.has(id)
      if (!globalUsed) anyGlobalUnused++
      if (player.offeredCategoryIds.has(id)) continue
      if (!globalUsed) tier1.push(id)
      else tier2.push(id)
    }

    const picked: number[] = []
    const take1 = this.sampleFromPool(tier1, count, picked)

    if (picked.length < count) {
      // Smoothly cycle the global pool once exhausted while keeping round-disjoint + player-fresh offers.
      if (anyGlobalUnused <= take1) {
        room.usedCategoryIds = new Set(excludeIds)
      }
      this.sampleFromPool(tier2, count - picked.length, picked)
    }

    if (picked.length < count) {
      // Only clear a player's personal history if fewer than `count` eligible words remain across all 345 categories.
      player.offeredCategoryIds.clear()
      const freshGlobal: number[] = []
      const seenGlobal: number[] = []
      for (let id = 0; id < categories.length; id++) {
        if (excludeIds.has(id) || picked.includes(id)) continue
        if (!room.usedCategoryIds.has(id)) freshGlobal.push(id)
        else seenGlobal.push(id)
      }
      this.sampleFromPool(freshGlobal, count - picked.length, picked)
      if (picked.length < count) {
        this.sampleFromPool(seenGlobal, count - picked.length, picked)
      }
    }

    for (const id of picked) {
      excludeIds.add(id)
      player.offeredCategoryIds.add(id)
      room.usedCategoryIds.add(id)
    }

    return picked
  }

  private drawOffers(room: InternalRoom, player: InternalPlayer, roundOfferedIds: Set<number>): Offers {
    const picked = this.pickFairCategories(room, player, roundOfferedIds, 3)
    return offers([picked[0], picked[1], picked[2]])
  }

  private drawSingleWord(room: InternalRoom, player: InternalPlayer, excludeIds: Set<number>): Choice {
    const [id] = this.pickFairCategories(room, player, excludeIds, 1)
    return { id, label: categories[id] }
  }

  private addPlayer(room: InternalRoom, player: InternalPlayer): void {
    room.players.push(player)
    room.playersById.set(player.id, player)
  }

  private removePlayer(room: InternalRoom, playerId: string): void {
    room.playersById.delete(playerId)
    room.players = room.players.filter(p => p.id !== playerId)
  }

  private retainPlayers(room: InternalRoom, kept: InternalPlayer[]): void {
    room.players = kept
    room.playersById.clear()
    for (const p of kept) room.playersById.set(p.id, p)
  }

  private createPlayer(socketId: string, name: string, look?: Look): InternalPlayer {
    return {
      id: `p${this.nextPlayerSeq++}`,
      socketId,
      reconnectToken: this.tokenFactory(),
      name,
      ...(look && { look }),
      score: 0,
      connected: true,
      left: false,
      graceExpired: false,
      ready: true,
      modelReady: false,
      offers: null,
      offeredCategoryIds: new Set(),
      selectedWord: null,
      wordSelected: false,
      solved: false,
      solvedTick: null,
      roundPoints: 0,
      eliminated: false,
      eliminatedRound: null,
      solvedCount: 0,
      solvedWordIds: [],
      lastSkipAt: null,
      lastAcceptedTick: 0,
      watching: null,
      disconnectAt: null,
      disconnectTimer: null,
    }
  }

  private resolveSocket(socketId: string): { room: InternalRoom; player: InternalPlayer } | null {
    const binding = this.socketBindings.get(socketId)
    if (!binding) return null
    const room = this.rooms.get(binding.roomCode)
    if (!room) {
      this.socketBindings.delete(socketId)
      return null
    }
    const player = room.playersById.get(binding.playerId)
    if (!player) {
      this.socketBindings.delete(socketId)
      return null
    }
    return { room, player }
  }

  private generateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 64; attempt++) {
      let code = ''
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(this.rng() * ROOM_CODE_ALPHABET.length)]
      }
      if (!this.rooms.has(code)) return code
    }
    throw new Error('Unable to allocate unique room code')
  }

  private emitPrivate(room: InternalRoom, player: InternalPlayer): void {
    if (!player.socketId) return
    const payload: PrivatePlayerState = {
      roomCode: room.code,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
      round: room.round,
      ...(room.settings.mode === 'skribbl' ? { turn: Math.max(0, room.turnIndex + 1) } : {}),
    }
    if (player.offers) payload.offers = player.offers
    if (player.selectedWord) payload.selectedWord = player.selectedWord
    this.hooks.onPlayerPrivate?.(player.socketId, payload)
  }

  private createChatMessage(
    room: InternalRoom,
    kind: ChatMessageKind,
    text: string,
    opts: { playerId: string | null; playerName: string | null; private?: boolean; points?: number }
  ): ChatMessageEvent {
    const turn = Math.max(0, room.turnIndex + 1)
    return {
      id: `${room.round}:${turn}:${++room.chatSeq}`,
      roomCode: room.code,
      round: room.round,
      turn,
      kind,
      playerId: opts.playerId,
      playerName: opts.playerName,
      text,
      ...(opts.private ? { private: true } : {}),
      ...(opts.points !== undefined ? { points: opts.points } : {}),
      at: this.clock.now(),
    }
  }

  private emitPlayerChat(socketId: string, event: ChatMessageEvent): void {
    this.hooks.onPlayerChatMessage?.(socketId, event)
  }

  private syncSkribblAudience(room: InternalRoom): void {
    if (room.settings.mode !== 'skribbl' || room.phase !== 'DRAWING' || !room.drawerId) return
    const drawer = room.playersById.get(room.drawerId)
    if (!drawer || !drawer.socketId) return
    const watchers = room.players.flatMap(p =>
      p.id !== drawer.id && p.connected && !p.left && p.socketId ? [p.socketId] : []
    )
    this.hooks.onAudience?.(drawer.socketId, { playerId: drawer.id, round: room.round, watchers })
  }

  private endSkribblAudience(room: InternalRoom): void {
    if (!room.drawerId) return
    const drawer = room.playersById.get(room.drawerId)
    if (!drawer || !drawer.socketId) return
    this.hooks.onAudience?.(drawer.socketId, { playerId: drawer.id, round: room.round, watchers: [] })
  }

  private nextSkribblDrawerId(room: InternalRoom): string | null {
    if (room.phase !== 'ROUND_RESULTS') return null
    const seated = room.players.filter(p => this.isActivePlayer(p))
    if (seated.length < MIN_PLAYERS) return null
    for (let i = room.turnIndex + 1; i < room.turnOrder.length; i++) {
      const candidate = room.playersById.get(room.turnOrder[i])
      if (candidate && this.isActivePlayer(candidate)) return candidate.id
    }
    if (room.round < room.settings.roundCount) return seated[0].id
    return null
  }

  private setWatching(room: InternalRoom, watcher: InternalPlayer, drawer: InternalPlayer | null): void {
    const previous = watcher.watching ? room.playersById.get(watcher.watching) : undefined
    watcher.watching = drawer?.id ?? null
    if (previous && previous !== drawer) this.emitAudience(room, previous)
    if (drawer) this.emitAudience(room, drawer)
  }

  private endAudiences(room: InternalRoom, drawers: InternalPlayer[]): void {
    for (const drawer of drawers) {
      const watchers = room.players.filter(p => p.watching === drawer.id)
      if (watchers.length === 0) continue
      for (const watcher of watchers) watcher.watching = null
      this.emitAudience(room, drawer)
    }
  }

  private emitAudience(room: InternalRoom, drawer: InternalPlayer): void {
    if (!drawer.socketId) return
    const watchers = room.players.flatMap(p => (p.watching === drawer.id && p.socketId ? [p.socketId] : []))
    this.hooks.onAudience?.(drawer.socketId, { playerId: drawer.id, round: room.round, watchers })
  }

  private toPublicRoom(room: InternalRoom): PublicRoomState {
    const players: PublicPlayerState[] = room.players.map(p => ({
      id: p.id,
      name: p.name,
      ...(p.look && { look: p.look }),
      score: p.score,
      connected: p.connected,
      ready: p.ready,
      modelReady: p.modelReady,
      wordSelected: p.wordSelected,
      solved: p.solved,
      solvedTick: p.solvedTick,
      roundPoints: p.roundPoints,
      eliminated: p.eliminated,
      eliminatedRound: p.eliminatedRound,
      solvedCount: p.solvedCount,
    }))

    const effectiveRound = Math.max(1, room.round)
    const durationSec = roundDurationForRound(room.settings, effectiveRound)

    let skribbl: SkribblRoomState | undefined
    if (room.settings.mode === 'skribbl') {
      const drawer = room.drawerId ? room.playersById.get(room.drawerId) : undefined
      const word = drawer?.selectedWord?.label ?? null
      let wordHint: string | null = null
      if (word) {
        if (room.phase === 'COUNTDOWN' || room.phase === 'DRAWING') {
          wordHint = maskWord(word, room.revealedIndices)
        } else if (room.phase === 'ROUND_RESULTS') {
          wordHint = word
        }
      }
      skribbl = {
        drawerId: room.phase === 'LOBBY' || room.phase === 'GAME_RESULTS' ? null : room.drawerId,
        turn: room.phase === 'LOBBY' ? 0 : Math.max(0, room.turnIndex + 1),
        totalTurns: room.phase === 'LOBBY' ? 0 : room.turnOrder.length,
        wordHint,
        wordLengths: wordHint !== null ? wordHintLengths(wordHint) : null,
        nextDrawerId: this.nextSkribblDrawerId(room),
      }
    }

    return {
      code: room.code,
      rev: room.rev,
      phase: room.phase,
      hostId: room.hostId,
      settings: { ...room.settings },
      round: room.round,
      totalRounds: room.settings.mode === 'time_attack' ? 1 : room.settings.roundCount,
      totalTicks: totalTicksForDuration(durationSec),
      phaseEndsAt: room.phaseEndsAt,
      roundStartAt: room.roundStartAt,
      players,
      roundSummary: room.roundSummary,
      leaderboard: sortLeaderboard(
        players.map(p => ({
          id: p.id,
          name: p.name,
          score: p.score,
          eliminated: p.eliminated,
          eliminatedRound: p.eliminatedRound,
          solvedCount: p.solvedCount,
        })),
        room.settings.mode
      ),
      ...(skribbl ? { skribbl } : {}),
    }
  }

  private armPhaseTimer(room: InternalRoom): void {
    if (room.phaseEndsAt === null) return
    room.phaseTimer = this.clock.setTimeout(() => {
      room.phaseTimer = null
      this.endPhase(room)
    }, Math.max(0, room.phaseEndsAt - this.clock.now()))
  }

  private endPhase(room: InternalRoom): void {
    if (room.phase === 'WORD_SELECTION') this.enterCountdown(room)
    else if (room.phase === 'COUNTDOWN') this.enterDrawing(room)
    else if (room.phase === 'DRAWING') this.finishRound(room, 'timeout')
    else if (room.phase === 'ROUND_RESULTS') {
      if (room.settings.mode === 'skribbl') {
        this.startNextSkribblTurn(room)
        return
      }
      if (room.round < room.settings.roundCount) {
        this.startNextRound(room)
        return
      }
      room.phase = 'GAME_RESULTS'
      room.phaseEndsAt = null
      this.hooks.onRoomState?.(this.toPublicRoom(room))
    }
  }

  private armHintTimer(room: InternalRoom): void {
    this.clearHintTimer(room)
    if (room.settings.mode !== 'skribbl' || room.phase !== 'DRAWING') return
    const revealed = new Set(room.revealedIndices)
    const next = room.hintSchedule.find(item => !revealed.has(item.index))
    if (!next) return
    room.hintTimer = this.clock.setTimeout(() => {
      room.hintTimer = null
      if (room.settings.mode !== 'skribbl' || room.phase !== 'DRAWING') return
      const now = this.clock.now()
      let changed = false
      for (const item of room.hintSchedule) {
        if (item.at <= now && !room.revealedIndices.includes(item.index)) {
          room.revealedIndices.push(item.index)
          changed = true
        }
      }
      if (changed) this.hooks.onRoomState?.(this.toPublicRoom(room))
      this.armHintTimer(room)
    }, Math.max(0, next.at - this.clock.now()))
  }

  private clearHintTimer(room: InternalRoom): void {
    if (room.hintTimer !== null) {
      this.clock.clearTimeout(room.hintTimer)
      room.hintTimer = null
    }
  }

  private armEmptyTimer(room: InternalRoom): void {
    if (room.emptyAt === null) return
    room.emptyTimer = this.clock.setTimeout(() => {
      this.clearEmptyTimer(room)
      if (room.players.every(p => !p.connected)) this.destroyRoom(room, 'expired')
    }, Math.max(0, room.emptyAt - this.clock.now()))
  }

  private armDisconnectTimer(room: InternalRoom, player: InternalPlayer): void {
    if (player.disconnectAt === null) return
    player.disconnectTimer = this.clock.setTimeout(() => {
      this.clearDisconnectTimer(player)
      if (player.connected) return
      if (room.phase === 'LOBBY') {
        this.removePlayer(room, player.id)
        if (room.players.length === 0) {
          this.destroyRoom(room, 'empty')
          return
        }
        this.ensureConnectedHost(room)
        this.hooks.onRoomState?.(this.toPublicRoom(room))
        return
      }
      player.graceExpired = true
      if (room.settings.mode === 'skribbl') {
        if (
          player.id === room.drawerId &&
          (room.phase === 'WORD_SELECTION' || room.phase === 'COUNTDOWN' || room.phase === 'DRAWING')
        ) {
          this.finishRound(room, 'drawer_left')
          return
        }
        const liveMatch = room.phase !== 'GAME_RESULTS'
        if (liveMatch && this.activeCount(room) < MIN_PLAYERS) {
          if (room.phase === 'ROUND_RESULTS') this.endSkribblMatch(room)
          else this.finishRound(room, 'timeout')
          return
        }
        if (room.phase === 'DRAWING' && this.allActiveSolved(room)) {
          this.finishRound(room, 'all_solved')
        }
        return
      }
      if (room.phase === 'WORD_SELECTION' && this.allActiveSelected(room)) {
        this.enterCountdown(room)
      } else if (room.phase === 'DRAWING' && this.allActiveSolved(room)) {
        this.finishRound(room, 'all_solved')
      }
    }, Math.max(0, player.disconnectAt - this.clock.now()))
  }

  private clearPhaseTimer(room: InternalRoom): void {
    if (room.phaseTimer !== null) {
      this.clock.clearTimeout(room.phaseTimer)
      room.phaseTimer = null
    }
  }

  private clearEmptyTimer(room: InternalRoom): void {
    room.emptyAt = null
    if (room.emptyTimer !== null) {
      this.clock.clearTimeout(room.emptyTimer)
      room.emptyTimer = null
    }
  }

  private clearDisconnectTimer(player: InternalPlayer): void {
    player.disconnectAt = null
    if (player.disconnectTimer !== null) {
      this.clock.clearTimeout(player.disconnectTimer)
      player.disconnectTimer = null
    }
  }
}
