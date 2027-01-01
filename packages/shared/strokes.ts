import type { ValidationResult } from './protocol.ts'

/** Positions are in the board's own 512 × 512 space, whatever size it is on screen. */
export type DrawingPoint = { x: number; y: number }
export type StrokeTool = 'pen' | 'eraser'
export type DrawingStroke = {
  points: DrawingPoint[]
  tool: StrokeTool
  width: number
  color: string
}

/** A stroke as other players receive it: whole-number points, flattened to x, y, x, y… */
export type SharedStroke = Omit<DrawingStroke, 'points'> & { points: number[] }

/** Leaves room for the rest of the message under the server's 16 KiB limit. */
export const MAX_DRAWING_CHARS = 12_000
// shortcut: a drawing with more strokes loses its oldest ones, raise this if players notice
export const MAX_STROKES = 120
// A pressed pointer keeps reporting outside the board, so a line may run past the edge.
const MIN_COORDINATE = -512
const MAX_COORDINATE = 1024

const toCoordinate = (value: number) =>
  Math.round(Math.min(MAX_COORDINATE, Math.max(MIN_COORDINATE, value)))

/** Drops points closer than `gap` to the last one kept. Both ends of the line always stay. */
function thin(points: readonly DrawingPoint[], gap: number): number[] {
  const out: number[] = []
  let last: DrawingPoint | undefined
  points.forEach((point, i) => {
    if (last && i < points.length - 1 && Math.hypot(point.x - last.x, point.y - last.y) < gap) return
    last = point
    out.push(toCoordinate(point.x), toCoordinate(point.y))
  })
  return out
}

/** Prepares a drawing to send, with only as much detail as fits in one message. */
export function shareStrokes(strokes: readonly DrawingStroke[]): SharedStroke[] {
  const recent = strokes.slice(-MAX_STROKES)
  for (let gap = 2; ; gap *= 1.5) {
    const shared = recent.map(({ tool, width, color, points }) => ({ tool, width, color, points: thin(points, gap) }))
    // Past the board's diagonal only the ends of each line are left, which always fits.
    if (gap > 4096 || JSON.stringify(shared).length <= MAX_DRAWING_CHARS) return shared
  }
}

export function validateStrokes(value: unknown): ValidationResult<SharedStroke[]> {
  const invalid = { ok: false, message: 'Invalid drawing' } as const
  if (!Array.isArray(value) || value.length > MAX_STROKES) return invalid
  const strokes: SharedStroke[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return invalid
    const { tool, width, color, points, ...extra } = item as Record<string, unknown>
    if (Object.keys(extra).length > 0) return invalid
    if (tool !== 'pen' && tool !== 'eraser') return invalid
    if (typeof width !== 'number' || !(width >= 1 && width <= 40)) return invalid
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return invalid
    if (!Array.isArray(points) || points.length < 2 || points.length % 2 !== 0) return invalid
    if (!points.every(n => Number.isInteger(n) && n >= MIN_COORDINATE && n <= MAX_COORDINATE)) return invalid
    strokes.push({ tool, width, color, points })
  }
  return JSON.stringify(strokes).length <= MAX_DRAWING_CHARS ? { ok: true, value: strokes } : invalid
}
