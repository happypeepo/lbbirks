import type { Choice, Offers, Room } from '../../../../packages/shared/game.ts'

type Props = { room: Room; choices: Offers; onSelect: (choice: Choice) => void }
export function Selection({room, choices, onSelect}: Props) {
  return <section>
    <p>Room {room.code} · {room.players.length} players</p>
    <h1>Pick a word</h1>
    {choices.map(choice =>
      <button key={choice.id} onClick={() => onSelect(choice)}>{choice.label}</button>)}
  </section>
}
