import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'

/** Locks the drawing surface after one primary stroke. Spread `handlers` on its wrapper. */
export function useOneStroke(active: boolean, resetKey: string) {
  const [locked, setLocked] = useState(false)
  const pointer = useRef<number | null>(null)
  const reset = useCallback(() => {
    pointer.current = null
    setLocked(false)
  }, [])
  useEffect(reset, [reset, resetKey])

  function end(event: PointerEvent) {
    if (pointer.current !== event.pointerId) return
    pointer.current = null
    setLocked(true)
  }

  return {
    locked: active && locked,
    reset,
    handlers: {
      onPointerDownCapture(event: PointerEvent) {
        // Same filter as Surface: only a primary press on the canvas leaves ink.
        if (!active || locked || !event.isPrimary || event.button !== 0) return
        if (event.target instanceof HTMLCanvasElement) pointer.current = event.pointerId
      },
      onPointerUpCapture: end,
      onPointerCancelCapture: end,
    },
  }
}
