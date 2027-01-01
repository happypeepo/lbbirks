import { useState } from 'react'
import type { Choice, Offers, Room } from '../../../../packages/shared/game.ts'
import { isValidChoice } from './logic.ts'
import './screens.css'

type Props = {
  room: Room
  choices: Offers
  onSelect: (choice: Choice) => void
  /** Seconds left to choose. At 0 input is disabled until the server auto-picks. */
  secondsLeft?: number
  /** Set once the server has confirmed a choice for this player. */
  locked?: boolean
}

export function Selection({room, choices, onSelect, secondsLeft, locked = false}: Props) {
  const [picked, setPicked] = useState<Choice | null>(null)
  const timedOut = secondsLeft !== undefined && secondsLeft <= 0
  const closed = locked || timedOut || picked !== null

  function pick(choice: Choice) {
    if (closed || !isValidChoice(choice)) return
    setPicked(choice)
    onSelect(choice)
  }

  const status = picked ? `You picked ${picked.label}. Waiting for the others…`
    : locked ? 'Your word is locked in. Waiting for the others…'
    : timedOut ? 'Time’s up! A word is being picked for you…'
    : ''

  return <section className="lb lb-select">
    <p className="lb-meta">Room {room.code} · {room.players.length} players</p>
    <h1>Pick a word</h1>
    {secondsLeft !== undefined &&
      <p className="lb-timer" role="timer" data-low={secondsLeft <= 3 || undefined}>
        <span>{Math.max(0, Math.ceil(secondsLeft))}</span> s left
      </p>}
    <div className="lb-choices">
      {choices.map(choice =>
        <button key={choice.id} className="lb-choice" onClick={() => pick(choice)}
          disabled={closed && picked?.id !== choice.id || !isValidChoice(choice)}
          aria-pressed={picked ? picked.id === choice.id : undefined}
          aria-disabled={closed || undefined}>{choice.label}</button>)}
    </div>
    <p className="lb-status" role="status">{status}</p>
  </section>
}
