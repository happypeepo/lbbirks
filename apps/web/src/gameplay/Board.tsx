import { useRef } from 'react'
import { Surface } from '../canvas/Surface'
import type { Drawing, Choice } from '../../../../packages/shared/game.ts'

export function Board({choice, onExit}: {choice: Choice; onExit: () => void}) {
  const pen = useRef<Drawing>(null)
  return <section>
    <h1>Draw {choice.label}</h1>
    <Surface ref={pen} />
    <footer>
      <button onClick={() => pen.current?.clear()}>Clear</button>
      <button onClick={onExit}>Change word</button>
    </footer>
  </section>
}
