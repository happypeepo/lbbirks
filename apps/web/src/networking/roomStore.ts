import type { Look } from '../../../../packages/shared/avatar.ts'
import { addDrawing, type RoundDrawing } from '../../../../packages/shared/drawings.ts'
import type { SharedStroke } from '../../../../packages/shared/strokes.ts'
import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client'
import {
  SOCKET_PATH,
  type AckResult,
  type ChatMessageEvent,
  type ChatSendAck,
  type ClientToServerEvents,
  type ClockSyncAck,
  type DrawingListAck,
  type DrawingLiveEvent,
  type DrawingSharePayload,
  type DrawingWatchedEvent,
  type DrawingWatchPayload,
  type ErrorCode,
  type GuessSubmitAck,
  type GuessSubmitPayload,
  type PlayerSolvedEvent,
  type RoomSessionAck,
  type RoomStateAck,
  type ServerConfigEvent,
  type ServerToClientEvents,
  type WordSelectAck,
  type WordSkipAck,
} from '../../../../packages/shared/protocol.ts'
import type {
  MatchSettings,
  PrivatePlayerState,
  PublicRoomState,
} from '../../../../packages/shared/state.ts'
import { ClockSync, type ClockSyncSnapshot } from './clockSync.ts'

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

export type StoredSession = {
  code: string
  playerId: string
  reconnectToken: string
}

export type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type RoomStoreSnapshot = {
  connection: ConnectionStatus
  config: ServerConfigEvent | null
  room: PublicRoomState | null
  privateState: PrivatePlayerState | null
  playerId: string | null
  reconnectToken: string | null
  storedSession: StoredSession | null
  lastSolved: PlayerSolvedEvent | null
  /** Finished drawings of the latest round whose gallery opened. */
  drawings: readonly RoundDrawing[]
  /** Set while someone watches this player draw. A new object means: send the drawing again. */
  watched: DrawingWatchedEvent | null
  /** The latest drawing of the player being watched. */
  liveDrawing: DrawingLiveEvent | null
  /** Skribbl chat & guess messages (capped to the latest 200 entries). */
  chatMessages: readonly ChatMessageEvent[]
  lastError: { code: ErrorCode; message: string } | null
  clock: ClockSyncSnapshot
}

export type RoomStoreOptions = {
  url?: string
  socketOptions?: Partial<ManagerOptions & SocketOptions>
  autoConnect?: boolean
  autoReconnectSession?: boolean
  storage?: StorageLike | null
  storageKey?: string
  syncIntervalMs?: number
  syncBurstCount?: number
  syncBurstSpacingMs?: number
  ackTimeoutMs?: number
  now?: () => number
}

const DEFAULT_STORAGE_KEY = 'lbbirks.session.v1'
const MAX_CHAT_MESSAGES = 200

function defaultServerUrl(): string | undefined {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env
  const url = env?.VITE_SERVER_URL?.trim()
  return url && url.length > 0 ? url : undefined
}

function defaultSessionStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis && globalThis.sessionStorage) {
      return globalThis.sessionStorage
    }
  } catch {
    // Private browsing / restricted sandbox
  }
  return null
}

function readStoredSession(storage: StorageLike | null, key: string): StoredSession | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as StoredSession).code === 'string' &&
      typeof (parsed as StoredSession).playerId === 'string' &&
      typeof (parsed as StoredSession).reconnectToken === 'string'
    ) {
      return {
        code: (parsed as StoredSession).code,
        playerId: (parsed as StoredSession).playerId,
        reconnectToken: (parsed as StoredSession).reconnectToken,
      }
    }
  } catch {
    // Ignore corrupt or inaccessible storage
  }
  return null
}

function writeStoredSession(storage: StorageLike | null, key: string, session: StoredSession | null): void {
  if (!storage) return
  try {
    if (session === null) {
      storage.removeItem(key)
    } else {
      storage.setItem(key, JSON.stringify(session))
    }
  } catch {
    // Ignore quota / private browsing errors
  }
}

