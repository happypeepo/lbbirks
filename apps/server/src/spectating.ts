import type { Server } from 'socket.io'
import type {
  AckResult,
  ClientToServerEvents,
  DrawingSharePayload,
  ServerToClientEvents,
} from '../../../packages/shared/protocol.ts'
import type { Audience } from './engine.ts'
import type { Rooms } from './rooms.ts'

/** Half the pace clients keep, so network jitter never counts against them. */
const MIN_GAP_MS = 250

/** Limits one kind of message from one socket. */
export function tooSoon(): () => boolean {
  let last = -Infinity
  return () => {
    const now = performance.now()
    if (now - last < MIN_GAP_MS) return true
    last = now
    return false
  }
}

/** The drawers connected to this process whom somebody is watching. Their drawings pass through unkept. */
export class Spectating {
  private readonly audiences = new Map<string, Audience>()
  private readonly io: Server<ClientToServerEvents, ServerToClientEvents>

  constructor(io: Server<ClientToServerEvents, ServerToClientEvents>) {
    this.io = io
  }

  setAudience(socketId: string, audience: Audience): void {
    if (audience.watchers.length === 0) return this.forget(socketId)
    // News about a socket can arrive after it has gone.
    if (!this.io.sockets.sockets.has(socketId)) return
    const before = this.audiences.get(socketId)
    this.audiences.set(socketId, audience)
    if (audience.watchers.every(id => before?.watchers.includes(id))) return
    this.io.to(socketId).emit('drawing:watched', { round: audience.round, watched: true })
  }

  forget(socketId: string): void {
    const audience = this.audiences.get(socketId)
    if (!audience) return
    this.audiences.delete(socketId)
    this.io.to(socketId).emit('drawing:watched', { round: audience.round, watched: false })
  }

  async share(socketId: string, { round, strokes }: DrawingSharePayload, rooms: Rooms): Promise<AckResult> {
    const audience = this.audiences.get(socketId)
    if (!audience) return { ok: false, code: 'INVALID_PHASE', message: 'Nobody is watching' }
    if (round !== audience.round) {
      return { ok: false, code: 'STALE_ROUND', message: `Expected round ${audience.round}, received ${round}` }
    }
    await rooms.relayDrawing(audience.watchers, { round, playerId: audience.playerId, strokes })
    return { ok: true }
  }
}
