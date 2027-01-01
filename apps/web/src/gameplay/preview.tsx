import { createRoot } from 'react-dom/client'
import { useRef, useState } from 'react'
import type { Drawing, Choice } from '../../../../packages/shared/game.ts'
import type { PublicPlayerState } from '../../../../packages/shared/state.ts'
import { Board } from './Board.tsx'
import { categories } from '../../../../packages/shared/game.ts'
import type { BoardGuess, BoardRoundStatus } from './presentation.ts'
import '../components/theme.css'
import './preview.css'

const choice: Choice = { id: categories.indexOf('bicycle'), label: 'bicycle' }

const initialPlayers: PublicPlayerState[] = [
  {
    id: 'medhansh',
    name: 'Medhansh',
    score: 1250,
    connected: true,
    ready: true,
    modelReady: true,
    wordSelected: true,
    solved: false,
    solvedTick: null,
    roundPoints: 0,
    eliminated: false,
    eliminatedRound: null,
    solvedCount: 2,
  },
  {
    id: 'maya',
    name: 'Maya',
    score: 850,
    connected: true,
    ready: true,
    modelReady: true,
    wordSelected: true,
    solved: true,
    solvedTick: 54,
    roundPoints: 320,
    eliminated: false,
    eliminatedRound: null,
    solvedCount: 3,
  },
  {
    id: 'river',
    name: 'River',
    score: 400,
    connected: true,
    ready: true,
    modelReady: true,
    wordSelected: true,
    solved: false,
    solvedTick: null,
    roundPoints: 0,
    eliminated: false,
    eliminatedRound: null,
    solvedCount: 1,
  },
]

function GameplayPreview() {
  const drawingRef = useRef<Drawing>(null)
  const [roundId, setRoundId] = useState(3)
  const [remainingMs, setRemainingMs] = useState<number | null>(14_200)
  const [currentGuess, setCurrentGuess] = useState<BoardGuess | null>(null)
  const [guesses, setGuesses] = useState<BoardGuess[]>([])
  const [players, setPlayers] = useState(initialPlayers)
  const [score, setScore] = useState(1250)
  const [roundPoints, setRoundPoints] = useState(0)
  const [status, setStatus] = useState<BoardRoundStatus>('drawing')
  const [snapshotInfo, setSnapshotInfo] = useState('Draw first, then inspect the exported pixels.')
  const [inkRevision, setInkRevision] = useState(0)

  function appendGuess(guess: BoardGuess) {
    setCurrentGuess(guess)
    setGuesses(previous => [...previous, guess])
  }

  function repeatGuess() {
    if (currentGuess) setGuesses(previous => [...previous, currentGuess])
  }

  function simulateNewRound() {
    setRoundId(previous => previous + 1)
    setRemainingMs(60_000)
    setCurrentGuess(null)
    setGuesses([])
    setRoundPoints(0)
    setPlayers(previous => previous.map(player => ({ ...player, solved: false, roundPoints: 0 })))
    setStatus('drawing')
    setSnapshotInfo('Draw first, then inspect the exported pixels.')
  }

  function toggleConnection() {
    setPlayers(previous =>
      previous.map((player, index) =>
        index === 0 ? { ...player, connected: !player.connected } : player,
      ),
    )
  }

  function inspectSnapshot() {
    const drawing = drawingRef.current
    if (!drawing) return
    const snapshot = drawing.snapshot()
    let inkPixels = 0
    let firstInkAlpha = -1
    for (let index = 3; index < snapshot.data.length; index += 4) {
      if (snapshot.data[index] > 0) {
        inkPixels += 1
        if (firstInkAlpha === -1) firstInkAlpha = index
      }
    }
    const alpha = firstInkAlpha === -1 ? 0 : snapshot.data[firstInkAlpha]
    if (firstInkAlpha !== -1) snapshot.data[firstInkAlpha] = 0
    const freshSnapshot = drawing.snapshot()
    const independent = firstInkAlpha === -1 || freshSnapshot.data[firstInkAlpha] === alpha
    setSnapshotInfo(
      `${snapshot.width} × ${snapshot.height} · ${inkPixels} ink pixels · ${
        independent ? 'independent' : 'shared'
      } snapshot`,
    )
  }

  return (
    <main className="gameplay-preview">
      <header className="gameplay-preview-heading">
        <div>
          <strong>Gameplay interface preview</strong>
          <p>Offline sample values only. The live game supplies its own timer, guesses and scores.</p>
        </div>
        <output data-testid="ink-revision">Drawing updates: {inkRevision}</output>
      </header>

      <Board
        choice={choice}
        onExit={() => undefined}
        drawingRef={drawingRef}
        onInkChange={() => setInkRevision(previous => previous + 1)}
        roundId={roundId}
        remainingMs={remainingMs}
        currentGuess={currentGuess}
        guesses={guesses}
        players={players}
        score={score}
        roundPoints={roundPoints}
        status={status}
        showExit={false}
      />

      <section className="gameplay-preview-controls" aria-label="Preview controls">
        <h2>Try gameplay states</h2>
        <div className="gameplay-preview-buttons">
          <button type="button" onClick={() => setStatus('waiting')}>Wait for players</button>
          <button type="button" onClick={() => setStatus('drawing')}>Start drawing</button>
          <button type="button" onClick={() => setStatus('finished')}>Finish round</button>
          <button type="button" onClick={toggleConnection}>Simulate reconnect</button>
          <button
            type="button"
            onClick={() => appendGuess({ label: 'bicycle', confidence: 0.84, tick: 44 })}
          >
            Simulate AI guess
          </button>
          <button type="button" onClick={repeatGuess}>Repeat same AI guess</button>
          <button
            type="button"
            onClick={() => appendGuess({ label: 'cat', confidence: 0.79, tick: 48 })}
          >
            Simulate different AI guess
          </button>
          <button type="button" onClick={simulateNewRound}>Start next round</button>
          <button type="button" onClick={inspectSnapshot}>Inspect snapshot</button>
          <button type="button" onClick={() => setRemainingMs(0)}>Expire timer</button>
          <button type="button" onClick={() => setScore(previous => previous + 100)}>Add sample score</button>
          <button type="button" onClick={() => setRoundPoints(previous => previous + 100)}>
            Add round points
          </button>
        </div>
        <output data-testid="snapshot-info" aria-live="polite">{snapshotInfo}</output>
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<GameplayPreview />)
