import { useRef, useState } from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import { MAX_PLAYERS, MIN_PLAYERS } from '../../../../packages/shared/state.ts'
import { Surface } from '../canvas/Surface.tsx'
import {
  RoomProvider,
  useDrawingInference,
  useGameState,
  useLeaderboard,
  useRoom,
  useRoundTimer,
  useWordSelection,
} from '../networking/index.ts'
import './classic-dev.css'

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function ClassicMatchInner() {
  const drawingRef = useRef<Drawing>(null)
  const roomApi = useRoom()
  const game = useGameState()
  const timer = useRoundTimer()
  const selection = useWordSelection()
  const board = useLeaderboard()
  const inference = useDrawingInference({ drawingRef })

  const [name, setName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [roundDurationSec, setRoundDurationSec] = useState(60)
  const [roundCount, setRoundCount] = useState(3)
  const [localError, setLocalError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [playersExpanded, setPlayersExpanded] = useState<boolean | null>(null)

  const displayError = localError ?? roomApi.lastError?.message ?? null

  async function handleCreate() {
    const trimmed = name.trim()
    if (!trimmed) {
      setLocalError('Enter your name first')
      return
    }
    setLocalError(null)
    setBusy(true)
    try {
      await roomApi.createRoom(trimmed, { roundDurationSec, roundCount })
    } finally {
      setBusy(false)
    }
  }

  async function handleJoin() {
    const trimmedName = name.trim()
    const trimmedCode = joinCode.trim().toUpperCase()
    if (!trimmedName) {
      setLocalError('Enter your name first')
      return
    }
    if (!trimmedCode) {
      setLocalError('Enter a room code')
      return
    }
    setLocalError(null)
    setBusy(true)
    try {
      await roomApi.joinRoom(trimmedCode, trimmedName)
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const connectedPlayers = roomApi.players.filter(p => p.connected)
  const modelReadyCount = connectedPlayers.filter(p => p.modelReady).length
  const readyCount = connectedPlayers.filter(p => p.ready).length
  const pickedCount = connectedPlayers.filter(p => p.wordSelected).length
  const solvedCount = roomApi.players.filter(p => p.solved).length
  const showDrawingPlayers = playersExpanded ?? roomApi.players.length <= 8
  const allModelsReady = connectedPlayers.length > 0 && modelReadyCount === connectedPlayers.length
  const allReady = connectedPlayers.length > 0 && readyCount === connectedPlayers.length
  const canStart =
    roomApi.isHost &&
    connectedPlayers.length >= MIN_PLAYERS &&
    allModelsReady &&
    allReady

  let startDisabledReason: string | null = null
  if (connectedPlayers.length < MIN_PLAYERS) {
    startDisabledReason = `Need at least ${MIN_PLAYERS} players to start`
  } else if (!allModelsReady) {
    startDisabledReason = 'Waiting for all players to load DoodleNet'
  } else if (!allReady) {
    startDisabledReason = 'Waiting for all players to mark ready'
  }

  const modelPillClass =
    inference.status === 'ready'
      ? 'cm-pill cm-pill--ok'
      : inference.status === 'error'
        ? 'cm-pill cm-pill--err'
        : 'cm-pill cm-pill--warn'

  const connPillClass =
    roomApi.connection === 'connected'
      ? 'cm-pill cm-pill--ok'
      : roomApi.connection === 'disconnected'
        ? 'cm-pill'
        : 'cm-pill cm-pill--warn'

  return (
    <div className="cm-page">
      <header className="cm-topbar">
        <div className="cm-brand">
          <strong>Lbbirks.io</strong>
          <small>Classic Dev (/preview/play)</small>
        </div>
        <div className="cm-badges">
          <span className={connPillClass} data-testid="connection-status">
            Socket: {roomApi.connection}
          </span>
          <span className={modelPillClass} data-testid="model-status">
            Model: {inference.status}
            {inference.backend ? ` (${inference.backend})` : ''}
          </span>
          {roomApi.clock.synced && roomApi.clock.rttMs !== null && (
            <span className="cm-pill" data-testid="clock-rtt">
              RTT {Math.round(roomApi.clock.rttMs)}ms
            </span>
          )}
          {inference.status === 'error' && (
            <button
              type="button"
              className="cm-btn-compact"
              onClick={() => void inference.retry()}
            >
              Retry model
            </button>
          )}
        </div>
      </header>

      {displayError && (
        <div className="cm-error" role="alert" data-testid="error-banner">
          {displayError}
        </div>
      )}

      {!roomApi.room && (
        <section className="cm-card" aria-label="Create or join room">
          <div className="cm-field">
            <label htmlFor="cm-player-name">Player name</label>
            <input
              id="cm-player-name"
              aria-label="Player name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Your name"
              maxLength={24}
            />
          </div>

          <div className="cm-grid-2">
            <div className="cm-card">
              <h2>Create room</h2>
              <div className="cm-row">
                <div className="cm-field">
                  <label htmlFor="cm-duration">Round seconds</label>
                  <input
                    id="cm-duration"
                    aria-label="Round duration seconds"
                    type="number"
                    min={15}
                    max={180}
                    value={roundDurationSec}
                    onChange={e => setRoundDurationSec(Number(e.target.value) || 60)}
                  />
                </div>
                <div className="cm-field">
                  <label htmlFor="cm-rounds">Rounds</label>
                  <input
                    id="cm-rounds"
                    aria-label="Round count"
                    type="number"
                    min={1}
                    max={20}
                    value={roundCount}
                    onChange={e => setRoundCount(Number(e.target.value) || 1)}
                  />
                </div>
              </div>
              <button type="button" disabled={busy} onClick={() => void handleCreate()}>
                Create room
              </button>
            </div>

            <div className="cm-card">
              <h2>Join room</h2>
              <div className="cm-field">
                <label htmlFor="cm-join-code">Room code</label>
                <input
                  id="cm-join-code"
                  aria-label="Room code"
                  value={joinCode}
                  onChange={e => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="6-character code"
                  maxLength={8}
                />
              </div>
              <button type="button" disabled={busy} onClick={() => void handleJoin()}>
                Join room
              </button>
            </div>
          </div>

          {roomApi.storedSession && (
            <button
              type="button"
              className="cm-btn-secondary"
              disabled={busy}
              onClick={() => void roomApi.reconnect()}
            >
              Reconnect to {roomApi.storedSession.code}
            </button>
          )}
        </section>
      )}

      {roomApi.room && game.phase === 'LOBBY' && (
        <section className="cm-card" aria-label="Lobby">
          <div className="cm-code-box">
            <div>
              <small>Room code</small>
              <div className="cm-code" data-testid="room-code">
                {roomApi.code}
              </div>
            </div>
            <button
              type="button"
              className="cm-btn-secondary cm-btn-compact"
              onClick={() => roomApi.code && void handleCopyCode(roomApi.code)}
            >
              {copied ? 'Copied' : 'Copy code'}
            </button>
          </div>

          <div className="cm-summary-bar" data-testid="lobby-summary">
            <strong>
              Players ({roomApi.players.length} / {MAX_PLAYERS})
            </strong>
            <span className="cm-badges">
              <span className={allModelsReady ? 'cm-pill cm-pill--ok' : 'cm-pill cm-pill--warn'}>
                Models {modelReadyCount}/{connectedPlayers.length}
              </span>
              <span className={allReady ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                Ready {readyCount}/{connectedPlayers.length}
              </span>
              <span className="cm-pill">
                {roomApi.room.settings.roundCount}r · {roomApi.room.settings.roundDurationSec}s
              </span>
            </span>
          </div>

          <ul className="cm-roster-grid" data-testid="lobby-players">
            {roomApi.players.map(p => (
              <li
                className={`cm-roster-card${p.id === roomApi.playerId ? ' cm-row-you' : ''}`}
                key={p.id}
              >
                <span className="cm-player-name" title={p.name}>
                  <strong>{p.name}</strong>
                  {p.id === roomApi.hostId ? ' (Host)' : ''}
                  {p.id === roomApi.playerId ? ' (You)' : ''}
                </span>
                <span className="cm-badges">
                  <span className={p.modelReady ? 'cm-pill cm-pill--ok' : 'cm-pill cm-pill--warn'}>
                    {p.modelReady ? 'Model' : 'Loading'}
                  </span>
                  <span className={p.ready ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                    {p.ready ? 'Ready' : 'Waiting'}
                  </span>
                </span>
              </li>
            ))}
          </ul>

          <div className="cm-row">
            <button
              type="button"
              className="cm-btn-secondary"
              onClick={() => void roomApi.setReady(!(roomApi.myPlayer?.ready ?? true))}
            >
              {roomApi.myPlayer?.ready ? 'Mark not ready' : 'Mark ready'}
            </button>
            {roomApi.isHost && (
              <button
                type="button"
                disabled={!canStart}
                onClick={() => void roomApi.startMatch()}
              >
                Start match
              </button>
            )}
            <button
              type="button"
              className="cm-btn-secondary"
              onClick={() => void roomApi.leaveRoom()}
            >
              Leave room
            </button>
          </div>

          {roomApi.isHost && startDisabledReason && (
            <p data-testid="start-disabled-reason">{startDisabledReason}</p>
          )}
        </section>
      )}

      {roomApi.room && game.phase === 'WORD_SELECTION' && (
        <section className="cm-card" aria-label="Word selection">
          <div className="cm-hud">
            <span>
              Round {game.round} / {game.totalRounds}
            </span>
            <strong data-testid="selection-timer">{selection.remainingSec}s</strong>
          </div>

          {!selection.hasSelected && selection.offers ? (
            <>
              <h1>Pick your secret word</h1>
              <div className="cm-row" data-testid="word-offers">
                {selection.offers.map(choice => (
                  <button
                    key={choice.id}
                    type="button"
                    data-testid="word-offer"
                    onClick={() => void selection.selectWord(choice.id)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="cm-notice" data-testid="word-locked">
              Locked in: <strong>{selection.selectedWord?.label ?? '…'}</strong> — waiting for other
              players
            </div>
          )}

          <div className="cm-summary-bar">
            <strong>
              Picked: {pickedCount} / {connectedPlayers.length}
            </strong>
          </div>

          <ul className="cm-roster-grid">
            {roomApi.players.map(p => (
              <li
                className={`cm-roster-card${p.id === roomApi.playerId ? ' cm-row-you' : ''}`}
                key={p.id}
              >
                <span className="cm-player-name" title={p.name}>
                  {p.name}
                  {p.id === roomApi.playerId ? ' (You)' : ''}
                </span>
                <span className={p.wordSelected ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                  {p.wordSelected ? 'Picked' : 'Choosing…'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {roomApi.room && game.phase === 'COUNTDOWN' && (
        <section className="cm-card" aria-label="Countdown">
          <h1>Get ready to draw!</h1>
          <div className="cm-notice" data-testid="countdown-banner">
            Starting in {timer.phaseRemainingSec}s · Secret word:{' '}
            <strong>{selection.selectedWord?.label ?? '…'}</strong>
          </div>
        </section>
      )}

      {roomApi.room && game.phase === 'DRAWING' && (
        <section className="cm-card" aria-label="Drawing round">
          <div className="cm-hud">
            <span className="cm-target" data-testid="secret-target">
              Draw: {selection.selectedWord?.label ?? '…'}
            </span>
            <span>
              Round {game.round}/{game.totalRounds}
            </span>
            <span data-testid="drawing-tick">
              Tick {timer.currentTick}/{timer.totalTicks}
            </span>
            <strong data-testid="drawing-timer">{timer.phaseRemainingSec}s</strong>
          </div>

          {game.solved && (
            <div className="cm-notice" data-testid="solved-banner">
              Recognized at tick {game.solvedTick}! +{game.roundPoints} pts
            </div>
          )}

          <div className="cm-board-layout">
            <div className="cm-canvas-col">
              <Surface ref={drawingRef} />
              <div className="cm-row" style={{ width: '100%' }}>
                <button
                  type="button"
                  className="cm-btn-secondary"
                  disabled={game.solved}
                  onClick={inference.clearCanvas}
                >
                  Clear
                </button>
              </div>
            </div>

            <aside className="cm-telemetry" aria-label="Live AI telemetry">
              <div className="cm-kv">
                <div className="cm-kv-cell">
                  <span>Current guess</span>
                  <strong data-testid="live-guess">
                    {inference.displayedGuess
                      ? `${inference.displayedGuess.label} (${pct(inference.displayedGuess.confidence)})`
                      : inference.isBlank
                        ? 'Canvas blank'
                        : 'Thinking…'}
                  </strong>
                </div>
                <div className="cm-kv-cell">
                  <span>Threshold</span>
                  <strong data-testid="live-threshold">
                    {Math.round(timer.threshold * 100)}%
                  </strong>
                </div>
                <div className="cm-kv-cell">
                  <span>Latency</span>
                  <strong data-testid="live-latency">
                    {inference.latencyMs !== null ? `${inference.latencyMs.toFixed(1)} ms` : '—'}
                  </strong>
                </div>
                <div className="cm-kv-cell">
                  <span>Tensors</span>
                  <strong data-testid="live-tensors">{inference.tensorCount}</strong>
                </div>
              </div>

              <div>
                <strong>Top 5 predictions</strong>
                <ul className="cm-bar-list" data-testid="top5-list">
                  {inference.top5.length === 0 ? (
                    <li>No ink yet</li>
                  ) : (
                    inference.top5.map(item => (
                      <li className="cm-bar-row" key={item.id}>
                        <span>{item.label}</span>
                        <span>{pct(item.confidence)}</span>
                        <div className="cm-bar-track">
                          <div
                            className="cm-bar-fill"
                            style={{ width: `${Math.min(100, item.confidence * 100)}%` }}
                          />
                        </div>
                      </li>
                    ))
                  )}
                </ul>
              </div>

              <div className="cm-players-drawer">
                <button
                  type="button"
                  className="cm-players-toggle"
                  aria-expanded={showDrawingPlayers}
                  data-testid="drawing-solved-summary"
                  onClick={() => setPlayersExpanded(!showDrawingPlayers)}
                >
                  <strong>
                    Solved: {solvedCount} / {roomApi.players.length}
                  </strong>
                  <span className="cm-pill">
                    {showDrawingPlayers ? 'Hide' : `Show ${roomApi.players.length}`}
                  </span>
                </button>
                {showDrawingPlayers && (
                  <ul className="cm-chip-grid" data-testid="drawing-players">
                    {roomApi.players.map(p => (
                      <li
                        className={`cm-player-chip${p.solved ? ' cm-player-chip--solved' : ''}${
                          p.id === roomApi.playerId ? ' cm-row-you' : ''
                        }`}
                        key={p.id}
                        title={p.name}
                      >
                        <span className="cm-player-name">
                          {p.name}
                          {p.id === roomApi.playerId ? ' (You)' : ''}
                        </span>
                        <span className={p.solved ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                          {p.solved ? `+${p.roundPoints}` : '…'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          </div>
        </section>
      )}

      {roomApi.room && game.phase === 'ROUND_RESULTS' && board.roundSummary && (
        <section className="cm-card" aria-label="Round results" data-testid="round-results">
          <div className="cm-summary-bar">
            <h1>Round {board.roundSummary.round} Results</h1>
            <span className="cm-pill cm-pill--ok">
              Solved: {board.roundSummary.players.filter(p => p.solved).length} /{' '}
              {board.roundSummary.players.length}
            </span>
          </div>
          <p>
            {board.roundSummary.endedReason === 'all_solved'
              ? 'Everyone solved their drawing!'
              : 'Time expired!'}{' '}
            · Continuing in {timer.phaseRemainingSec}s
          </p>
          <ul className="cm-list cm-scroll-list">
            {board.roundSummary.players.map(entry => {
              const isYou = entry.playerId === roomApi.playerId
              return (
                <li
                  className={`cm-list-item${isYou ? ' cm-row-you' : ''}`}
                  key={entry.playerId}
                >
                  <span className="cm-player-name">
                    <strong>{entry.name}</strong>
                    {isYou ? ' (You)' : ''} — {entry.target?.label ?? '—'}
                  </span>
                  <span className="cm-badges">
                    <span className={entry.solved ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                      {entry.solved ? `Tick ${entry.solvedTick} (+${entry.roundPoints})` : 'Missed (+0)'}
                    </span>
                    <span className="cm-pill">Total: {entry.totalScore}</span>
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {roomApi.room && game.phase === 'GAME_RESULTS' && (
        <section className="cm-card" aria-label="Final results" data-testid="game-results">
          <div className="cm-summary-bar">
            <h1>Final Leaderboard</h1>
            {board.myEntry && (
              <span className="cm-pill cm-pill--ok" data-testid="my-final-rank">
                You: #{board.myEntry.rank} / {board.leaderboard.length} ({board.myEntry.score} pts)
              </span>
            )}
          </div>
          {board.winners.length > 0 && (
            <div className="cm-notice">
              Winner{board.winners.length > 1 ? 's' : ''}:{' '}
              {board.winners.map(w => w.name).join(', ')} ({board.winners[0].score} pts)
            </div>
          )}

          <ul className="cm-list cm-scroll-list" data-testid="leaderboard-list">
            {board.leaderboard.map(entry => {
              const isYou = entry.id === roomApi.playerId
              return (
                <li
                  className={`cm-list-item${isYou ? ' cm-row-you' : ''}`}
                  key={entry.id}
                >
                  <span className="cm-player-name">
                    <strong>#{entry.rank}</strong> {entry.name}
                    {isYou ? ' (You)' : ''}
                  </span>
                  <strong>{entry.score} pts</strong>
                </li>
              )
            })}
          </ul>

          <div className="cm-row">
            {roomApi.isHost && (
              <button type="button" onClick={() => void roomApi.rematch()}>
                Rematch
              </button>
            )}
            <button
              type="button"
              className="cm-btn-secondary"
              onClick={() => void roomApi.leaveRoom()}
            >
              Leave room
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

export function ClassicMatchDev() {
  return (
    <RoomProvider>
      <ClassicMatchInner />
    </RoomProvider>
  )
}
