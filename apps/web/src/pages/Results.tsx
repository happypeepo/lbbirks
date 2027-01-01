import type { Player } from '../../../../packages/shared/game.ts'
import type { RoundPlayerSummary } from '../../../../packages/shared/state.ts'
import { rankFinal, rankRound } from './logic.ts'
import './screens.css'

type RoundProps = {
  round: number
  totalRounds: number
  players: readonly RoundPlayerSummary[]
  meId: string
  /** Omit when the server advances automatically. */
  onNext?: () => void
  onLeave: () => void
}

const ordinal = (n: number) => `#${n}`

export function RoundResults({round, totalRounds, players, meId, onNext, onLeave}: RoundProps) {
  const ranked = rankRound(players)
  const last = round >= totalRounds
  return <section className="lb lb-results">
    <p className="lb-meta">Round {round} of {totalRounds}</p>
    <h1>Round results</h1>
    <ol className="lb-board" aria-label="Scores after this round">
      {ranked.map(p => <li key={p.playerId} className="lb-row" data-me={p.playerId === meId || undefined}>
        <span className="lb-rank">{ordinal(p.rank)}</span>
        <span className="lb-name">{p.name}{p.playerId === meId && <small> (you)</small>}
          <small className="lb-sub">{p.solved ? 'Guessed it!' : 'Missed'}</small></span>
        <span className="lb-delta" data-zero={p.roundPoints === 0 || undefined}>+{p.roundPoints}</span>
        <span className="lb-total">{p.totalScore}</span>
      </li>)}
    </ol>
    {ranked.length === 0 && <p className="lb-status">No scores yet.</p>}
    <div className="lb-actions">
      {onNext && <button className="lb-btn" onClick={onNext}>{last ? 'See final results' : 'Next round'}</button>}
      <button className="lb-btn lb-btn-ghost" onClick={onLeave}>Leave game</button>
    </div>
  </section>
}

type FinalProps = {
  players: readonly Player[]
  meId: string
  onRematch: () => void
  onLeave: () => void
}

export function FinalResults({players, meId, onRematch, onLeave}: FinalProps) {
  const ranked = rankFinal(players)
  const winners = ranked.filter(p => p.rank === 1 && p.score > 0)
  const headline = winners.length === 0 ? 'Nobody scored this time'
    : winners.length === 1 ? `${winners[0].name} wins!`
    : `${winners.map(w => w.name).join(' & ')} tie for first!`
  return <section className="lb lb-results lb-final">
    <p className="lb-meta">Final results</p>
    <h1>{headline}</h1>
    <ol className="lb-board" aria-label="Final scores">
      {ranked.map(p => <li key={p.id} className="lb-row" data-me={p.id === meId || undefined}
        data-top={p.rank === 1 && p.score > 0 || undefined}>
        <span className="lb-rank">{ordinal(p.rank)}</span>
        <span className="lb-name">{p.name}{p.id === meId && <small> (you)</small>}</span>
        <span className="lb-total">{p.score}</span>
      </li>)}
    </ol>
    <div className="lb-actions">
      <button className="lb-btn" onClick={onRematch}>Rematch</button>
      <button className="lb-btn lb-btn-ghost" onClick={onLeave}>Leave game</button>
    </div>
  </section>
}