export class RoomStore {
  private readonly socket: Socket<ServerToClientEvents, ClientToServerEvents>
  private readonly clockSync: ClockSync
  private readonly storage: StorageLike | null
  private readonly storageKey: string
  private readonly autoReconnectSession: boolean
  private readonly syncIntervalMs: number
  private readonly syncBurstCount: number
  private readonly syncBurstSpacingMs: number
  private readonly ackTimeoutMs: number
  private readonly listeners = new Set<() => void>()
  private readonly pendingAborts = new Set<() => void>()

  private syncTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false
  private reconnectInFlight = false
  private manualSessionActionInFlight = false
  private sessionSeq = 0
  private snapshot: RoomStoreSnapshot

  constructor(options: RoomStoreOptions = {}) {
    this.clockSync = new ClockSync({ now: options.now })
    this.storage = options.storage === undefined ? defaultSessionStorage() : options.storage
    this.storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY
    this.autoReconnectSession = options.autoReconnectSession ?? true
    this.syncIntervalMs = options.syncIntervalMs ?? 15_000
    this.syncBurstCount = options.syncBurstCount ?? 3
    this.syncBurstSpacingMs = options.syncBurstSpacingMs ?? 25
    this.ackTimeoutMs = options.ackTimeoutMs ?? 5_000

    const socketOpts: Partial<ManagerOptions & SocketOptions> = {
      autoConnect: false,
      path: SOCKET_PATH,
      // Vercel cannot serve long-polling, and it ends each connection after a few minutes: resume fast.
      transports: ['websocket'],
      reconnectionDelay: 250,
      ...options.socketOptions,
    }
    const targetUrl = options.url ?? defaultServerUrl()
    this.socket = targetUrl ? io(targetUrl, socketOpts) : io(socketOpts)

    this.snapshot = {
      connection: 'disconnected',
      config: null,
      room: null,
      privateState: null,
      playerId: null,
      reconnectToken: null,
      storedSession: readStoredSession(this.storage, this.storageKey),
      lastSolved: null,
      drawings: [],
      watched: null,
      liveDrawing: null,
      chatMessages: [],
      lastError: null,
      clock: this.clockSync.getSnapshot(),
    }

    this.bindSocketListeners()

    if (options.autoConnect) {
      void this.connect().catch(() => {
        // Connection state updates via connect_error listener.
      })
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): RoomStoreSnapshot => {
    return this.snapshot
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getStoredSession(): StoredSession | null {
    return this.snapshot.storedSession
  }

  getServerNow(): number {
    return this.clockSync.serverNow()
  }

  getLogicalTick(): number {
    const room = this.snapshot.room
    if (!room || room.phase !== 'DRAWING' || room.roundStartAt === null) return 0
    return this.clockSync.logicalTick(room.roundStartAt, room.totalTicks)
  }

  getRemainingMs(endsAt: number | null): number {
    return this.clockSync.remainingMs(endsAt)
  }

  clearError(): void {
    if (this.snapshot.lastError !== null) {
      this.updateSnapshot({ lastError: null })
    }
  }

  connect(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('RoomStore has been disposed'))
    if (this.socket.connected) return Promise.resolve()

    if (this.snapshot.connection === 'disconnected') {
      this.updateSnapshot({ connection: 'connecting' })
    }

    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('Timed out connecting to game server'))
      }, this.ackTimeoutMs)

      const abort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('RoomStore has been disposed'))
      }

      const onConnect = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve()
      }
      const onError = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }
      const cleanup = () => {
        clearTimeout(timer)
        this.pendingAborts.delete(abort)
        this.socket.off('connect', onConnect)
        this.socket.off('connect_error', onError)
      }

      this.pendingAborts.add(abort)
      this.socket.once('connect', onConnect)
      this.socket.once('connect_error', onError)
      this.socket.connect()
    })
  }

  async syncClock(): Promise<ClockSyncSnapshot> {
    if (this.disposed || !this.socket.connected) return this.clockSync.getSnapshot()
    const next = await this.clockSync.syncOnce(async clientSentAt => {
      const res = await this.emitAck<ClockSyncAck>('clock:sync', { clientSentAt })
      if (!res.ok) return { ok: false }
      return { ok: true, serverTime: res.serverTime, clientSentAt: res.clientSentAt }
    })
    this.updateSnapshot({ clock: next })
    return next
  }

  async createRoom(
    name: string,
    settings?: Partial<MatchSettings>,
    look?: Look
  ): Promise<AckResult<RoomSessionAck>> {
    const seq = ++this.sessionSeq
    this.manualSessionActionInFlight = true
    try {
      const connected = await this.ensureConnected()
      if (!connected.ok) return connected

      const payload = { name, ...(settings && { settings }), ...(look && { look }) }
      const res = await this.emitAck<RoomSessionAck>('room:create', payload)
      if (!this.disposed && seq === this.sessionSeq) {
        this.applySessionAck(res, true)
      }
      return res
    } finally {
      this.manualSessionActionInFlight = false
    }
  }

  async joinRoom(code: string, name: string, look?: Look): Promise<AckResult<RoomSessionAck>> {
    const seq = ++this.sessionSeq
    this.manualSessionActionInFlight = true
    try {
      const connected = await this.ensureConnected()
      if (!connected.ok) return connected

      const res = await this.emitAck<RoomSessionAck>('room:join', { code, name, ...(look && { look }) })
      if (!this.disposed && seq === this.sessionSeq) {
        this.applySessionAck(res, true)
      }
      return res
    } finally {
      this.manualSessionActionInFlight = false
    }
  }

  async reconnect(session?: StoredSession): Promise<AckResult<RoomSessionAck>> {
    const target = session ?? this.activeOrStoredSession()
    if (!target) {
      const err: AckResult<RoomSessionAck> = {
        ok: false,
        code: 'INVALID_RECONNECT',
        message: 'No saved session to reconnect to',
      }
      this.updateSnapshot({ lastError: { code: err.code, message: err.message } })
      return err
    }

    const seq = ++this.sessionSeq
    this.manualSessionActionInFlight = true
    try {
      const connected = await this.ensureConnected()
      if (!connected.ok) return connected

      const res = await this.emitAck<RoomSessionAck>('room:reconnect', target)
      if (this.disposed || seq !== this.sessionSeq) {
        return res
      }
      if (res.ok) {
        this.applySessionAck(res)
      } else {
        if (res.code === 'ROOM_NOT_FOUND' || res.code === 'INVALID_RECONNECT') {
          this.clearSessionState()
        }
        this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
      }
      return res
    } finally {
      this.manualSessionActionInFlight = false
    }
  }

  async leaveRoom(): Promise<AckResult> {
    const seq = ++this.sessionSeq
    if (!this.socket.connected) {
      this.clearSessionState()
      return { ok: true }
    }
    const res = await this.emitAck('room:leave')
    if (!this.disposed && seq === this.sessionSeq) {
      this.clearSessionState()
      if (!res.ok && res.code !== 'NOT_IN_ROOM') {
        this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
      }
    }
    return res
  }

  async updateSettings(settings: Partial<MatchSettings>): Promise<AckResult<RoomStateAck>> {
    const res = await this.emitAck<RoomStateAck>('room:updateSettings', { settings })
    this.applyRoomAck(res)
    return res
  }

  async setReady(ready: boolean): Promise<AckResult<RoomStateAck>> {
    const res = await this.emitAck<RoomStateAck>('player:setReady', { ready })
    this.applyRoomAck(res)
    return res
  }

  async setModelReady(modelReady: boolean): Promise<AckResult<RoomStateAck>> {
    const res = await this.emitAck<RoomStateAck>('player:setModelReady', { modelReady })
    this.applyRoomAck(res)
    return res
  }

  async startMatch(): Promise<AckResult<RoomStateAck>> {
    const res = await this.emitAck<RoomStateAck>('match:start')
    this.applyRoomAck(res)
    return res
  }

  async selectWord(categoryId: number, round?: number): Promise<AckResult<WordSelectAck>> {
    const activeRound = round ?? this.snapshot.room?.round ?? 0
    const res = await this.emitAck<WordSelectAck>('word:select', {
      round: activeRound,
      categoryId,
    })
    if (res.ok) {
      const prevPrivate = this.snapshot.privateState
      const roomTurn = this.snapshot.room?.skribbl?.turn
      if (
        prevPrivate &&
        prevPrivate.round === res.round &&
        (roomTurn === undefined || prevPrivate.turn === roomTurn)
      ) {
        this.updateSnapshot({
          privateState: { ...prevPrivate, selectedWord: res.selectedWord },
          lastError: null,
        })
      } else {
        this.updateSnapshot({ lastError: null })
      }
    } else {
      this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
    }
    return res
  }

  async skipWord(round?: number): Promise<AckResult<WordSkipAck>> {
    const activeRound = round ?? this.snapshot.room?.round ?? 0
    const res = await this.emitAck<WordSkipAck>('word:skip', { round: activeRound })
    if (res.ok) {
      const prevPrivate = this.snapshot.privateState
      if (prevPrivate && prevPrivate.round === res.round) {
        this.updateSnapshot({
          privateState: { ...prevPrivate, selectedWord: res.nextWord },
          lastError: null,
        })
      } else {
        this.updateSnapshot({ lastError: null })
      }
    } else {
      this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
    }
    return res
  }

  async submitGuess(
    payload: GuessSubmitPayload,
    options?: { suppressRaceError?: boolean }
  ): Promise<AckResult<GuessSubmitAck>> {
    const res = await this.emitAck<GuessSubmitAck>('guess:submit', payload)
    if (res.ok) {
      const prevPrivate = this.snapshot.privateState
      if (res.nextWord && prevPrivate && prevPrivate.round === res.round) {
        this.updateSnapshot({
          privateState: { ...prevPrivate, selectedWord: res.nextWord },
          lastError: null,
        })
      } else {
        this.updateSnapshot({ lastError: null })
      }
    } else {
      const benignRace =
        options?.suppressRaceError &&
        (res.code === 'INVALID_PHASE' ||
          res.code === 'ALREADY_SOLVED' ||
          res.code === 'STALE_ROUND' ||
          res.code === 'STALE_TICK' ||
          res.code === 'PLAYER_ELIMINATED')
      if (!benignRace) {
        this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
      }
    }
    return res
  }

  sendChat(text: string): Promise<AckResult<ChatSendAck>> {
    return this.emitAck<ChatSendAck>('chat:send', { text })
  }

  watchPlayer(payload: DrawingWatchPayload): Promise<AckResult> {
    return this.emitAck('drawing:watch', payload)
  }

  shareDrawing(payload: DrawingSharePayload): Promise<AckResult> {
    return this.emitAck('drawing:share', payload)
  }

  /** A drawing that arrives too late is only missing from the gallery, so the player is not told. */
  submitDrawing(round: number, categoryId: number, strokes: SharedStroke[]): Promise<AckResult> {
    return this.emitAck('drawing:submit', { round, categoryId, strokes })
  }

  /** Skribbl shows the whole match at the end, so its earlier turns are kept. */
  private withDrawing = (known: readonly RoundDrawing[], next: RoundDrawing) =>
    addDrawing(known, next, this.snapshot.room?.settings.mode === 'skribbl')

  async loadDrawings(): Promise<AckResult<DrawingListAck>> {
    const res = await this.emitAck<DrawingListAck>('drawing:list')
    if (this.disposed) return res
    if (res.ok) {
      this.updateSnapshot({ drawings: res.drawings.reduce(this.withDrawing, [...this.snapshot.drawings]) })
    } else if (res.code !== 'INVALID_PHASE') {
      this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
    }
    return res
  }

  async rematch(): Promise<AckResult<RoomStateAck>> {
    const res = await this.emitAck<RoomStateAck>('match:rematch')
    this.applyRoomAck(res)
    return res
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopSyncTimer()
    for (const abort of Array.from(this.pendingAborts)) {
      abort()
    }
    this.pendingAborts.clear()
    this.socket.removeAllListeners()
    this.socket.disconnect()
    this.socket.close()
    this.listeners.clear()
  }

  private bindSocketListeners(): void {
    this.socket.on('connect', () => {
      if (this.disposed) return
      void this.runConnectSync()
      this.startSyncTimer()

      const pendingSession = this.activeOrStoredSession()
      if (
        this.autoReconnectSession &&
        pendingSession &&
        !this.reconnectInFlight &&
        !this.manualSessionActionInFlight
      ) {
        this.reconnectInFlight = true
        // Not 'connected' until the seat is back: the server rejects room actions before that.
        void this.reconnect(pendingSession).finally(() => {
          this.reconnectInFlight = false
          if (!this.disposed && this.socket.connected) this.updateSnapshot({ connection: 'connected' })
        })
      } else {
        this.updateSnapshot({ connection: 'connected' })
      }
    })

    this.socket.on('disconnect', () => {
      this.stopSyncTimer()
      if (this.disposed) return
      this.updateSnapshot({ connection: 'reconnecting', watched: null })
    })

    this.socket.on('connect_error', () => {
      if (this.disposed) return
      this.updateSnapshot({ connection: 'reconnecting' })
    })

    this.socket.on('config', config => {
      if (this.disposed) return
      this.updateSnapshot({ config })
    })

    this.socket.on('room:state', room => {
      if (this.disposed) return
      if (this.isOutdated(room)) return
      this.updateSnapshot(this.roomStatePatch(room))
    })

    this.socket.on('player:private', privateState => {
      if (this.disposed) return
      const session: StoredSession = {
        code: privateState.roomCode,
        playerId: privateState.playerId,
        reconnectToken: privateState.reconnectToken,
      }
      writeStoredSession(this.storage, this.storageKey, session)
      this.updateSnapshot({
        privateState,
        playerId: privateState.playerId,
        reconnectToken: privateState.reconnectToken,
        storedSession: session,
      })
    })

    this.socket.on('round:playerSolved', event => {
      if (this.disposed) return
      this.updateSnapshot({ lastSolved: event })
    })

    this.socket.on('drawing:watched', event => {
      if (this.disposed) return
      this.updateSnapshot({ watched: event.watched ? event : null })
    })

    this.socket.on('drawing:live', liveDrawing => {
      if (this.disposed) return
      this.updateSnapshot({ liveDrawing })
    })

    this.socket.on('chat:message', event => {
      if (this.disposed) return
      const prev = this.snapshot.chatMessages
      if (prev.some(m => m.id === event.id)) return
      const next = [...prev, event]
      this.updateSnapshot({
        chatMessages: next.length > MAX_CHAT_MESSAGES ? next.slice(next.length - MAX_CHAT_MESSAGES) : next,
      })
    })

    this.socket.on('round:drawing', drawing => {
      if (this.disposed) return
      this.updateSnapshot({ drawings: this.withDrawing(this.snapshot.drawings, drawing) })
    })

    this.socket.on('room:closed', () => {
      if (this.disposed) return
      this.sessionSeq++
      this.clearSessionState()
    })
  }

  private async runConnectSync(): Promise<void> {
    if (this.disposed || !this.socket.connected) return
    const next = await this.clockSync.syncBurst(
      async clientSentAt => {
        if (this.disposed || !this.socket.connected) return { ok: false }
        const res = await this.emitAck<ClockSyncAck>('clock:sync', { clientSentAt })
        if (!res.ok) return { ok: false }
        return { ok: true, serverTime: res.serverTime, clientSentAt: res.clientSentAt }
      },
      this.syncBurstCount,
      this.syncBurstSpacingMs
    )
    if (!this.disposed) {
      this.updateSnapshot({ clock: next })
    }
  }

  private startSyncTimer(): void {
    this.stopSyncTimer()
    if (this.syncIntervalMs <= 0) return
    this.syncTimer = setInterval(() => {
      void this.syncClock()
    }, this.syncIntervalMs)
    if (typeof this.syncTimer === 'object' && this.syncTimer !== null && 'unref' in this.syncTimer) {
      ;(this.syncTimer as { unref?: () => void }).unref?.()
    }
  }

  private stopSyncTimer(): void {
    if (this.syncTimer !== null) {
      clearInterval(this.syncTimer)
      this.syncTimer = null
    }
  }

  private async ensureConnected(): Promise<AckResult> {
    if (this.socket.connected) return { ok: true }
    try {
      await this.connect()
      return { ok: true }
    } catch {
      const message = "Can't reach the game server. Try again."
      this.updateSnapshot({ lastError: { code: 'SERVER_UNAVAILABLE', message } })
      return { ok: false, code: 'SERVER_UNAVAILABLE', message }
    }
  }

  private emitAck<T extends object = object>(
    event: keyof ClientToServerEvents,
    ...args: unknown[]
  ): Promise<AckResult<T>> {
    if (this.disposed || !this.socket.connected) {
      return Promise.resolve({
        ok: false,
        code: 'NOT_IN_ROOM',
        message: 'Socket is not connected',
      })
    }

    return new Promise(resolve => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        this.pendingAborts.delete(abort)
      }
      const abort = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve({
          ok: false,
          code: 'NOT_IN_ROOM',
          message: 'RoomStore has been disposed',
        })
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        resolve({
          ok: false,
          code: 'NOT_IN_ROOM',
          message: `Timed out waiting for ${String(event)}`,
        })
      }, this.ackTimeoutMs)

      this.pendingAborts.add(abort)
      ;(this.socket.emit as (...a: unknown[]) => void)(event, ...args, (res: AckResult<T>) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(res)
      })
    })
  }

  private roomStatePatch(room: PublicRoomState): Partial<RoomStoreSnapshot> {
    const prev = this.snapshot.room
    const roomChanged = prev !== null && prev.code !== room.code
    const phaseChanged = roomChanged || room.phase !== prev?.phase
    const roundChanged = roomChanged || room.round !== prev?.round
    const turnChanged =
      room.skribbl?.turn !== prev?.skribbl?.turn ||
      room.skribbl?.drawerId !== prev?.skribbl?.drawerId
    const clearSolved = room.phase === 'LOBBY' || room.phase === 'WORD_SELECTION' || turnChanged
    const clearChat = roomChanged || (room.phase === 'LOBBY' && prev?.phase !== 'LOBBY')
    return {
      room,
      ...(clearSolved ? { lastSolved: null } : {}),
      ...(clearChat ? { chatMessages: [], drawings: [] } : {}),
      ...(phaseChanged ? { lastError: null } : {}),
      ...(phaseChanged || roundChanged || turnChanged ? { liveDrawing: null } : {}),
    }
  }

  private applySessionAck(res: AckResult<RoomSessionAck>, resetChat = false): void {
    if (res.ok) {
      const session: StoredSession = {
        code: res.room.code,
        playerId: res.playerId,
        reconnectToken: res.reconnectToken,
      }
      writeStoredSession(this.storage, this.storageKey, session)
      const roomPatch = this.isOutdated(res.room) ? {} : this.roomStatePatch(res.room)
      this.updateSnapshot({
        ...roomPatch,
        playerId: res.playerId,
        reconnectToken: res.reconnectToken,
        storedSession: session,
        ...(resetChat ? { chatMessages: [] } : {}),
        lastError: null,
      })
    } else {
      this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
    }
  }

  private applyRoomAck(res: AckResult<RoomStateAck>): void {
    if (res.ok) {
      const roomPatch = this.isOutdated(res.room) ? {} : this.roomStatePatch(res.room)
      this.updateSnapshot({ ...roomPatch, lastError: null })
    } else {
      this.updateSnapshot({ lastError: { code: res.code, message: res.message } })
    }
  }

  private isOutdated(room: PublicRoomState): boolean {
    const current = this.snapshot.room
    return current !== null && current.code === room.code && room.rev < current.rev
  }

  private activeOrStoredSession(): StoredSession | null {
    if (this.snapshot.room && this.snapshot.playerId && this.snapshot.reconnectToken) {
      return {
        code: this.snapshot.room.code,
        playerId: this.snapshot.playerId,
        reconnectToken: this.snapshot.reconnectToken,
      }
    }
    return this.snapshot.storedSession
  }

  private clearSessionState(): void {
    writeStoredSession(this.storage, this.storageKey, null)
    this.updateSnapshot({
      room: null,
      privateState: null,
      playerId: null,
      reconnectToken: null,
      storedSession: null,
      lastSolved: null,
      drawings: [],
      watched: null,
      liveDrawing: null,
      chatMessages: [],
    })
  }

  private updateSnapshot(patch: Partial<RoomStoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) {
      listener()
    }
  }
}
