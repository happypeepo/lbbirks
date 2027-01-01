import { useCallback, useRef, type Ref } from 'react'
import { Surface } from '../canvas/Surface'
import type { Drawing, Choice } from '../../../../packages/shared/game.ts'
import type { PublicPlayerState } from '../../../../packages/shared/state.ts'
import {
  formatRemainingTime,
  removeConsecutiveGuessDuplicates,
  type BoardGuess,
  type BoardRoundStatus,
} from './presentation.ts'
import './board.css'

type BoardProps = {
  choice: Choice
  onExit: () => void
  drawingRef?: Ref<Drawing>
  onInkChange?: () => void
  roundId?: number | string
  remainingMs?: number | null
  currentGuess?: BoardGuess | null
  guesses?: readonly BoardGuess[]
  players?: readonly PublicPlayerState[]
  score?: number
  roundPoints?: number
  status?: BoardRoundStatus
  locked?: boolean
  showExit?: boolean
}

export function Board({
  choice,
  onExit,
  drawingRef,
  onInkChange,
  roundId,
  remainingMs,
  currentGuess = null,
  guesses = [],
  players = [],
  score,
  roundPoints,
  status = 'drawing',
  locked = false,
  showExit = true,
}: BoardProps) {
  const pen = useRef<Drawing>(null)
  const inputLocked = locked || status !== 'drawing'
  const roundStateLabel =
    status === 'waiting'
      ? 'Waiting for players'
      : status === 'finished'
        ? 'Round finished'
        : locked
          ? 'Drawing locked'
          : 'Drawing in progress'
  const allGuesses = currentGuess ? [...guesses, currentGuess] : guesses
  const visibleGuesses = removeConsecutiveGuessDuplicates(allGuesses)
  const attachDrawing = useCallback(
    (drawing: Drawing | null) => {
      pen.current = drawing
      if (typeof drawingRef === 'function') drawingRef(drawing)
      else if (drawingRef) drawingRef.current = drawing
    },
    [drawingRef],
  )

  return (
    <section
      className="drawing-board"
      data-round-state={status === 'drawing' && locked ? 'locked' : status}
    >
      <header className="drawing-board-heading">
        <div>
          <h1>Draw {choice.label}</h1>
          <p>
            Round <span data-testid="round-number">{roundId ?? '—'}</span>
          </p>
        </div>
        <p className="drawing-round-state" role="status" aria-live="polite" data-testid="round-state">
          {roundStateLabel}
        </p>
      </header>
      <section className="drawing-board-hud" aria-label="Round information">
        <dl className="drawing-board-stats">
          <div>
            <dt>Time left</dt>
            <dd data-testid="round-time">{formatRemainingTime(remainingMs)}</dd>
          </div>
          <div>
            <dt>Your score</dt>
            <dd data-testid="player-score">
              {score === undefined ? '—' : `${score.toLocaleString('en-US')} pts`}
            </dd>
          </div>
          {roundPoints !== undefined && (
            <div className="drawing-board-stat--round-points">
              <dt>This round</dt>
              <dd data-testid="round-points">{roundPoints.toLocaleString('en-US')} pts</dd>
            </div>
          )}
          <div>
            <dt>Recognized</dt>
            <dd data-testid="player-progress">
              {players.filter(player => player.solved).length} / {players.length} recognized
            </dd>
          </div>
        </dl>
      </section>
      <section className="drawing-board-guesses" aria-label="AI guesses">
        <div>
          <h2>AI guess</h2>
          <div className="drawing-current-guess" role="status" aria-live="polite">
            <strong data-testid="current-guess">{currentGuess?.label ?? '—'}</strong>
            <span data-testid="guess-confidence">
              {currentGuess
                ? `${Math.round(currentGuess.confidence * 100)}% confidence · Tick ${currentGuess.tick}`
                : 'Waiting for the first guess'}
            </span>
          </div>
        </div>
        {visibleGuesses.length > 0 && (
          <ol className="drawing-guess-history" data-testid="guess-history" aria-label="Recent AI guesses">
            {visibleGuesses.map((guess, index) => (
              <li key={`${guess.tick}-${index}`}>
                <span>{guess.label}</span>
                <span>{Math.round(guess.confidence * 100)}%</span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <Surface
        ref={attachDrawing}
        disabled={inputLocked}
        roundId={roundId}
        onInkChange={onInkChange}
      />
      <footer className="drawing-board-actions">
        <button type="button" disabled={inputLocked} onClick={() => pen.current?.clear()}>
          Clear
        </button>
        {showExit && (
          <button type="button" disabled={inputLocked} onClick={onExit}>
            Change word
          </button>
        )}
      </footer>
      {players.length > 0 && (
        <ul className="drawing-player-list" aria-label="Players">
          {players.map(player => (
            <li key={player.id}>
              <strong>{player.name}</strong>
              <span>{player.connected ? 'Connected' : 'Reconnecting'}</span>
              <span>
                {player.eliminated
                  ? 'Spectating'
                  : player.solved
                    ? `Recognized · +${player.roundPoints}`
                    : 'Drawing'}
              </span>
              <span>{player.score.toLocaleString('en-US')} pts</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
