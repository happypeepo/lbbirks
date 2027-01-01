import { randomBytes } from 'node:crypto'
import { categories, offers, tickMs, type Choice, type Offers } from '../../../packages/shared/game.ts'
import { classicPoints, qualifiesForRound, sortLeaderboard } from '../../../packages/shared/scoring.ts'
import {
  DEFAULT_MATCH_SETTINGS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  totalTicksForDuration,
  type GamePhase,
  type MatchSettings,
  type PrivatePlayerState,
  type PublicPlayerState,
  type PublicRoomState,
  type RoundSummary,
} from '../../../packages/shared/state.ts'
import type {
  AckResult,
  ClockSyncAck,
  ErrorCode,
  GuessSubmitAck,
  GuessSubmitPayload,
  PlayerSolvedEvent,
  RoomClosedEvent,
  RoomSessionAck,
  RoomStateAck,
  WordSelectAck,
  WordSelectPayload,
} from '../../../packages/shared/protocol.ts'
import { systemClock, type Clock, type TimerHandle } from './clock.ts'

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE_LENGTH = 6

export type EngineHooks = {
  onRoomState?: (room: PublicRoomState) => void
  onPlayerPrivate?: (socketId: string, state: PrivatePlayerState) => void
  onPlayerSolved?: (event: PlayerSolvedEvent) => void
  onRoomClosed?: (event: RoomClosedEvent) => void
  onSocketDetached?: (socketId: string, roomCode: string) => void
}

export type EngineOptions = {
  clock?: Clock
  rng?: () => number
  tokenFactory?: () => string
  futureSkewToleranceTicks?: number
  maxLatencyToleranceTicks?: number
  disconnectGraceMs?: number
  emptyRoomTtlMs?: number
  hooks?: EngineHooks
}

type InternalPlayer = {
  id: string
  socketId: string | null
  reconnectToken: string
  name: string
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
  lastAcceptedTick: number
  disconnectTimer: TimerHandle | null
}

