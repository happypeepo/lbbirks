import type { DrawingSubmitPayload } from '../../../packages/shared/drawings.ts'
import type { AckResult, DrawingListAck } from '../../../packages/shared/protocol.ts'
import type { Rooms } from './rooms.ts'

export async function submitDrawing(
  rooms: Rooms,
  socketId: string,
  { strokes, ...word }: DrawingSubmitPayload
): Promise<AckResult> {
  const slot = await rooms.act(socketId, (engine, id) => engine.acceptDrawing(id, word))
  if (!slot.ok) return slot
  const { code, playerId, roundStartAt } = slot
  await rooms.saveDrawing(code, { playerId, categoryId: word.categoryId, roundStartAt, strokes })
  return { ok: true }
}

export async function listDrawings(rooms: Rooms, socketId: string): Promise<AckResult<DrawingListAck>> {
  const gallery = await rooms.act(socketId, (engine, id) => engine.openGallery(id))
  if (!gallery.ok) return gallery
  const { code, roundStartAt, since } = gallery
  if (since !== undefined) return { ok: true, drawings: await rooms.drawings(code, d => d.roundStartAt >= since) }
  return { ok: true, drawings: await rooms.drawings(code, d => d.roundStartAt === roundStartAt) }
}
