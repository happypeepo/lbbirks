import type { ValidationResult } from './protocol.ts'

/** Positions are in the board's own 512 × 512 space, whatever size it is on screen. */
export type DrawingPoint = { x: number; y: number }
/** A fill is one point: where its color pours out, up to the lines around it. */
export type StrokeTool = 'pen' | 'eraser' | 'fill'
export type DrawingStroke = {
  points: DrawingPoint[]
  tool: StrokeTool
  width: number
  color: string
}

/** A stroke as other players receive it: points to one decimal, flattened to x, y, x, y… */
export type SharedStroke = Omit<DrawingStroke, 'points'> & { points: number[] }

/** Leaves room for the rest of the message under the server's 16 KiB limit. */
export const MAX_DRAWING_CHARS = 12_000
// shortcut: a drawing with more strokes loses its oldest ones, raise this if players notice
export const MAX_STROKES = 120
// A pressed pointer keeps reporting outside the board, so a line may run past the edge.
const MIN_COORDINATE = -512
const MAX_COORDINATE = 1024
/** How far, in board units, a stored line may stray from the one drawn. */
const DETAIL = 0.4

// One decimal: whole numbers make a drawn curve visibly bumpy.
const toCoordinate = (value: number) =>
  Math.round(Math.min(MAX_COORDINATE, Math.max(MIN_COORDINATE, value)) * 10) / 10
const isCoordinate = (value: unknown) => typeof value === 'number' && toCoordinate(value) === value

/** Keeps only the points needed to stay within `tolerance` of the line. Both ends always stay. */
function simplify(points: readonly DrawingPoint[], tolerance: number): readonly DrawingPoint[] {
  const first = points[0]
  const last = points[points.length - 1]
  if (points.length < 2) return points
  const dx = last.x - first.x
  const dy = last.y - first.y
  let corner = 0
  let furthest = tolerance
  for (let i = 1; i < points.length - 1; i++) {
    const { x, y } = points[i]
    const along = ((x - first.x) * dx + (y - first.y) * dy) / (dx * dx + dy * dy || 1)
    const t = Math.min(1, Math.max(0, along))
    const distance = Math.hypot(x - first.x - t * dx, y - first.y - t * dy)
    if (distance > furthest) {
      furthest = distance
      corner = i
    }
  }
  if (corner) {
    return [...simplify(points.slice(0, corner + 1), tolerance).slice(0, -1), ...simplify(points.slice(corner), tolerance)]
  }
  // A line that goes nowhere is a dot, and a canvas paints nothing for two equal points.
  return dx || dy ? [first, last] : [first]
}

const settle = (stroke: DrawingStroke, tolerance: number): DrawingStroke => ({
  ...stroke,
  points: [...simplify(stroke.points.map(({ x, y }) => ({ x: toCoordinate(x), y: toCoordinate(y) })), tolerance)],
})

const flatten = (strokes: readonly DrawingStroke[], tolerance: number): SharedStroke[] =>
  strokes.map(stroke => {
    const { tool, width, color, points } = settle(stroke, tolerance)
    return { tool, width, color, points: points.flatMap(({ x, y }) => [x, y]) }
  })

/**
 * A finished stroke as other players will see it, for the board to keep too: a fill stops at the same
 * lines on every screen only if those lines are the same. Sharing it later changes nothing more.
 * Strokes get a little coarser as the message fills up, so that a busy drawing still fits whole.
 */
export function settleStroke(stroke: DrawingStroke, before: readonly DrawingStroke[]): DrawingStroke {
  const used = JSON.stringify(flatten(before, DETAIL)).length / MAX_DRAWING_CHARS
  return settle(stroke, DETAIL * (1 + 3 * Math.min(1, used)))
}

/** Prepares a drawing to send, with only as much detail as fits in one message. */
export function shareStrokes(strokes: readonly DrawingStroke[]): SharedStroke[] {
  const fits = (shared: SharedStroke[]) => JSON.stringify(shared).length <= MAX_DRAWING_CHARS
  const whole = flatten(strokes, DETAIL)
  if (whole.length <= MAX_STROKES && fits(whole)) return whole
  // shortcut: with a line missing or coarser, a fill could pour over the whole board, so a drawing too
  // big for one message is sent without its fills. Raise the message limit if players notice.
  const lines = strokes.filter(stroke => stroke.tool !== 'fill').slice(-MAX_STROKES)
  for (let tolerance = DETAIL; ; tolerance *= 1.5) {
    const shared = flatten(lines, tolerance)
    // Past the board's diagonal only the ends of each line are left, which always fits.
    if (tolerance > 4096 || fits(shared)) return shared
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
    if (tool !== 'pen' && tool !== 'eraser' && tool !== 'fill') return invalid
    if (typeof width !== 'number' || !(width >= 1 && width <= 40)) return invalid
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return invalid
    if (!Array.isArray(points) || points.length < 2 || points.length % 2 !== 0) return invalid
    if (!points.every(isCoordinate)) return invalid
    if (tool === 'fill' && (points.length !== 2 || !points.every(n => Number.isInteger(n) && n >= 0 && n < 512))) return invalid
    strokes.push({ tool, width, color, points })
  }
  return JSON.stringify(strokes).length <= MAX_DRAWING_CHARS ? { ok: true, value: strokes } : invalid
}