type InternalRoom = {
  code: string
  phase: GamePhase
  hostId: string
  settings: MatchSettings
  round: number
  phaseEndsAt: number | null
  roundStartAt: number | null
  players: InternalPlayer[]
  playersById: Map<string, InternalPlayer>
  usedCategoryIds: Set<number>
  roundSummary: RoundSummary | null
  phaseTimer: TimerHandle | null
  emptyTimer: TimerHandle | null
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
  private readonly emptyRoomTtlMs: number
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
    this.emptyRoomTtlMs = options.emptyRoomTtlMs ?? 60_000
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

  clockSync(clientSentAt: number): AckResult<ClockSyncAck> {
    return { ok: true, serverTime: this.clock.now(), clientSentAt }
  }

  createRoom(
    socketId: string,
    name: string,
    partialSettings?: Partial<MatchSettings>
  ): AckResult<RoomSessionAck> {
    if (this.socketBindings.has(socketId)) {
      this.leaveRoom(socketId)
    }

    const code = this.generateUniqueRoomCode()
    const settings = mergeSettings(DEFAULT_MATCH_SETTINGS, partialSettings)
    const player = this.createPlayer(socketId, name)

    const room: InternalRoom = {
      code,
      phase: 'LOBBY',
      hostId: player.id,
      settings,
      round: 0,
      phaseEndsAt: null,
      roundStartAt: null,
      players: [player],
      playersById: new Map([[player.id, player]]),
      usedCategoryIds: new Set(),
      roundSummary: null,
      phaseTimer: null,
      emptyTimer: null,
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

  joinRoom(socketId: string, code: string, name: string): AckResult<RoomSessionAck> {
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
    const player = this.createPlayer(socketId, name)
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

    player.socketId = socketId
    player.connected = true
    player.graceExpired = false
    this.socketBindings.set(socketId, { roomCode: room.code, playerId: player.id })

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
    this.clearDisconnectTimer(player)
    this.socketBindings.delete(socketId)
    player.socketId = null
    this.hooks.onSocketDetached?.(socketId, room.code)

    if (room.phase === 'LOBBY' || room.phase === 'GAME_RESULTS') {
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
    this.socketBindings.delete(socketId)
    player.socketId = null
    player.connected = false
    player.graceExpired = false

    this.clearDisconnectTimer(player)
    player.disconnectTimer = this.clock.setTimeout(() => {
      player.disconnectTimer = null
      if (player.connected || !this.rooms.has(room.code)) return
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
      if (room.phase === 'WORD_SELECTION' && this.allActiveSelected(room)) {
        this.enterCountdown(room)
        return
      }
      if (room.phase === 'DRAWING' && this.allActiveSolved(room)) {
        this.finishRound(room, 'all_solved')
      }
    }, this.disconnectGraceMs)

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
    if (connected.some(p => !p.modelReady)) {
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
    room.usedCategoryIds.clear()
    room.round = 0
    room.roundSummary = null
    for (const p of room.players) {
      p.score = 0
      p.offeredCategoryIds.clear()
    }

    this.startNextRound(room)
    return { ok: true, room: this.toPublicRoom(room) }
  }

  selectWord(socketId: string, payload: WordSelectPayload): AckResult<WordSelectAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.phase !== 'WORD_SELECTION') {
      return err('INVALID_PHASE', 'Words can only be selected during word selection')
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

  submitGuess(socketId: string, payload: GuessSubmitPayload): AckResult<GuessSubmitAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.phase !== 'DRAWING' || room.roundStartAt === null) {
      return err('INVALID_PHASE', 'Guesses are only accepted during the drawing phase')
    }
    if (payload.round !== room.round) {
      return err('STALE_ROUND', `Expected round ${room.round}, received ${payload.round}`)
    }
    if (player.solved) {
      return err('ALREADY_SOLVED', 'Your drawing is already locked for this round')
    }
    if (!player.selectedWord) {
      return err('INVALID_PHASE', 'No target word assigned for this round')
    }

    const totalTicks = totalTicksForDuration(room.settings.roundDurationSec)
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

    const points = classicPoints(payload.tick, totalTicks)
    player.solved = true
    player.solvedTick = payload.tick
    player.roundPoints = points
    player.score += points

    this.hooks.onPlayerSolved?.({
      roomCode: room.code,
      round: room.round,
      playerId: player.id,
      solvedTick: payload.tick,
      points,
    })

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

  rematch(socketId: string): AckResult<RoomStateAck> {
    const resolved = this.resolveSocket(socketId)
    if (!resolved) return err('NOT_IN_ROOM', 'Not currently in a room')
    const { room, player } = resolved

    if (room.hostId !== player.id) return err('NOT_HOST', 'Only the host can start a rematch')
    if (room.phase !== 'GAME_RESULTS') return err('INVALID_PHASE', 'Rematch is only available after game results')

    this.clearPhaseTimer(room)
    for (const p of room.players) {
      if (!p.connected) this.clearDisconnectTimer(p)
    }
    this.retainPlayers(room, room.players.filter(p => p.connected))
    room.phase = 'LOBBY'
    room.round = 0
    room.phaseEndsAt = null
    room.roundStartAt = null
    room.roundSummary = null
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
      this.clearEmptyTimer(room)
      for (const player of room.players) {
        this.clearDisconnectTimer(player)
      }
    }
    this.rooms.clear()
    this.socketBindings.clear()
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
      player.offers = player.left ? null : this.drawOffers(room, player, roundOfferedIds)
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))
    for (const player of room.players) {
      this.emitPrivate(room, player)
    }

    const expectedRound = room.round
    room.phaseTimer = this.clock.setTimeout(() => {
      room.phaseTimer = null
      if (!this.rooms.has(room.code) || room.phase !== 'WORD_SELECTION' || room.round !== expectedRound) {
        return
      }
      this.enterCountdown(room)
    }, room.settings.wordSelectionMs)
  }

  private enterCountdown(room: InternalRoom): void {
    this.clearPhaseTimer(room)

    // Auto-pick from each remaining player's private 3-word offer.
    for (const player of room.players) {
      if (!player.wordSelected && player.offers) {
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

    const expectedRound = room.round
    room.phaseTimer = this.clock.setTimeout(() => {
      room.phaseTimer = null
      if (!this.rooms.has(room.code) || room.phase !== 'COUNTDOWN' || room.round !== expectedRound) {
        return
      }
      this.enterDrawing(room)
    }, room.settings.countdownMs)
  }

  private enterDrawing(room: InternalRoom): void {
    this.clearPhaseTimer(room)
    const now = this.clock.now()
    const roundStartAt = room.roundStartAt ?? now
    const totalTicks = totalTicksForDuration(room.settings.roundDurationSec)
    const endsAt = roundStartAt + totalTicks * tickMs

    room.phase = 'DRAWING'
    room.roundStartAt = roundStartAt
    room.phaseEndsAt = endsAt

    this.hooks.onRoomState?.(this.toPublicRoom(room))

    const expectedRound = room.round
    room.phaseTimer = this.clock.setTimeout(() => {
      room.phaseTimer = null
      if (!this.rooms.has(room.code) || room.phase !== 'DRAWING' || room.round !== expectedRound) {
        return
      }
      this.finishRound(room, 'timeout')
    }, Math.max(0, endsAt - now))
  }

  private finishRound(room: InternalRoom, endedReason: 'all_solved' | 'timeout'): void {
    this.clearPhaseTimer(room)

    room.phase = 'ROUND_RESULTS'
    room.phaseEndsAt = this.clock.now() + room.settings.roundResultsMs
    room.roundSummary = {
      round: room.round,
      endedReason,
      players: room.players.map(p => ({
        playerId: p.id,
        name: p.name,
        target: p.selectedWord,
        solved: p.solved,
        solvedTick: p.solvedTick,
        roundPoints: p.roundPoints,
        totalScore: p.score,
      })),
    }

    this.hooks.onRoomState?.(this.toPublicRoom(room))

    const expectedRound = room.round
    room.phaseTimer = this.clock.setTimeout(() => {
      room.phaseTimer = null
      if (!this.rooms.has(room.code) || room.phase !== 'ROUND_RESULTS' || room.round !== expectedRound) {
        return
      }
      if (room.round < room.settings.roundCount) {
        this.startNextRound(room)
      } else {
        room.phase = 'GAME_RESULTS'
        room.phaseEndsAt = null
        this.hooks.onRoomState?.(this.toPublicRoom(room))
      }
    }, room.settings.roundResultsMs)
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

    if (explicitLeave) {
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
    if (room.emptyTimer !== null) return
    room.emptyTimer = this.clock.setTimeout(() => {
      room.emptyTimer = null
      if (!this.rooms.has(room.code)) return
      if (room.players.every(p => !p.connected)) {
        this.destroyRoom(room, 'expired')
      }
    }, this.emptyRoomTtlMs)
  }

  private destroyRoom(room: InternalRoom, reason: RoomClosedEvent['reason']): void {
    this.clearPhaseTimer(room)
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

  private isActivePlayer(player: InternalPlayer): boolean {
    return !player.left && (player.connected || !player.graceExpired)
  }

  private allActiveSelected(room: InternalRoom): boolean {
    let hasActive = false
    for (const p of room.players) {
      if (!this.isActivePlayer(p)) continue
      hasActive = true
      if (!p.wordSelected) return false
    }
    return hasActive
  }

  private allActiveSolved(room: InternalRoom): boolean {
    let hasActive = false
    for (const p of room.players) {
      if (!this.isActivePlayer(p)) continue
      hasActive = true
      if (!p.solved) return false
    }
    return hasActive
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

  private drawOffers(room: InternalRoom, player: InternalPlayer, roundOfferedIds: Set<number>): Offers {
    const tier1: number[] = [] // round-disjoint + player-unseen + globally unused
    const tier2: number[] = [] // round-disjoint + player-unseen + globally seen earlier
    let anyGlobalUnused = 0

    for (let id = 0; id < categories.length; id++) {
      if (roundOfferedIds.has(id)) continue
      const globalUsed = room.usedCategoryIds.has(id)
      if (!globalUsed) anyGlobalUnused++
      if (player.offeredCategoryIds.has(id)) continue
      if (!globalUsed) tier1.push(id)
      else tier2.push(id)
    }

    const picked: number[] = []
    const take1 = this.sampleFromPool(tier1, 3, picked)

    if (picked.length < 3) {
      // Smoothly cycle the global pool once exhausted while keeping round-disjoint + player-fresh offers.
      if (anyGlobalUnused <= take1) {
        room.usedCategoryIds = new Set(roundOfferedIds)
      }
      this.sampleFromPool(tier2, 3 - picked.length, picked)
    }

    if (picked.length < 3) {
      // Only clear a player's personal history if fewer than 3 eligible words remain across all 345 categories.
      player.offeredCategoryIds.clear()
      const freshGlobal: number[] = []
      const seenGlobal: number[] = []
      for (let id = 0; id < categories.length; id++) {
        if (roundOfferedIds.has(id) || picked.includes(id)) continue
        if (!room.usedCategoryIds.has(id)) freshGlobal.push(id)
        else seenGlobal.push(id)
      }
      this.sampleFromPool(freshGlobal, 3 - picked.length, picked)
      if (picked.length < 3) {
        this.sampleFromPool(seenGlobal, 3 - picked.length, picked)
      }
    }

    for (const id of picked) {
      roundOfferedIds.add(id)
      player.offeredCategoryIds.add(id)
      room.usedCategoryIds.add(id)
    }

    return offers([picked[0], picked[1], picked[2]])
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

  private createPlayer(socketId: string, name: string): InternalPlayer {
    return {
      id: `p${this.nextPlayerSeq++}`,
      socketId,
      reconnectToken: this.tokenFactory(),
      name,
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
      lastAcceptedTick: 0,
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
    }
    if (player.offers) payload.offers = player.offers
    if (player.selectedWord) payload.selectedWord = player.selectedWord
    this.hooks.onPlayerPrivate?.(player.socketId, payload)
  }

  private toPublicRoom(room: InternalRoom): PublicRoomState {
    const players: PublicPlayerState[] = room.players.map(p => ({
      id: p.id,
      name: p.name,
      score: p.score,
      connected: p.connected,
      ready: p.ready,
      modelReady: p.modelReady,
      wordSelected: p.wordSelected,
      solved: p.solved,
      solvedTick: p.solvedTick,
      roundPoints: p.roundPoints,
    }))

    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      settings: { ...room.settings },
      round: room.round,
      totalRounds: room.settings.roundCount,
      totalTicks: totalTicksForDuration(room.settings.roundDurationSec),
      phaseEndsAt: room.phaseEndsAt,
      roundStartAt: room.roundStartAt,
      players,
      roundSummary: room.roundSummary,
      leaderboard: sortLeaderboard(players.map(p => ({ id: p.id, name: p.name, score: p.score }))),
    }
  }

  private clearPhaseTimer(room: InternalRoom): void {
    if (room.phaseTimer !== null) {
      this.clock.clearTimeout(room.phaseTimer)
      room.phaseTimer = null
    }
  }

  private clearEmptyTimer(room: InternalRoom): void {
    if (room.emptyTimer !== null) {
      this.clock.clearTimeout(room.emptyTimer)
      room.emptyTimer = null
    }
  }

  private clearDisconnectTimer(player: InternalPlayer): void {
    if (player.disconnectTimer !== null) {
      this.clock.clearTimeout(player.disconnectTimer)
      player.disconnectTimer = null
    }
  }
}
