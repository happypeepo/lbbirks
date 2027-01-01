import { useEffect, type RefObject } from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import { isRoundOver } from '../../../../packages/shared/state.ts'
import { shareStrokes } from '../../../../packages/shared/strokes.ts'
import { useRoomSnapshot, useRoomStore } from './hooks.ts'

/** Hands in this player's unsolved drawing when the round ends, and returns everyone's for the gallery. */
export function useRoundDrawings(drawingRef: RefObject<Drawing | null>) {
  const store = useRoomStore()
  const { room, connection, drawings } = useRoomSnapshot()

  useEffect(() => {
    let before = store.getSnapshot()
    // The board unmounts with the round. The store tells us first, while the ink is still there.
    return store.subscribe(() => {
      const { room: last, privateState } = before
      before = store.getSnapshot()
      const { room: now, playerId } = before
      if (last?.phase !== 'DRAWING' || last.code !== now?.code || last.round !== now.round) return
      if (!isRoundOver(now.phase) || now.settings.mode === 'time_attack') return
      // A solved drawing was handed in when the AI got it.
      if (now.players.find(p => p.id === playerId)?.solved) return
      const word = privateState?.round === last.round ? privateState.selectedWord : undefined
      const strokes = drawingRef.current?.strokes() ?? []
      if (word && strokes.length) void store.submitDrawing(last.round, word.id, shareStrokes(strokes))
    })
  }, [store, drawingRef])

  const over = isRoundOver(room?.phase) && connection === 'connected'
  const round = room?.roundStartAt ?? null
  useEffect(() => {
    if (over && round !== null) void store.loadDrawings()
  }, [store, over, round])

  return drawings.filter(d => d.roundStartAt === round)
}
