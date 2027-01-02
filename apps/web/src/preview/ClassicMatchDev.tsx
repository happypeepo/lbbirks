import { useRef, useState } from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import {
  GAME_MODES,
  GAME_MODE_LABELS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  modeRequiresAi,
  type GameMode,
} from '../../../../packages/shared/state.ts'
import { AiGuessChat } from '../ai/index.ts'
import { Sketch } from '../canvas/Sketch.tsx'
import { Surface } from '../canvas/Surface.tsx'
import {
  RoomProvider,
  useDrawingInference,
  useGameState,
  useLeaderboard,
  useRoom,
  useRoundTimer,
  useShareDrawing,
  useSkribbl,
  useWordSelection,
} from '../networking/index.ts'
import { SkribblChat, WordBlanks } from '../play/SkribblParts.tsx'
import { useOneStroke } from '../play/useOneStroke.ts'
import './classic-dev.css'

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function ClassicMatchInner() {
  const drawingRef = useRef<Drawing>(null)
  const roomApi = useRoom()
  const game = useGameState()
  const skribbl = useSkribbl()
  const timer = useRoundTimer()
  const selection = useWordSelection()
  const board = useLeaderboard()
  const isSkribbl = game.mode === 'skribbl'
  const needsAi = !roomApi.room || modeRequiresAi(roomApi.mode)
  const inference = useDrawingInference({ drawingRef, enabled: needsAi })
  useShareDrawing(drawingRef)

  const [name, setName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [mode, setMode] = useState<GameMode>('classic')
  const [roundDurationSec, setRoundDurationSec] = useState(60)
  const [roundCount, setRoundCount] = useState(3)
  const [localError, setLocalError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [playersExpanded, setPlayersExpanded] = useState<boolean | null>(null)
  const stroke = useOneStroke(
    game.mode === 'one_stroke' && !game.solved && !game.eliminated,
    `${game.phase}:${game.round}:${game.mode}`
  )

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
      await roomApi.createRoom(trimmed, { mode, roundDurationSec, roundCount })
    } finally {
      setBusy(false)
    }
  }

  function handleClear() {
    inference.clearCanvas()
    stroke.reset()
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
    (!needsAi || allModelsReady) &&
    allReady

  let startDisabledReason: string | null = null
  if (connectedPlayers.length < MIN_PLAYERS) {
    startDisabledReason = `Need at least ${MIN_PLAYERS} players to start`
  } else if (needsAi && !allModelsReady) {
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
              <div className="cm-field">
                <label htmlFor="cm-mode">Game mode</label>
                <select
                  id="cm-mode"
                  aria-label="Game mode"
                  value={mode}
                  onChange={e => setMode(e.target.value as GameMode)}
                >
                  {GAME_MODES.map(m => (
                    <option key={m} value={m}>
                      {GAME_MODE_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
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
              <span className="cm-pill" data-testid="lobby-mode-pill">
                Mode: {GAME_MODE_LABELS[roomApi.mode]}
              </span>
              <span className={needsAi ? (allModelsReady ? 'cm-pill cm-pill--ok' : 'cm-pill cm-pill--warn') : 'cm-pill cm-pill--ok'}>
                {needsAi ? `Models ${modelReadyCount}/${connectedPlayers.length}` : 'No AI needed'}
              </span>
              <span className={allReady ? 'cm-pill cm-pill--ok' : 'cm-pill'}>
                Ready {readyCount}/{connectedPlayers.length}
              </span>
              <span className="cm-pill">
                {roomApi.mode === 'time_attack'
                  ? `Sprint · ${roomApi.room.settings.roundDurationSec}s`
                  : `${roomApi.room.settings.roundCount}r · ${roomApi.room.settings.roundDurationSec}s`}
              </span>
            </span>
          </div>

          {roomApi.isHost && (
            <div className="cm-mode-row">
              <label htmlFor="cm-lobby-mode">Mode</label>
              <select
                id="cm-lobby-mode"
                aria-label="Lobby game mode"
                value={roomApi.mode}
                onChange={e => void roomApi.updateSettings({ mode: e.target.value as GameMode })}
              >
                {GAME_MODES.map(m => (
                  <option key={m} value={m}>
                    {GAME_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
          )}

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
                  {needsAi && (
                    <span className={p.modelReady ? 'cm-pill cm-pill--ok' : 'cm-pill cm-pill--warn'}>
                      {p.modelReady ? 'Model' : 'Loading'}
                    </span>
                  )}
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
              {GAME_MODE_LABELS[game.mode]} · Round {game.round} / {game.totalRounds}
            </span>
            {game.mode === 'battle_royale' && (
              <span className="cm-pill cm-pill--ok" data-testid="alive-count">
                Alive: {game.aliveCount} / {roomApi.players.length}
              </span>
            )}
            <strong data-testid="selection-timer">{selection.remainingSec}s</strong>
          </div>

          {game.eliminated ? (
            <div className="cm-spectator" data-testid="spectator-banner">
              Eliminated in Round {game.eliminatedRound} — spectating remaining players
            </div>
          ) : isSkribbl && !skribbl.isDrawer ? (
            <div className="cm-notice" data-testid="skribbl-waiting-drawer">
              <strong>{skribbl.drawer?.name ?? 'Drawer'}</strong> is choosing a word…
            </div>
          ) : !selection.hasSelected && selection.offers ? (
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
              Picked: {pickedCount} / {connectedPlayers.filter(p => !p.eliminated).length}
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
                <span
                  className={
                    p.eliminated
                      ? 'cm-pill cm-pill--err'
                      : p.wordSelected
                        ? 'cm-pill cm-pill--ok'
                        : 'cm-pill'
                  }
                >
                  {p.eliminated ? 'Out' : p.wordSelected ? 'Picked' : 'Choosing…'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {roomApi.room && game.phase === 'COUNTDOWN' && (
        <section className="cm-card" aria-label="Countdown">
          <h1>{game.eliminated ? 'Spectating next round…' : isSkribbl && !skribbl.isDrawer ? 'Get ready to guess!' : 'Get ready to draw!'}</h1>
          <div className="cm-notice" data-testid="countdown-banner">
            {GAME_MODE_LABELS[game.mode]} · Starting in {timer.phaseRemainingSec}s
            {!game.eliminated && (!isSkribbl || skribbl.isDrawer) && (
              <>
                {' '}
                · Secret word: <strong>{game.selectedWord?.label ?? selection.selectedWord?.label ?? '…'}</strong>
              </>
            )}
            {isSkribbl && !skribbl.isDrawer && (
              <>
                {' '}
                · Drawer: <strong>{skribbl.drawer?.name ?? '…'}</strong>
              </>
            )}
          </div>
        </section>
      )}

      {roomApi.room && game.phase === 'DRAWING' && isSkribbl && (
        <section className="cm-card" aria-label="Drawing round">
          <div className="cm-hud">
            {skribbl.isDrawer ? (
              <span className="cm-target" data-testid="secret-target">
                Draw: {game.selectedWord?.label ?? selection.selectedWord?.label ?? '…'}
              </span>
            ) : (
              <WordBlanks
                wordHint={skribbl.skribbl?.wordHint ?? null}
                wordLengths={skribbl.skribbl?.wordLengths ?? null}
                solved={game.solved}
                roundPoints={game.roundPoints}
              />
            )}
            <span className="cm-pill">{GAME_MODE_LABELS[game.mode]}</span>
            <span>
              Round {game.round}/{game.totalRounds} · Turn {skribbl.skribbl?.turn ?? 1}/{skribbl.skribbl?.totalTurns ?? 1}
            </span>
            <strong data-testid="drawing-timer">{timer.phaseRemainingSec}s</strong>
          </div>
          <div className="cm-board-layout">
            <div className="cm-canvas-col">
              {skribbl.isDrawer ? (
                <Surface
                  ref={drawingRef}
                  disabled={false}
                  roundId={`${game.round}:${skribbl.skribbl?.turn ?? 0}:${game.selectedWord?.id ?? ''}`}
                  undoable
                />
              ) : (
                <Sketch strokes={skribbl.liveStrokes} label={`${skribbl.drawer?.name ?? 'Drawer'}’s drawing`} />
              )}
            </div>
            <aside className="cm-telemetry" aria-label="Live Skribbl chat">
              <SkribblChat
                messages={skribbl.chatMessages}
                meId={roomApi.playerId}
                isDrawer={skribbl.isDrawer}
                solved={game.solved}
                roundPoints={game.roundPoints}
                onSend={skribbl.sendChat}
              />
            </aside>
          </div>
        </section>
      )}

      {roomApi.room && game.phase === 'DRAWING' && !isSkribbl && (
        <section className="cm-card" aria-label="Drawing round">
          <div className="cm-hud">
            <span className="cm-target" data-testid="secret-target">
              {game.eliminated
                ? 'Spectating'
                : `Draw: ${game.selectedWord?.label ?? selection.selectedWord?.label ?? '…'}`}
            </span>
            <span className="cm-pill">{GAME_MODE_LABELS[game.mode]}</span>
            {game.mode === 'time_attack' ? (
              <span className="cm-pill cm-pill--ok" data-testid="time-attack-solved">
                Solved: {game.solvedCount}
              </span>
            ) : (
              <span>
                Round {game.round}/{game.totalRounds}
              </span>
            )}
            {game.mode === 'battle_royale' && (
              <span className="cm-pill cm-pill--ok" data-testid="alive-count">
                Alive: {game.aliveCount} / {roomApi.players.length}
              </span>
            )}
            <span data-testid="drawing-tick">
              Tick {timer.currentTick}/{timer.totalTicks}
            </span>
            <strong data-testid="drawing-timer">{timer.phaseRemainingSec}s</strong>
          </div>

          {game.eliminated && (
            <div className="cm-spectator" data-testid="spectator-banner">
              Eliminated in Round {game.eliminatedRound} — spectating remaining players
            </div>
          )}

          {game.mode !== 'time_attack' && game.solved && (
            <div className="cm-notice" data-testid="solved-banner">
              Recognized at tick {game.solvedTick}! +{game.roundPoints} pts
            </div>
          )}

          <div className="cm-board-layout">
            <div className="cm-canvas-col">
              <div className="cm-surface-wrap" {...stroke.handlers}>
                <Surface
                  ref={drawingRef}
                  disabled={game.eliminated}
                  locked={stroke.locked}
                  roundId={`${game.round}:${game.selectedWord?.id}`}
                  undoable={game.mode !== 'one_stroke'}
                  onClear={handleClear}
                />
                {game.eliminated && (
                  <div className="cm-stroke-lock">
                    <span>Spectating — canvas locked</span>
                  </div>
                )}
                {stroke.locked && (
                  <div className="cm-stroke-lock" data-testid="one-stroke-locked">
                    <span>One Stroke locked — hit Clear to retry</span>
                  </div>
                )}
              </div>
              {game.mode === 'time_attack' && !game.eliminated && (
                <button
                  type="button"
                  data-testid="skip-word-btn"
                  onClick={() => void roomApi.skipWord(game.round)}
                >
                  Skip Word
                </button>
              )}
            </div>

            <aside className="cm-telemetry" aria-label="Live AI telemetry">
              <AiGuessChat
                entries={inference.chatLog}
                title="AI Guess Chat"
                status={
                  game.eliminated
                    ? 'Spectating'
                    : inference.status === 'ready'
                      ? `Tick ${timer.currentTick} · ≥${Math.round(timer.threshold * 100)}%`
                      : inference.status
                }
                emptyHint="Start drawing — AI guesses every 500 ms"
                className="cm-ai-chat"
              />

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
                    {game.mode === 'time_attack'
                      ? `Room score leader: ${board.leaderboard[0]?.score ?? 0} pts`
                      : `Solved: ${solvedCount} / ${
                          game.mode === 'battle_royale' ? game.aliveCount : roomApi.players.length
                        }`}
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
                        <span
                          className={
                            p.eliminated
                              ? 'cm-pill cm-pill--err'
                              : p.solved || p.solvedCount > 0
                                ? 'cm-pill cm-pill--ok'
                                : 'cm-pill'
                          }
                        >
                          {p.eliminated
                            ? 'Out'
                            : game.mode === 'time_attack'
                              ? `${p.solvedCount}✓`
                              : p.solved
                                ? `+${p.roundPoints}`
                                : '…'}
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
            <span className="cm-badges">
              {game.mode === 'battle_royale' && (
                <span className="cm-pill cm-pill--ok">
                  Alive: {game.aliveCount} / {roomApi.players.length}
                </span>
              )}
              <span className="cm-pill cm-pill--ok">
                Solved: {board.roundSummary.players.filter(p => p.solved).length} /{' '}
                {board.roundSummary.players.length}
              </span>
            </span>
          </div>
          <p>
            {isSkribbl && board.roundSummary.word ? (
              <>
                The word was <strong>{board.roundSummary.word.label}</strong> ·{' '}
              </>
            ) : null}
            {board.roundSummary.endedReason === 'all_solved'
              ? 'Everyone solved their drawing!'
              : board.roundSummary.endedReason === 'drawer_left'
                ? 'Drawer left the turn.'
                : 'Time expired!'}{' '}
            · Continuing in {timer.phaseRemainingSec}s
            {isSkribbl && skribbl.nextDrawer ? ` · Next drawer: ${skribbl.nextDrawer.name}` : ''}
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
                    {entry.eliminated && <span className="cm-pill cm-pill--err">Eliminated</span>}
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
            <h1>Final Leaderboard ({GAME_MODE_LABELS[game.mode]})</h1>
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
                  <span className="cm-badges">
                    {game.mode === 'battle_royale' && (
                      <span className={entry.eliminated ? 'cm-pill cm-pill--err' : 'cm-pill cm-pill--ok'}>
                        {entry.eliminated ? `Out R${entry.eliminatedRound}` : 'Survivor'}
                      </span>
                    )}
                    {game.mode === 'time_attack' && entry.solvedCount !== undefined && (
                      <span className="cm-pill">{entry.solvedCount} solved</span>
                    )}
                    <strong>{entry.score} pts</strong>
                  </span>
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
