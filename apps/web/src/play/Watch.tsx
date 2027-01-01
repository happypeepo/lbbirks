import { useEffect, useState } from 'react'
import { isStillDrawing } from '../../../../packages/shared/state.ts'
import { Sketch } from '../canvas/Sketch.tsx'
import { useRoom, useWatchedDrawing } from '../networking/index.ts'
import { Critter, type Look } from '../split/Art.tsx'
import './watch.css'

/** Takes the place of a finished player's board: someone else's drawing, as it happens. */
export function Watch({ avatarFor }: { avatarFor: (id: string, player: string) => Look }) {
  const drawing = useRoom().players.filter(isStillDrawing)
  const [picked, setPicked] = useState<string>()
  const target = drawing.find(p => p.id === picked) ?? drawing[0]
  const strokes = useWatchedDrawing(target?.id)

  // Stay with whoever was chosen for them, even if a player earlier in the list comes back.
  useEffect(() => {
    if (target) setPicked(target.id)
  }, [target?.id])

  return (
    <>
      <div className="board watch">
        {target
          ? <Sketch strokes={strokes} label={`${target.name}’s drawing`} />
          : <div className="lock"><span>Waiting for the round to end</span></div>}
      </div>
      <div className="side">
        <p className="tally" role="status">{target ? `Watching ${target.name}` : 'Nobody else is drawing'}</p>
        <ul className="people" aria-label="Still drawing">
          {drawing.map(p => (
            <li className={p === target ? 'you' : ''} key={p.id}>
              <button className="watch-player" aria-pressed={p === target} onClick={() => setPicked(p.id)}>
                <Critter look={avatarFor(p.id, p.name)} />
                <span className="name">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
