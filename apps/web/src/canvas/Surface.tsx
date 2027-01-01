import { useImperativeHandle, useRef, type PointerEvent, type Ref } from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'

export function Surface({ref}: {ref: Ref<Drawing>}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const active = useRef<number | null>(null)
  const ctx = () => canvas.current!.getContext('2d')!
  useImperativeHandle(ref, () => ({
    snapshot: () => ctx().getImageData(0, 0, 512, 512),
    clear: () => ctx().clearRect(0, 0, 512, 512)
  }))
  function draw(event: PointerEvent<HTMLCanvasElement>) {
    if (active.current !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) * 512 / rect.width
    const y = (event.clientY - rect.top) * 512 / rect.height
    const c = ctx()
    c.lineCap = 'round'
    c.lineWidth = 10
    if (event.type === 'pointerdown') {
      // WebKit can discard a stroke whose endpoints are identical.
      c.arc(x, y, c.lineWidth / 2, 0, Math.PI * 2)
      c.fill()
    } else {
      c.lineTo(x, y)
      c.stroke()
    }
    c.beginPath()
    c.moveTo(x, y)
  }
  return <canvas aria-label="Drawing area" ref={canvas} width={512} height={512}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      active.current = event.pointerId
      event.currentTarget.setPointerCapture(event.pointerId)
      ctx().beginPath()
      draw(event)
    }}
    onPointerMove={draw}
    onLostPointerCapture={() => { active.current = null }} />
}
