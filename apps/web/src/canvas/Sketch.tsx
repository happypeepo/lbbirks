import { useEffect, useRef } from 'react'
import type { SharedStroke } from '../../../../packages/shared/strokes.ts'
import { inkContext, paintStrokes } from './paint.ts'

/** Someone's drawing, to look at only. */
export function Sketch({ strokes, label }: { strokes: readonly SharedStroke[]; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    paintStrokes(
      inkContext(canvas.current!),
      strokes.map(({ points, ...stroke }) => ({
        ...stroke,
        points: Array.from({ length: points.length / 2 }, (_, i) => ({ x: points[i * 2], y: points[i * 2 + 1] })),
      })),
    )
  }, [strokes])
  return <canvas ref={canvas} className="sketch" role="img" aria-label={label} width={512} height={512} />
}
