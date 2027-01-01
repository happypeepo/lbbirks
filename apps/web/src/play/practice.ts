import { categories, offers, type Choice, type Offers } from '../../../../packages/shared/game.ts'
import type { DrawingStroke } from '../../../../packages/shared/strokes.ts'
import { inkContext, paintStrokes } from '../canvas/paint.ts'

export type Practice =
  | { screen: 'choose'; choices: Offers }
  | { screen: 'draw'; target: Choice; startedAt: number }
  | { screen: 'result'; target: Choice; image: string; matched: boolean }

export function deal(): Practice {
  const pool = categories.map((_, i) => i)
  const pick = () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
  return { screen: 'choose', choices: offers([pick(), pick(), pick()]) }
}

export function saveSketch(strokes: readonly DrawingStroke[]) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = inkContext(canvas)
  paintStrokes(ctx, strokes)
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, 512, 512)
  return canvas.toDataURL()
}
