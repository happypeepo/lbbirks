import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from 'redis'
import type { RoundDrawing } from '../../../packages/shared/drawings.ts'
import type { AckResult, DrawingLiveEvent, RoomSessionAck } from '../../../packages/shared/protocol.ts'
import type { PublicRoomState } from '../../../packages/shared/state.ts'
import type { Clock } from './clock.ts'
import { MultiplayerEngine, type EngineHooks, type EngineOptions, type RoomSnapshot } from './engine.ts'
import type { DeliverDrawing, RoomAction, Rooms } from './rooms.ts'

const ROOM_TTL_MS = 2 * 60 * 60_000
const HEARTBEAT_MS = 15_000
const ALIVE_TTL_MS = 45_000
const MAX_ATTEMPTS = 25

/**
 * Saves a room only if nobody else changed it since it was loaded, and announces the change in the
 * same step, so every server instance hears updates in the order they were saved.
 * KEYS: room, its drawings. ARGV: expected rev ('' = must not exist), new rev, new room ('' = delete), ttl, channel, message.
 */
const COMMIT = `
if (redis.call('HGET', KEYS[1], 'rev') or '') ~= ARGV[1] then return 0 end
if ARGV[3] == '' then
  redis.call('DEL', KEYS[1], KEYS[2])
else
  redis.call('HSET', KEYS[1], 'rev', ARGV[2], 'room', ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
end
redis.call('PUBLISH', ARGV[5], ARGV[6])
return 1`

/**
 * Keeps a drawing while its round is the room's latest, dropping those of the round before, or in
 * Skribbl those of the match before. Checking
 * the phase in the same step means a drawing is either announced or there before anyone may ask for it.
 * KEYS: room, its drawings. ARGV: round start, field, drawing, ttl, channel, message.
 */
const SAVE_DRAWING = `
local saved = redis.call('HGET', KEYS[1], 'room')
local room = saved and cjson.decode(saved)
if not room or room.roundStartAt ~= tonumber(ARGV[1]) then return end
local scope = ARGV[1]
local field = ARGV[2]
if room.settings and room.settings.mode == 'skribbl' then
  scope = 'skribbl:' .. tostring(room.matchStartAt or 0)
  field = ARGV[1] .. ':' .. ARGV[2]
end
if redis.call('HGET', KEYS[2], 'round') ~= scope then
  redis.call('DEL', KEYS[2])
  redis.call('HSET', KEYS[2], 'round', scope)
end
redis.call('HSET', KEYS[2], field, ARGV[3])
redis.call('PEXPIRE', KEYS[2], ARGV[4])
if room.phase ~= 'DRAWING' then redis.call('PUBLISH', ARGV[5], ARGV[6]) end`

type HookName = keyof EngineHooks
type RoomEvent = { [K in HookName]: [K, ...Parameters<NonNullable<EngineHooks[K]>>] }[HookName]
/** Without `nextAt`, the room's next deadline is unchanged. */
type Announcement = { code: string; rev: number; nextAt?: number | null; events: RoomEvent[] }

/** Collects the engine's timers as deadlines instead of waiting for them. */
class DeadlineClock implements Clock {
  private readonly pending = new Map<object, { at: number; fn: () => void }>()
  now() {
    return Date.now()
  }
  setTimeout(fn: () => void, ms: number) {
    const handle = {}
    this.pending.set(handle, { at: this.now() + ms, fn })
    return handle
  }
  clearTimeout(handle: unknown) {
    this.pending.delete(handle as object)
  }
  nextAt(): number | null {
    return this.pending.size ? Math.min(...Array.from(this.pending.values(), p => p.at)) : null
  }
  runDue() {
    for (;;) {
      const [next] = [...this.pending].sort(([, a], [, b]) => a.at - b.at)
      if (!next || next[1].at > this.now()) return
      this.pending.delete(next[0])
      next[1].fn()
    }
  }
}

/**
 * Rooms in Redis, for hosts such as Vercel where players in one room land on different instances
 * and any instance can disappear. No instance owns a room: each action loads it, runs the engine on
 * it, and saves it back, starting over if another instance got there first.
 */
