import { useEffect, type RefObject } from 'react'
import { tickMs, type Drawing } from '../../../../packages/shared/game.ts'
import { shareStrokes, type SharedStroke } from '../../../../packages/shared/strokes.ts'
import { useRoomSnapshot, useRoomStore } from './hooks.ts'
import type { RoomStoreSnapshot } from './roomStore.ts'

const RETRY_MS = 500
const NOTHING: readonly SharedStroke[] = []

export function canShareDrawing(snap: Pick<RoomStoreSnapshot, 'room' | 'playerId' | 'watched'>): boolean {
  const { room, playerId, watched } = snap
  if (!watched) return false
  if (room && watched.round !== room.round) return false
  if (room?.skribbl) {
    return room.phase === 'DRAWING' && Boolean(playerId) && room.skribbl.drawerId === playerId
  }
  return true
}

/** Sends this player's drawing while somebody watches, and only when it has changed. */
export function useShareDrawing(drawingRef: RefObject<Drawing | null>) {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const { watched, room } = snap
  const shareable = canShareDrawing(snap)
  const skribblTurn = room?.skribbl?.turn
  const skribblDrawerId = room?.skribbl?.drawerId

  useEffect(() => {
    if (!shareable || !watched) return
    let sent = ''
    let sending = false
    let cancelled = false
    async function send() {
      if (cancelled || sending || !drawingRef.current) return
      const strokes = shareStrokes(drawingRef.current.strokes())
      const drawing = JSON.stringify(strokes)
      if (drawing === sent) return
      sending = true
      const res = await store.shareDrawing({ round: watched!.round, strokes })
      sending = false
      if (!cancelled && res.ok) sent = drawing
    }
    void send()
    const timer = setInterval(send, tickMs)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [shareable, watched, skribblTurn, skribblDrawerId, drawingRef, store])
}

/** Watches a player for as long as this is mounted. The server ends it with the round. */
export function useWatchedDrawing(playerId: string | undefined): readonly SharedStroke[] {
  const store = useRoomStore()
  const { room, connection, liveDrawing } = useRoomSnapshot()
  const round = room?.round ?? 0
  const online = connection === 'connected'

  useEffect(() => {
    if (!playerId || !online) return
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    async function watch() {
      const res = await store.watchPlayer({ round, playerId: playerId! })
      if (!res.ok && !stopped) retry = setTimeout(watch, RETRY_MS)
    }
    void watch()
    return () => {
      stopped = true
      clearTimeout(retry)
    }
  }, [playerId, online, round, store])

  return liveDrawing?.playerId === playerId && liveDrawing?.round === round ? liveDrawing.strokes : NOTHING
}
