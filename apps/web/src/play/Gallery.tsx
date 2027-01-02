import { useEffect, useRef, useState } from 'react'
import type { RoundDrawing } from '../../../../packages/shared/drawings.ts'
import { categories } from '../../../../packages/shared/game.ts'
import { Sketch } from '../canvas/Sketch.tsx'
import './gallery.css'

/** Everyone's finished drawings, in the order of `players`. */
export function Gallery({ drawings, players, me }: {
  drawings: readonly RoundDrawing[]
  players: readonly { id: string; name: string }[]
  me: string | null
}) {
  if (!drawings.length) return <p className="gallery-empty" role="status">No drawings yet.</p>
  return (
    <ul className="gallery" aria-label="Drawings" tabIndex={0}>
      {players.flatMap(player => drawings.filter(d => d.playerId === player.id).map(drawing => (
        <Frame
          key={`${player.id}:${drawing.categoryId}:${drawing.roundStartAt}`}
          drawing={drawing}
          artist={player.id === me ? `${player.name} (you)` : player.name}
        />
      )))}
    </ul>
  )
}

/** Paints only while on screen: a full Time Attack room has more canvases than a phone can hold. */
function Frame({ drawing, artist }: { drawing: RoundDrawing; artist: string }) {
  const frame = useRef<HTMLLIElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(entries => setSeen(entries.at(-1)!.isIntersecting))
    observer.observe(frame.current!)
    return () => observer.disconnect()
  }, [])
  const word = categories[drawing.categoryId]
  return (
    <li ref={frame}>
      <div className="paper">{seen && <Sketch strokes={drawing.strokes} label={`${word} by ${artist}`} />}</div>
      <strong>{word}</strong>
      <small>{artist}</small>
    </li>
  )
}