export class RedisRooms implements Rooms {
  private readonly instanceId = randomUUID()
  private readonly options: EngineOptions
  private readonly hooks: EngineHooks
  private readonly prefix: string
  private readonly channel: string
  private readonly liveChannel: string
  private readonly deliver: DeliverDrawing
  private readonly redis
  private readonly subscriber
  /** Sockets on this instance, with the room revision at which each one entered. */
  private readonly bindings = new Map<string, { code: string; rev: number }>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private heartbeat: NodeJS.Timeout | undefined
  private closed = false

  /** `onMissedUpdates` runs when announcements may have been lost and every player must resume. */
  constructor(
    url: string,
    options: EngineOptions,
    prefix: string,
    deliver: DeliverDrawing,
    onMissedUpdates: () => void
  ) {
    const { hooks, ...rest } = options
    this.options = rest
    this.hooks = hooks ?? {}
    this.prefix = prefix
    this.channel = `${prefix}:rooms`
    this.liveChannel = `${prefix}:live`
    this.deliver = deliver
    this.redis = createClient({ url })
    this.subscriber = this.redis.duplicate()
    for (const client of [this.redis, this.subscriber]) {
      client.on('error', error => console.error('Redis:', error.message))
    }
    let subscribedBefore = false
    this.subscriber.on('ready', () => {
      if (subscribedBefore) onMissedUpdates()
      subscribedBefore = true
    })
  }

  async open() {
    await Promise.all([this.redis.connect(), this.subscriber.connect()])
    // shortcut: every instance hears every room, split into one channel per room past a few hundred live rooms
    await this.subscriber.subscribe(this.channel, message => this.receive(JSON.parse(message)))
    await this.subscriber.subscribe(this.liveChannel, message => {
      const { socketIds, drawing } = JSON.parse(message)
      this.deliverHere(socketIds, drawing)
    })
    this.heartbeat = setInterval(() => {
      if (this.bindings.size) void this.beat().catch(logFailure)
    }, HEARTBEAT_MS)
  }

  async close() {
    this.closed = true
    clearInterval(this.heartbeat)
    for (const timer of this.timers.values()) clearTimeout(timer)
    // A graceful close waits for replies, which never come while Redis is unreachable.
    if (!this.redis.isReady || !this.subscriber.isReady) {
      this.redis.destroy()
      this.subscriber.destroy()
      return
    }
    await Promise.allSettled(this.queues.values())
    await Promise.allSettled([this.redis.close(), this.subscriber.close()])
  }

  async act<T extends object>(socketId: string, action: RoomAction<T>): Promise<AckResult<T>> {
    const code = this.roomCodeOf(socketId)
    if (!code) return { ok: false, code: 'NOT_IN_ROOM', message: 'Not currently in a room' }
    return this.transact(code, engine => action(engine, this.globalId(socketId)))
  }

  async enter(
    socketId: string,
    code: string | null,
    action: RoomAction<RoomSessionAck>
  ): Promise<AckResult<RoomSessionAck>> {
    await this.sayAlive()
    const previous = this.roomCodeOf(socketId)
    const res = await this.transact(code, engine => action(engine, this.globalId(socketId)))
    if (!res.ok) return res
    this.bindings.set(socketId, { code: res.room.code, rev: res.room.rev })
    if (previous && previous !== res.room.code) {
      await this.transact(previous, engine => engine.leaveRoom(this.globalId(socketId)))
    }
    return res
  }

  async disconnect(socketId: string) {
    const code = this.roomCodeOf(socketId)
    if (!code) return
    this.bindings.delete(socketId)
    await this.transact(code, engine => engine.handleDisconnect(this.globalId(socketId)))
  }

  async relayDrawing(socketIds: string[], drawing: DrawingLiveEvent) {
    this.deliverHere(socketIds, drawing)
    const elsewhere = socketIds.filter(id => !this.localId(id))
    if (!elsewhere.length) return
    await this.redis.publish(this.liveChannel, JSON.stringify({ socketIds: elsewhere, drawing }))
  }

