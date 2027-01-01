import { categories, offers, type Choice, type Offers } from '../../../../packages/shared/game.ts'

export type Practice =
  | { screen: 'choose'; choices: Offers }
  | { screen: 'draw'; target: Choice; startedAt: number }
  | { screen: 'result'; target: Choice; image: string; matched: boolean }

export function deal(): Practice {
  const pool = categories.map((_, i) => i)
  const pick = () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
  return { screen: 'choose', choices: offers([pick(), pick(), pick()]) }
}

// Composite onto a copy. DoodleNet needs transparent blank pixels in the live canvas.
export function saveSketch(bitmap: ImageData) {
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext('2d')!
  ctx.putImageData(bitmap, 0, 0)
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, bitmap.width, bitmap.height)
  return canvas.toDataURL()
}
