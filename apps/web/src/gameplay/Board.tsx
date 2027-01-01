import { useCallback, useRef, type Ref } from 'react'
import { Surface } from '../canvas/Surface'
import type { Drawing, Choice } from '../../../../packages/shared/game.ts'
import './board.css'

type BoardProps = {
  choice: Choice
  onExit: () => void
  drawingRef?: Ref<Drawing>
  onInkChange?: () => void
  roundId?: number | string
  locked?: boolean
  showExit?: boolean
}

export function Board({
  choice,
  onExit,
  drawingRef,
  onInkChange,
  roundId,
  locked = false,
  showExit = true,
}: BoardProps) {
  const pen = useRef<Drawing>(null)
  const attachDrawing = useCallback(
    (drawing: Drawing | null) => {
      pen.current = drawing
      if (typeof drawingRef === 'function') drawingRef(drawing)
      else if (drawingRef) drawingRef.current = drawing
    },
    [drawingRef],
  )

  return (
    <section className="drawing-board">
      <h1>Draw {choice.label}</h1>
      <Surface
        ref={attachDrawing}
        disabled={locked}
        roundId={roundId}
        onInkChange={onInkChange}
      />
      <footer className="drawing-board-actions">
        <button type="button" disabled={locked} onClick={() => pen.current?.clear()}>
          Clear
        </button>
        {showExit && (
          <button type="button" disabled={locked} onClick={onExit}>
            Change word
          </button>
        )}
      </footer>
    </section>
  )
}
