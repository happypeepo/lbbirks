import { useEffect, type RefObject } from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import { isRoundOver } from '../../../../packages/shared/state.ts'
import { shareStrokes } from '../../../../packages/shared/strokes.ts'
import { useRoomSnapshot, useRoomStore } from './hooks.ts'
import type { RoomStoreSnapshot } from './roomStore.ts'

export function drawingSubmissionForTransition(
  before: Pick<RoomStoreSnapshot, 'room' | 'privateState'>,
  after: Pick<RoomStoreSnapshot, 'room' | 'playerId'>
): { round: number; categoryId: number } | null {
  const { room: last, privateState } = before
  const { room: now, playerId } = after
  if (last?.phase !== 'DRAWING' || last.code !== now?.code || last.round !== now.round) return null
  if (!isRoundOver(now.phase) || now.settings.mode === 'time_attack') return null
  if (last.skribbl && last.skribbl.turn !== now.skribbl?.turn) return null
  if ((last.settings.mode === 'skribbl' || last.skribbl) && (!playerId || last.skribbl?.drawerId !== playerId)) {
    return null
  }
  // A solved drawing was handed in when the AI got it.
  if (now.players.find(p => p.id === playerId)?.solved) return null
  const sameTurn =
    privateState?.round === last.round &&
    (!last.skribbl || privateState.turn === last.skribbl.turn)
  const word = sameTurn ? privateState?.selectedWord : undefined
  return word ? { round: last.round, categoryId: word.id } : null
}

/** Hands in this player's unsolved drawing when the round ends, and returns everyone's for the gallery. */
export function useRoundDrawings(drawingRef: RefObject<Drawing | null>) {
  const store = useRoomStore()
  const { room, connection, drawings } = useRoomSnapshot()

  useEffect(() => {
    let before = store.getSnapshot()
    // The board unmounts with the round. The store tells us first, while the ink is still there.
    return store.subscribe(() => {
      const prev = before
      before = store.getSnapshot()
      const target = drawingSubmissionForTransition(prev, before)
      if (!target) return
      const strokes = drawingRef.current?.strokes() ?? []
      if (strokes.length) void store.submitDrawing(target.round, target.categoryId, shareStrokes(strokes))
    })
  }, [store, drawingRef])

  const over = isRoundOver(room?.phase) && connection === 'connected'
  const round = room?.roundStartAt ?? null
  const wholeMatch = room?.settings.mode === 'skribbl' && room.phase === 'GAME_RESULTS'
  useEffect(() => {
    if (over && (round !== null || wholeMatch)) void store.loadDrawings()
  }, [store, over, round, wholeMatch])

  return wholeMatch ? drawings : drawings.filter(d => d.roundStartAt === round)
}