  private deliverHere(socketIds: string[], drawing: DrawingLiveEvent) {
    this.deliver(socketIds.flatMap(id => this.localId(id) ?? []), drawing)
  }

  roomCodeOf(socketId: string) {
    return this.bindings.get(socketId)?.code ?? null
  }

  async roomState(code: string): Promise<PublicRoomState | null> {
    const snapshot = await this.load(code)
    if (!snapshot) return null
    const engine = new MultiplayerEngine({ ...this.options, clock: new DeadlineClock() })
    engine.importRoom(snapshot)
    return engine.getRoomState(code)
  }

  async saveDrawing(code: string, drawing: RoundDrawing) {
    const announcement: Announcement = { code, rev: 0, events: [['onDrawing', code, drawing]] }
    await this.redis.eval(SAVE_DRAWING, {
      keys: [this.roomKey(code), this.drawingsKey(code)],
      arguments: [
        String(drawing.roundStartAt),
        `${drawing.playerId}:${drawing.categoryId}`,
        JSON.stringify(drawing),
        String(ROOM_TTL_MS),
        this.channel,
        JSON.stringify(announcement),
      ],
    })
  }

  async drawings(code: string, wanted: (drawing: RoundDrawing) => boolean): Promise<RoundDrawing[]> {
    const { round: _, ...drawings } = await this.redis.hGetAll(this.drawingsKey(code))
    return Object.values(drawings)
      .map(raw => JSON.parse(raw) as RoundDrawing)
      .filter(wanted)
      .sort((a, b) => a.roundStartAt - b.roundStartAt)
  }

  clockSync(clientSentAt: number) {
    return { ok: true as const, serverTime: Date.now(), clientSentAt }
  }

  private globalId(socketId: string) {
    return `${this.instanceId}/${socketId}`
  }

  /** The socket id if it belongs to this instance. */
  private localId(globalId: string) {
    const [instance, socketId] = globalId.split('/')
    return instance === this.instanceId ? socketId : null
  }

  private roomKey(code: string) {
    return `${this.prefix}:room:${code}`
  }

  private drawingsKey(code: string) {
    return `${this.prefix}:drawings:${code}`
  }

  private async load(code: string): Promise<RoomSnapshot | null> {
    const raw = await this.redis.hGet(this.roomKey(code), 'room')
    return raw ? JSON.parse(raw) : null
  }

  /** Queues work per room so this instance never races itself. */
  private transact<T>(code: string | null, action: (engine: MultiplayerEngine) => T): Promise<T> {
    if (!code) return this.attempt(null, action)
    const run = (this.queues.get(code) ?? Promise.resolve()).then(() => this.attempt(code, action))
    const settled = run.then(noop, noop).finally(() => {
      if (this.queues.get(code) === settled) this.queues.delete(code)
    })
    this.queues.set(code, settled)
    return run
  }

