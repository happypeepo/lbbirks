import { validateWordSelect, type ValidationResult } from './protocol.ts'
import { validateStrokes, type SharedStroke } from './strokes.ts'

/** A finished drawing in the results gallery. `roundStartAt` tells rounds apart, even across rematches. */
export type RoundDrawing = {
  playerId: string
  categoryId: number
  roundStartAt: number
  strokes: SharedStroke[]
}

export type DrawingSubmitPayload = {
  round: number
  categoryId: number
  strokes: SharedStroke[]
}

/** An unsolved drawing is only final once the round is over. This leaves time for one dropped connection. */
export const DRAWING_GRACE_MS = 5_000

// shortcut: Time Attack shows a player's first 30 solved words, raise this if anyone gets further
export const MAX_SOLVED_DRAWINGS = 30

/** One drawing per player and word, from the newest round only. */
export function addDrawing(known: readonly RoundDrawing[], next: RoundDrawing, keepRounds = false): RoundDrawing[] {
  return [
    ...known.filter(
      d =>
        (keepRounds && d.roundStartAt !== next.roundStartAt) ||
        (d.roundStartAt === next.roundStartAt &&
          (d.playerId !== next.playerId || d.categoryId !== next.categoryId))
    ),
    next,
  ]
}

export function validateDrawingSubmit(payload: unknown): ValidationResult<DrawingSubmitPayload> {
  const { strokes: drawn, ...rest } = (payload ?? {}) as Record<string, unknown>
  const word = validateWordSelect(rest)
  if (!word.ok) return { ok: false, message: 'Invalid drawing:submit payload' }
  const strokes = validateStrokes(drawn)
  return strokes.ok ? { ok: true, value: { ...word.value, strokes: strokes.value } } : strokes
}
