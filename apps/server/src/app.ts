import Fastify from 'fastify'
import { Server, type Socket } from 'socket.io'
import { validateDrawingSubmit } from '../../../packages/shared/drawings.ts'
import { categories, tickMs } from '../../../packages/shared/game.ts'
import {
  SOCKET_PATH,
  validateChatSend,
  validateClockSync,
  validateDrawingShare,
  validateDrawingWatch,
  validateGuessSubmit,
  validatePlayerSetModelReady,
  validatePlayerSetReady,
  validateRoomCreate,
  validateRoomJoin,
  validateRoomReconnect,
  validateRoomUpdateSettings,
  validateWordSelect,
  validateWordSkip,
  type AckResult,
  type ClientToServerEvents,
  type RoomSessionAck,
  type ServerToClientEvents,
} from '../../../packages/shared/protocol.ts'
import type { EngineOptions } from './engine.ts'
import { RedisRooms } from './redisRooms.ts'
import { listDrawings, submitDrawing } from './drawings.ts'
import { LocalRooms, type DeliverDrawing, type RoomAction, type Rooms } from './rooms.ts'
import { Spectating, tooSoon } from './spectating.ts'

export type AppOptions = {
  engine?: Omit<EngineOptions, 'hooks'>
  corsOrigin?: string | string[] | boolean
  /** Share rooms between server instances; omitted means rooms live in this process. */
  redis?: { url: string; prefix: string }
}

const MAX_HTTP_BUFFER_BYTES = 16 * 1024
const PING_INTERVAL_MS = 15_000
const PING_TIMEOUT_MS = 20_000

function parseCorsOrigin(raw: string | undefined): string | string[] | undefined {
  if (!raw) return undefined
  const origins = raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  if (origins.length === 0) return undefined
  return origins.length === 1 ? origins[0] : origins
}

type Ack<T extends object> = ((res: AckResult<T>) => void) | undefined

function reply<T extends object>(ack: Ack<T>, result: AckResult<T>): void {
  if (typeof ack === 'function') ack(result)
}

function logFailure(error: unknown) {
  console.error('Rooms:', error instanceof Error ? error.message : error)
}

