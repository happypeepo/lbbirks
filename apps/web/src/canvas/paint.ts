import type { DrawingStroke } from '../../../../packages/shared/strokes.ts'
import { floodFill } from './fill.ts'

export const WHITE = '#ffffff'

/** Fills read the board back, which is slow from a graphics card. Only a canvas's first call sets this. */
export const inkContext = (canvas: HTMLCanvasElement) => canvas.getContext('2d', { willReadFrequently: true })!

export function setStrokeStyle(context: CanvasRenderingContext2D, stroke: DrawingStroke) {
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.lineWidth = stroke.width
  context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
  context.fillStyle = stroke.color
  context.strokeStyle = stroke.color
}

/** Replaces whatever is on the board with these strokes. */
export function paintStrokes(context: CanvasRenderingContext2D, strokes: readonly DrawingStroke[]) {
  context.clearRect(0, 0, 512, 512)
  for (const stroke of strokes) paintStroke(context, stroke)
}

/** Adds one stroke to the board. Returns false if it changed nothing, as when filling red with red. */
export function paintStroke(context: CanvasRenderingContext2D, stroke: DrawingStroke): boolean {
  const [first, ...rest] = stroke.points
  if (!first) return false
  if (stroke.tool === 'fill') {
    const board = context.getImageData(0, 0, 512, 512)
    if (!floodFill(board, first.x, first.y, stroke.color)) return false
    context.putImageData(board, 0, 0)
    return true
  }
  setStrokeStyle(context, stroke)
  context.beginPath()
  if (rest.length === 0) {
    context.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2)
    context.fill()
  } else {
    context.moveTo(first.x, first.y)
    for (const point of rest) context.lineTo(point.x, point.y)
    context.stroke()
  }
  context.globalCompositeOperation = 'source-over'
  return true
}

/**
 * The drawing as the AI should judge it. It reads darkness, so every line is black whatever its color,
 * white ink erases, and fills, which would turn a shape into a blob, are left out.
 */
export function lineArt(strokes: readonly DrawingStroke[]): DrawingStroke[] {
  return strokes
    .filter(stroke => stroke.tool !== 'fill')
    .map(stroke => ({ ...stroke, color: '#000000', tool: stroke.color === WHITE ? 'eraser' : stroke.tool }))
}
