import Fastify from 'fastify'
import { Server, type Socket } from 'socket.io'
import { categories, tickMs } from '../../../packages/shared/game.ts'
import {
  validateClockSync,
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
import { MultiplayerEngine, type EngineOptions } from './engine.ts'

export type AppOptions = {
  engine?: Omit<EngineOptions, 'hooks'>
  corsOrigin?: string | string[] | boolean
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

function reply<T extends object>(
  ack: ((res: AckResult<T>) => void) | undefined,
  result: AckResult<T>
): void {
  if (typeof ack === 'function') ack(result)
}

export function createApp(options: AppOptions = {}) {
  const app = Fastify()
  const corsOrigin = options.corsOrigin ?? parseCorsOrigin(process.env.CORS_ORIGIN)
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(app.server, {
    serveClient: false,
    // Keep wire payloads tiny (no image/canvas blobs ever) and mobile NAT/handoff friendly.
    maxHttpBufferSize: MAX_HTTP_BUFFER_BYTES,
    pingInterval: PING_INTERVAL_MS,
    pingTimeout: PING_TIMEOUT_MS,
    ...(corsOrigin !== undefined ? { cors: { origin: corsOrigin } } : {}),
  })
  const config = { categories: categories.length, tickMs }

  const engine = new MultiplayerEngine({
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
      onRoomClosed: event => {
        io.to(event.roomCode).emit('room:closed', event)
        io.in(event.roomCode).socketsLeave(event.roomCode)
      },
      onSocketDetached: (socketId, roomCode) => {
        io.sockets.sockets.get(socketId)?.leave(roomCode)
      },
    },
  })

  async function attachSocketToRoom(
    socket: Socket<ClientToServerEvents, ServerToClientEvents>,
    res: AckResult<RoomSessionAck>
  ): Promise<AckResult<RoomSessionAck>> {
    if (!res.ok || socket.rooms.has(res.room.code)) return res
    await socket.join(res.room.code)
    if (engine.getSocketRoomCode(socket.id) === res.room.code) {
      const latest = engine.getRoomState(res.room.code)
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

    socket.on('room:create', async (raw, ack) => {
      const parsed = validateRoomCreate(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      const res = engine.createRoom(socket.id, parsed.value.name, parsed.value.settings)
      reply(ack, await attachSocketToRoom(socket, res))
    })

    socket.on('room:join', async (raw, ack) => {
      const parsed = validateRoomJoin(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      const res = engine.joinRoom(socket.id, parsed.value.code, parsed.value.name)
      reply(ack, await attachSocketToRoom(socket, res))
    })

    socket.on('room:reconnect', async (raw, ack) => {
      const parsed = validateRoomReconnect(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      const res = engine.reconnectPlayer(
        socket.id,
        parsed.value.code,
        parsed.value.playerId,
        parsed.value.reconnectToken
      )
      reply(ack, await attachSocketToRoom(socket, res))
    })

    socket.on('room:leave', ack => {
      reply(ack, engine.leaveRoom(socket.id))
    })

    socket.on('room:updateSettings', (raw, ack) => {
      const parsed = validateRoomUpdateSettings(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.updateSettings(socket.id, parsed.value.settings))
    })

    socket.on('player:setReady', (raw, ack) => {
      const parsed = validatePlayerSetReady(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.setReady(socket.id, parsed.value.ready))
    })

    socket.on('player:setModelReady', (raw, ack) => {
      const parsed = validatePlayerSetModelReady(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.setModelReady(socket.id, parsed.value.modelReady))
    })

    socket.on('match:start', ack => {
      reply(ack, engine.startMatch(socket.id))
    })

    socket.on('word:select', (raw, ack) => {
      const parsed = validateWordSelect(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.selectWord(socket.id, parsed.value))
    })

    socket.on('word:skip', (raw, ack) => {
      const parsed = validateWordSkip(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.skipWord(socket.id, parsed.value))
    })

    socket.on('guess:submit', (raw, ack) => {
      const parsed = validateGuessSubmit(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.submitGuess(socket.id, parsed.value))
    })

    socket.on('match:rematch', ack => {
      reply(ack, engine.rematch(socket.id))
    })

    socket.on('clock:sync', (raw, ack) => {
      const parsed = validateClockSync(raw)
      if (!parsed.ok) {
        reply(ack, { ok: false, code: 'INVALID_PAYLOAD', message: parsed.message })
        return
      }
      reply(ack, engine.clockSync(parsed.value.clientSentAt))
    })

    socket.on('disconnect', () => {
      engine.handleDisconnect(socket.id)
    })
  })

  app.addHook('preClose', async () => {
    io.disconnectSockets(true)
  })
  app.addHook('onClose', async () => {
    engine.dispose()
    await io.close()
  })

  return app
}