export function createApp(options: AppOptions = {}) {
  const app = Fastify()
  const corsOrigin = options.corsOrigin ?? parseCorsOrigin(process.env.CORS_ORIGIN)
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(app.server, {
    path: SOCKET_PATH,
    // Long-polling needs every request to reach the same instance, which Vercel does not promise.
    transports: ['websocket'],
    serveClient: false,
    // Keep wire payloads tiny (drawings travel as strokes, never as images) and mobile NAT/handoff friendly.
    maxHttpBufferSize: MAX_HTTP_BUFFER_BYTES,
    pingInterval: PING_INTERVAL_MS,
    pingTimeout: PING_TIMEOUT_MS,
    ...(corsOrigin !== undefined ? { cors: { origin: corsOrigin } } : {}),
  })
  const config = { categories: categories.length, tickMs }

  const spectating = new Spectating(io)
  const deliver: DeliverDrawing = (socketIds, drawing) => {
    for (const id of socketIds) io.to(id).emit('drawing:live', drawing)
  }
  const engineOptions: EngineOptions = {
    ...options.engine,
    hooks: {
      onRoomState: room => {
        io.to(room.code).emit('room:state', room)
      },
      onPlayerPrivate: (socketId, state) => {
        io.to(socketId).emit('player:private', state)
      },
      onPlayerSolved: event => {
        io.to(event.roomCode).emit('round:playerSolved', event)
      },
      onDrawing: (roomCode, drawing) => {
        io.to(roomCode).emit('round:drawing', drawing)
      },
      onRoomClosed: event => {
        io.to(event.roomCode).emit('room:closed', event)
        io.in(event.roomCode).socketsLeave(event.roomCode)
      },
      onSocketDetached: (socketId, roomCode) => {
        spectating.forget(socketId)
        io.sockets.sockets.get(socketId)?.leave(roomCode)
      },
      onAudience: (socketId, audience) => spectating.setAudience(socketId, audience),
      onChatMessage: event => {
        io.to(event.roomCode).emit('chat:message', event)
      },
      onPlayerChatMessage: (socketId, event) => {
        io.to(socketId).emit('chat:message', event)
      },
    },
  }
  const rooms: Rooms = options.redis
    ? new RedisRooms(options.redis.url, engineOptions, options.redis.prefix, deliver, () => {
        // Dropping the transport makes each client reconnect and resume with fresh state.
        for (const socket of io.sockets.sockets.values()) socket.conn.close()
      })
    : new LocalRooms(engineOptions, deliver)

  async function attachSocketToRoom(
    socket: Socket<ClientToServerEvents, ServerToClientEvents>,
    res: AckResult<RoomSessionAck>
  ): Promise<AckResult<RoomSessionAck>> {
    if (!res.ok || socket.rooms.has(res.room.code)) return res
    await socket.join(res.room.code)
    if (rooms.roomCodeOf(socket.id) === res.room.code) {
      const latest = await rooms.roomState(res.room.code)
      if (latest) {
        socket.emit('room:state', latest)
        // Return the post-join snapshot so concurrent joins cannot revert client state via a stale ack.
        return { ...res, room: latest }
      }
    } else {
      await socket.leave(res.room.code)
    }
    return res
  }

  app.get('/health', async () => ({ ok: true, ...config }))

  io.on('connection', socket => {
    socket.emit('config', config)

    // Rooms answer asynchronously; a player's own actions must still take effect in the order sent.
    let last: Promise<unknown> = Promise.resolve()
    function inOrder<T>(work: () => Promise<T>): Promise<T> {
      const next = last.then(work)
      last = next.catch(() => {})
      return next
    }
    function answer<T extends object>(
      ack: Ack<T>,
      work: () => Promise<AckResult<T>>
    ) {
      inOrder(work).then(
        res => reply(ack, res),
        error => {
          logFailure(error)
          reply(ack, {
            ok: false,
            code: 'SERVER_UNAVAILABLE',
            message: 'The game server is having trouble. Try again.',
          })
        }
      )
    }
    const act = <T extends object>(ack: Ack<T>, action: RoomAction<T>) =>
      answer(ack, () => rooms.act(socket.id, action))
    const enter = (
      ack: Ack<RoomSessionAck>,
      code: string | null,
      action: RoomAction<RoomSessionAck>
    ) => answer(ack, async () => attachSocketToRoom(socket, await rooms.enter(socket.id, code, action)))

    socket.on('room:create', (raw, ack) => {
      const parsed = validateRoomCreate(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      enter(ack, null, (engine, id) => engine.createRoom(id, parsed.value.name, parsed.value.settings, parsed.value.look))
    })

    socket.on('room:join', (raw, ack) => {
      const parsed = validateRoomJoin(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      const { code, name } = parsed.value
      enter(ack, code, (engine, id) => engine.joinRoom(id, code, name, parsed.value.look))
    })

    socket.on('room:reconnect', (raw, ack) => {
      const parsed = validateRoomReconnect(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      const { code, playerId, reconnectToken } = parsed.value
      enter(ack, code, (engine, id) => engine.reconnectPlayer(id, code, playerId, reconnectToken))
    })

    socket.on('room:leave', ack => {
      act(ack, (engine, id) => engine.leaveRoom(id))
    })

    socket.on('room:updateSettings', (raw, ack) => {
      const parsed = validateRoomUpdateSettings(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.updateSettings(id, parsed.value.settings))
    })

    socket.on('player:setReady', (raw, ack) => {
      const parsed = validatePlayerSetReady(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.setReady(id, parsed.value.ready))
    })

    socket.on('player:setModelReady', (raw, ack) => {
      const parsed = validatePlayerSetModelReady(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.setModelReady(id, parsed.value.modelReady))
    })

    socket.on('match:start', ack => {
      act(ack, (engine, id) => engine.startMatch(id))
    })

    socket.on('word:select', (raw, ack) => {
      const parsed = validateWordSelect(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.selectWord(id, parsed.value))
    })

    socket.on('word:skip', (raw, ack) => {
      const parsed = validateWordSkip(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.skipWord(id, parsed.value))
    })

    socket.on('guess:submit', (raw, ack) => {
      const parsed = validateGuessSubmit(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.submitGuess(id, parsed.value))
    })

    const chatTooSoon = tooSoon()
    socket.on('chat:send', (raw, ack) => {
      if (chatTooSoon()) {
        reply(ack, { ok: false, code: 'RATE_LIMITED', message: 'Sending messages too fast. Try again.' })
        return
      }
      const parsed = validateChatSend(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      act(ack, (engine, id) => engine.sendChat(id, parsed.value))
    })

    const watchTooSoon = tooSoon()
    socket.on('drawing:watch', (raw, ack) => {
      const parsed = validateDrawingWatch(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      if (watchTooSoon()) {
        reply(ack, { ok: false, code: 'RATE_LIMITED', message: 'Switching too fast. Try again.' })
        return
      }
      act(ack, (engine, id) => engine.watchPlayer(id, parsed.value))
    })

    const shareTooSoon = tooSoon()
    socket.on('drawing:share', (raw, ack) => {
      if (shareTooSoon()) {
        reply(ack, { ok: false, code: 'RATE_LIMITED', message: 'Drawing sent too often' })
        return
      }
      const parsed = validateDrawingShare(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      answer(ack, () => spectating.share(socket.id, parsed.value, rooms))
    })

    socket.on('drawing:submit', (raw, ack) => {
      const parsed = validateDrawingSubmit(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      answer(ack, () => submitDrawing(rooms, socket.id, parsed.value))
    })

    socket.on('drawing:list', ack => {
      answer(ack, () => listDrawings(rooms, socket.id))
    })

    socket.on('match:rematch', ack => {
      act(ack, (engine, id) => engine.rematch(id))
    })

    socket.on('clock:sync', (raw, ack) => {
      const parsed = validateClockSync(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, rooms.clockSync(parsed.value.clientSentAt))
    })

    socket.on('disconnect', () => {
      spectating.forget(socket.id)
      void inOrder(() => rooms.disconnect(socket.id)).catch(logFailure)
    })
  })

  app.addHook('onReady', () => rooms.open())
  app.addHook('preClose', async () => {
    io.disconnectSockets(true)
  })
  app.addHook('onClose', async () => {
    await rooms.close()
    await io.close()
  })

  return app
}