  private async attempt<T>(code: string | null, action: (engine: MultiplayerEngine) => T): Promise<T> {
    for (let tries = 0; tries < MAX_ATTEMPTS; tries++) {
      if (tries) await sleep(Math.random() * 10 * tries)
      const before = code ? await this.load(code) : null
      const clock = new DeadlineClock()
      const events: RoomEvent[] = []
      const record =
        <K extends HookName>(name: K) =>
        (...args: Parameters<NonNullable<EngineHooks[K]>>) =>
          void events.push([name, ...args] as unknown as RoomEvent)
      const engine = new MultiplayerEngine({
        ...this.options,
        clock,
        hooks: {
          onRoomState: record('onRoomState'),
          onPlayerPrivate: record('onPlayerPrivate'),
          onPlayerSolved: record('onPlayerSolved'),
          onRoomClosed: record('onRoomClosed'),
          onSocketDetached: record('onSocketDetached'),
          onAudience: record('onAudience'),
          onChatMessage: record('onChatMessage'),
          onPlayerChatMessage: record('onPlayerChatMessage'),
        },
      })
      if (before) engine.importRoom({ ...before, rev: before.rev + 1 })
      const untouched = JSON.stringify(engine.exportRooms()[0])
      clock.runDue()
      const result = action(engine)

      const after = engine.exportRooms()[0]
      const saved = JSON.stringify(after)
      const nextAt = clock.nextAt()
      // A reply that carries the room must be saved even if nothing changed, or its rev would be a lie.
      const showsRoom = typeof result === 'object' && result !== null && 'room' in result
      if (!after && !before) return result
      if (saved === untouched && !showsRoom) {
        this.schedule(after.code, nextAt)
        return result
      }

      const roomCode = after?.code ?? before!.code
      const rev = after?.rev ?? before!.rev + 1
      const announcement: Announcement = { code: roomCode, rev, nextAt, events }
      const committed = await this.redis.eval(COMMIT, {
        keys: [this.roomKey(roomCode), this.drawingsKey(roomCode)],
        arguments: [
          before ? String(before.rev) : '',
          String(rev),
          saved ?? '',
          String(ROOM_TTL_MS),
          this.channel,
          JSON.stringify(announcement),
        ],
      })
      if (committed === 1) {
        this.schedule(roomCode, nextAt)
        return result
      }
    }
    throw new Error(`Room ${code ?? '(new)'} is too busy`)
  }

  private receive({ code, rev, nextAt, events }: Announcement) {
    for (const [name, ...args] of events) {
      if (
        name === 'onPlayerPrivate' ||
        name === 'onPlayerChatMessage' ||
        name === 'onSocketDetached' ||
        name === 'onAudience'
      ) {
        const socketId = this.localId(args[0] as string)
        if (!socketId) continue
        if (name === 'onSocketDetached') {
          const binding = this.bindings.get(socketId)
          // Ignore a departure that happened before this socket (re)entered the same room.
          if (binding?.code === code && rev <= binding.rev) continue
          if (binding?.code === code) this.bindings.delete(socketId)
        }
        args[0] = socketId
      }
      if (name === 'onRoomClosed') {
        for (const [socketId, binding] of this.bindings) {
          if (binding.code === code) this.bindings.delete(socketId)
        }
      }
      ;(this.hooks[name] as ((...a: unknown[]) => void) | undefined)?.(...args)
    }
    if (nextAt === undefined) return
    if (this.timers.has(code) || this.localCodes().has(code)) this.schedule(code, nextAt)
  }

  private localCodes() {
    return new Set(Array.from(this.bindings.values(), b => b.code))
  }

  /** Every instance with a player in the room keeps its next deadline; the first to save wins. */
  private schedule(code: string, at: number | null) {
    clearTimeout(this.timers.get(code))
    this.timers.delete(code)
    if (at === null || this.closed) return
    const timer = setTimeout(() => {
      this.timers.delete(code)
      this.transact(code, noop).catch(error => {
        logFailure(error)
        this.schedule(code, Date.now() + 1_000)
      })
    }, Math.max(0, at - Date.now()))
    this.timers.set(code, timer)
  }

  private sayAlive() {
    return this.redis.set(`${this.prefix}:alive:${this.instanceId}`, '1', {
      expiration: { type: 'PX', value: ALIVE_TTL_MS },
    })
  }

  /** An instance that dies cannot report its players as gone, so the others notice for it. */
  private async beat() {
    await this.sayAlive()
    for (const code of this.localCodes()) {
      const room = await this.load(code)
      const sockets = room?.players.flatMap(p => p.socketId ?? []) ?? []
      const instances = [...new Set(sockets.map(id => id.split('/')[0]))]
      if (!instances.length) continue
      const alive = await this.redis.mGet(instances.map(id => `${this.prefix}:alive:${id}`))
      const dead = new Set(instances.filter((_, i) => alive[i] === null))
      for (const id of sockets.filter(s => dead.has(s.split('/')[0]))) {
        await this.transact(code, engine => engine.handleDisconnect(id))
      }
    }
  }
}

function noop() {}

function logFailure(error: unknown) {
  console.error('Rooms:', error instanceof Error ? error.message : error)
}
