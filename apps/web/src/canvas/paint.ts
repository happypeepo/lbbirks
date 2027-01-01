import type { DrawingStroke } from '../../../../packages/shared/strokes.ts'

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
  context.globalCompositeOperation = 'source-over'
}

function paintStroke(context: CanvasRenderingContext2D, stroke: DrawingStroke) {
  const [first, ...rest] = stroke.points
  if (!first) return
  setStrokeStyle(context, stroke)
  if (rest.length === 0) {
    context.beginPath()
    context.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2)
    context.fill()
    return
  }
  context.beginPath()
  context.moveTo(first.x, first.y)
  for (const point of rest) context.lineTo(point.x, point.y)
  context.stroke()
}
