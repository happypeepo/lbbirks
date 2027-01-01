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
  clockSync(clientSentAt: number): AckResult<ClockSyncAck>
  open(): Promise<void>
  close(): Promise<void>
}

/** Rooms in this process's memory: one server, nothing to install. */
export class LocalRooms implements Rooms {
  private readonly engine: MultiplayerEngine
  private readonly deliver: DeliverDrawing

  constructor(options: EngineOptions, deliver: DeliverDrawing) {
    this.engine = new MultiplayerEngine(options)
    this.deliver = deliver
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

  clockSync(clientSentAt: number) {
    return this.engine.clockSync(clientSentAt)
  }

  async open() {}

  async close() {
    this.engine.dispose()
  }
}
