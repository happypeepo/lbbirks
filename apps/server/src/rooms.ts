import { addDrawing, type RoundDrawing } from '../../../packages/shared/drawings.ts'
import type { AckResult, ClockSyncAck, DrawingLiveEvent, RoomSessionAck } from '../../../packages/shared/protocol.ts'
import type { PublicRoomState } from '../../../packages/shared/state.ts'
import { MultiplayerEngine, type EngineOptions } from './engine.ts'

/** Runs one player action. `id` is how the engine knows the socket, which can differ from `socket.id`. */
export type RoomAction<T extends object> = (engine: MultiplayerEngine, id: string) => AckResult<T>

/** Hands a live drawing to sockets connected to this process. */
export type DeliverDrawing = (socketIds: string[], drawing: DrawingLiveEvent) => void

export interface Rooms {
  /** Act in the room the socket is already in. */
  act<T extends object>(socketId: string, action: RoomAction<T>): Promise<AckResult<T>>
  /** Create (`code` null), join or resume a room. */
  enter(
    socketId: string,
    code: string | null,
    action: RoomAction<RoomSessionAck>
  ): Promise<AckResult<RoomSessionAck>>
  disconnect(socketId: string): Promise<void>
  /** Passes a live drawing on without storing it. Sockets go by the ids the engine knows. */
  relayDrawing(socketIds: string[], drawing: DrawingLiveEvent): Promise<void>
  roomCodeOf(socketId: string): string | null
  roomState(code: string): Promise<PublicRoomState | null>
  /** Keeps a drawing for the gallery, and announces it if the round is already over. */
  saveDrawing(code: string, drawing: RoundDrawing): Promise<void>
  /** The kept drawings that match, oldest turn first. */
  drawings(code: string, wanted: (drawing: RoundDrawing) => boolean): Promise<RoundDrawing[]>
  clockSync(clientSentAt: number): AckResult<ClockSyncAck>
  open(): Promise<void>
  close(): Promise<void>
}

/** Rooms in this process's memory: one server, nothing to install. */
export class LocalRooms implements Rooms {
  private readonly engine: MultiplayerEngine
  private readonly gallery = new Map<string, RoundDrawing[]>()
  private readonly options: EngineOptions
  private readonly deliver: DeliverDrawing

  constructor(options: EngineOptions, deliver: DeliverDrawing) {
    this.options = options
    this.deliver = deliver
    this.engine = new MultiplayerEngine({
      ...options,
      hooks: {
        ...options.hooks,
        onRoomState: room => {
          if (room.phase === 'LOBBY') this.gallery.delete(room.code)
          options.hooks?.onRoomState?.(room)
        },
        onRoomClosed: event => {
          this.gallery.delete(event.roomCode)
          options.hooks?.onRoomClosed?.(event)
        },
      },
    })
  }

  async act<T extends object>(socketId: string, action: RoomAction<T>) {
    return action(this.engine, socketId)
  }

  async enter(socketId: string, _code: string | null, action: RoomAction<RoomSessionAck>) {
    return action(this.engine, socketId)
  }

  async disconnect(socketId: string) {
    this.engine.handleDisconnect(socketId)
  }

  async relayDrawing(socketIds: string[], drawing: DrawingLiveEvent) {
    this.deliver(socketIds, drawing)
  }

  roomCodeOf(socketId: string) {
    return this.engine.getSocketRoomCode(socketId)
  }

  async roomState(code: string) {
    return this.engine.getRoomState(code)
  }

  async saveDrawing(code: string, drawing: RoundDrawing) {
    const room = this.engine.getRoomState(code)
    if (room?.roundStartAt !== drawing.roundStartAt) return
    const keepRounds = room.settings.mode === 'skribbl'
    this.gallery.set(code, addDrawing(this.gallery.get(code) ?? [], drawing, keepRounds))
    if (room.phase !== 'DRAWING') this.options.hooks?.onDrawing?.(code, drawing)
  }

  async drawings(code: string, wanted: (drawing: RoundDrawing) => boolean) {
    return (this.gallery.get(code) ?? []).filter(wanted).sort((a, b) => a.roundStartAt - b.roundStartAt)
  }

  clockSync(clientSentAt: number) {
    return this.engine.clockSync(clientSentAt)
  }

  async open() {}

  async close() {
    this.engine.dispose()
  }
}
