import { useEffect, useRef, useState } from 'react'
import { roundTicks, tickMs, type Choice, type Drawing } from '../../../../packages/shared/game.ts'
import {
  GAME_MODES,
  GAME_MODE_LABELS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  modeRequiresAi,
  type GameMode,
  type MatchSettings,
} from '../../../../packages/shared/state.ts'
import type { AckResult } from '../../../../packages/shared/protocol.ts'
import { AiGuessChat } from '../ai/index.ts'
import { Sketch } from '../canvas/Sketch.tsx'
import { Surface } from '../canvas/Surface.tsx'
import {
  useDrawingInference,
  useGameState,
  useLeaderboard,
  useRoom,
  useRoundDrawings,
  useRoundTimer,
  useShareDrawing,
  useSkribbl,
  useWordSelection,
} from '../networking/index.ts'
import { Critter, Icon, Logo, palette, type Look } from '../split/Art.tsx'
import { AvatarPicker, clickSound, Countdown } from '../split/Controls.tsx'
import { playMusic } from '../split/music.ts'
import { Gallery } from './Gallery.tsx'
import { deal, saveSketch, type Practice } from './practice.ts'
import { SkribblChat, SkribblWordBar } from './SkribblParts.tsx'
import { useOneStroke } from './useOneStroke.ts'
import { Watch } from './Watch.tsx'

const MODE_HINTS: Record<GameMode, string> = {
  classic: 'The faster the AI recognizes your drawing, the more you score.',
  time_attack: 'One round. Draw as many words as you can. 100 points each.',
  one_stroke: 'Lift your finger and the drawing locks. Clear to try again.',
  battle_royale: 'Miss your word and you are out. Rounds keep getting shorter.',
  skribbl: 'No AI. Take turns drawing while everyone else types guesses. Faster guesses score more.',
}
const SKIP_COOLDOWN_MS = 2_000
const SCREENS = {
  LOBBY: 'room',
  WORD_SELECTION: 'choose',
  COUNTDOWN: 'choose',
  DRAWING: 'draw',
  ROUND_RESULTS: 'result',
  GAME_RESULTS: 'result',
} as const

/** Fallback for existing rooms and clients without an avatar picker. */
function lookFor(name: string): Look {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return [hash % 4, (hash >>> 4) % 3, (hash >>> 8) % palette.length]
}

const points = (value: number) => `${value} ${value === 1 ? 'pt' : 'pts'}`

const MUTED_KEY = 'lbbirks:muted'
function soundWanted() {
  try {
    return localStorage.getItem(MUTED_KEY) === null
  } catch {
    return true
  }
}
function rememberSound(on: boolean) {
  try {
    if (on) localStorage.removeItem(MUTED_KEY)
    else localStorage.setItem(MUTED_KEY, '1')
  } catch { /* Storage is blocked: the choice lasts until the page closes. */ }
}

export function Game() {
  const drawingRef = useRef<Drawing>(null)
  const help = useRef<HTMLDialogElement>(null)
  const room = useRoom()
  const game = useGameState()
  const timer = useRoundTimer()
  const words = useWordSelection()
  const board = useLeaderboard()
  const drawings = useRoundDrawings(drawingRef)
  const ranked = [...(board.roundSummary?.players ?? [])].sort((a, b) => b.roundPoints - a.roundPoints)
  const [look, setLook] = useState<Look>([0, 0, 0])
  const [audio, setAudio] = useState(soundWanted)
  const [focus, setFocus] = useState(false)
  const [practice, setPractice] = useState<Practice | null>(null)
  const solo = !room.room && practice?.screen === 'draw' ? practice : null
  const ai = useDrawingInference({ drawingRef, practiceStartedAt: solo?.startedAt })
  const matched = !!solo && ai.chatLog.some(entry => entry.kind === 'guess' && entry.label === solo.target.label)
  function startPractice(target: Choice) {
    setPractice({ screen: 'draw', target, startedAt: performance.now() })
  }
  function finishPractice() {
    const strokes = drawingRef.current?.strokes()
    if (solo && strokes) setPractice({ screen: 'result', target: solo.target, image: saveSketch(strokes), matched })
  }

  const invited = new URLSearchParams(location.search).get('room')?.trim().toUpperCase() ?? ''
  const [name, setName] = useState('')
  const [code, setCode] = useState(invited)
  const [joining, setJoining] = useState(invited !== '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [skipCooling, setSkipCooling] = useState(false)

  const { skribbl, isDrawer, drawer, nextDrawer, liveStrokes, chatMessages, sendChat } = useSkribbl()
  const artist = drawer?.name ?? 'The artist'
  const canDraw = skribbl ? isDrawer : !game.eliminated && (game.mode === 'time_attack' || !game.solved)
  const watching = game.phase === 'DRAWING' && !skribbl && !canDraw
  useShareDrawing(drawingRef)
  const stroke = useOneStroke(game.mode === 'one_stroke' && canDraw, `${game.phase}:${game.round}`)

  // Return to the match after a refresh, unless this tab just opened an invite to another room.
  useEffect(() => {
    const saved = room.storedSession
    if (!saved || (invited && invited !== saved.code)) return
    void room.reconnect().then(res => {
      if (!res.ok) room.clearError()
    })
  }, [])

  // A stale invite in the address would win over this seat after a refresh.
  useEffect(() => {
    if (room.code) {
      setPractice(null)
      history.replaceState(null, '', '/play/')
    }
  }, [room.code])

  useEffect(() => {
    if (!room.myPlayer) return
    setName(room.myPlayer.name)
    if (room.myPlayer.look) setLook(room.myPlayer.look)
  }, [room.playerId])

  useEffect(() => setError(''), [game.phase])

  useEffect(() => {
    if (!skipCooling) return
    const id = setTimeout(() => setSkipCooling(false), SKIP_COOLDOWN_MS)
    return () => clearTimeout(id)
  }, [skipCooling])

  async function run(action: () => Promise<AckResult<object>>) {
    setBusy(true)
    setError('')
    const res = await action()
    if (!res.ok) setError(res.message)
    setBusy(false)
    return res.ok
  }

  function resetSetup() {
    setError('')
    room.clearError()
    setJoining(false)
    setCode('')
    if (invited) history.replaceState(null, '', location.pathname)
  }

  function enter() {
    const player = name.trim()
    if (!player) return setError('Enter your name first')
    if (!joining) return void run(() => room.createRoom(player, undefined, look))
    if (!code) return setError('Enter a room code')
    void run(() => room.joinRoom(code, player, look))
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(`${location.origin}/play/?room=${room.code}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 1_500)
    } catch {
      setError('Could not copy. Share the room code instead.')
    }
  }

  function leave() {
    const live = game.phase !== 'LOBBY' && game.phase !== 'GAME_RESULTS'
    if (live && !confirm('Leave this match? You cannot rejoin it.')) return
    setJoining(false)
    setCode('')
    void run(() => room.leaveRoom())
  }

  const settings = room.room?.settings
  const needsAi = !settings || modeRequiresAi(settings.mode)
  const change = (next: Partial<MatchSettings>) => void run(() => room.updateSettings(next))
  const online = room.players.filter(p => p.connected)
  const loading = needsAi ? online.filter(p => !p.modelReady).length : 0
  const waitingFor =
    online.length < MIN_PLAYERS
      ? 'Invite at least one more player to start.'
      : loading > 0
        ? `Loading the AI for ${loading} ${loading === 1 ? 'player' : 'players'}…`
        : ''
  const problem = error || room.lastError?.message
  const inRoom = room.room !== null
  const screen = game.phase ? SCREENS[game.phase] : practice?.screen ?? 'home'
  const avatarFor = (id: string, player: string) => room.players.find(p => p.id === id)?.look ?? lookFor(player)
  useEffect(() => (audio ? playMusic() : undefined), [audio])
  const clock = <span className="clock" role="timer">{timer.phaseRemainingSec}s</span>
  const roundLabel = game.mode === 'time_attack' ? 'Time Attack'
    : `Round ${game.round} of ${game.totalRounds}${skribbl ? ` · Turn ${skribbl.turn} of ${skribbl.totalTurns}` : ''}`

  return (
    <div className={`game live ${screen}${focus ? ' focus-mode' : ''}`} onClickCapture={event => {
      if (audio && (event.target as Element).closest('button')) clickSound()
    }}>
      <div className="sky" aria-hidden="true" />
      <nav>
        <button className="round info" aria-label="How to play" onClick={() => help.current?.showModal()}>
          <Icon name="help" />
        </button>
        <button className="round" aria-label={audio ? 'Mute sounds' : 'Enable sounds'}
          aria-pressed={audio} onClick={() => {
            setAudio(!audio)
            rememberSound(!audio)
          }}>
          <Icon name={audio ? 'speaker' : 'mute'} />
        </button>
        <button className="round" aria-label={focus ? 'Exit focus mode' : 'Focus mode'}
          aria-pressed={focus} onClick={() => setFocus(!focus)}>
          <Icon name={focus ? 'close' : 'expand'} />
        </button>
        {solo && <button className="round" aria-label="Exit practice" onClick={() => setPractice(null)}><Icon name="close" /></button>}
        {inRoom && (
          <button className="round" aria-label="Leave room" disabled={busy} onClick={leave}>
            <Icon name="close" />
          </button>
        )}
      </nav>
      <main>
        {screen !== 'draw' && <Logo />}
        {inRoom && room.connection !== 'connected' && (
          <p className="toast" role="status">Connection lost. Reconnecting…</p>
        )}
        {problem && <p className="toast bad" role="alert">{problem}</p>}
        {ai.status === 'error' && (
          <p className="toast bad" role="alert">
            The AI did not load. <button className="link" onClick={() => void ai.retry()}>Try again</button>
          </p>
        )}

        {screen === 'home' && (
          <form className="panel setup" aria-label={joining ? 'Join a room' : 'Customize your player'}
            onSubmit={event => {
              event.preventDefault()
              if (joining) return enter()
              resetSetup()
              setPractice(deal())
            }}>
            <label className="field">
              <Icon name="pencil" />
              <input aria-label="Player name" autoComplete="nickname" maxLength={22} placeholder="Enter your name"
                value={name} onChange={e => setName(e.target.value)} />
            </label>
            <AvatarPicker look={look} setLook={setLook} />
            {joining ? (
              <div className="stack">
                <label className="field">
                  <Icon name="join" />
                  <input aria-label="Room code" autoCapitalize="characters" autoComplete="off" maxLength={6}
                    placeholder="Room code" value={code} onChange={e => setCode(e.target.value.trim().toUpperCase())} />
                </label>
                <button className="key green" disabled={busy}><Icon name="join" />Join room</button>
                <button type="button" className="link" disabled={busy} onClick={resetSetup}>Create a room instead</button>
              </div>
            ) : (
              <>
                <button className="key green play" disabled={busy}><Icon name="play" />Play!</button>
                <div className="row">
                  <button type="button" className="key blue" disabled={busy} onClick={() => enter()}>
                    <Icon name="people" />Create room
                  </button>
                  <button type="button" className="key gold" disabled={busy} aria-label="Join room with a code"
                    onClick={() => { resetSetup(); setJoining(true) }}>
                    <Icon name="join" />Join room
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {!inRoom && practice?.screen === 'choose' && (
          <section className="panel" aria-label="Word selection">
            <div className="row">
              <h1>Pick a word</h1>
              <Countdown seconds={10} onEnd={() => startPractice(practice.choices[Math.floor(Math.random() * 3)])} />
            </div>
            {practice.choices.map((choice, i) => (
              <button className={`key ${['gold', 'blue', 'green'][i]}`} data-testid="word-offer" key={choice.id}
                onClick={() => startPractice(choice)}>{choice.label}</button>
            ))}
            <button className="link" onClick={() => setPractice(null)}>Back</button>
          </section>
        )}
        {!inRoom && practice?.screen === 'result' && (
          <section className="panel" aria-label="Practice result">
            <h1>{name.trim() || 'Doodlebug'} drew {practice.target.label}!</h1>
            <img className="resultArt" src={practice.image} alt="Your sketch" />
            <p>{practice.matched ? 'The AI got it!' : 'You stumped the AI!'}</p>
            <a download={`lbbirks-${practice.target.label}.png`} href={practice.image}>Save drawing</a>
            <div className="row">
              <button className="key" onClick={() => setPractice(null)}>Home</button>
              <button className="key green" onClick={() => setPractice(deal())}>Play again</button>
            </div>
          </section>
        )}

        {game.phase === 'LOBBY' && settings && (
          <section className="panel" aria-label="Lobby">
            <div className="row">
              <div className="code"><small>Room code</small><h1 data-testid="room-code">{room.code}</h1></div>
              <button className="key gold" onClick={() => void copyInvite()}>{copied ? 'Copied!' : 'Copy invite'}</button>
            </div>
            <ul className="people" aria-label={`Players, ${room.players.length} of ${MAX_PLAYERS}`}>
              {room.players.map(p => (
                <li className={p.id === room.playerId ? 'you' : ''} key={p.id}>
                  <Critter look={p.look ?? lookFor(p.name)} />
                  <span className="name">{p.name}{p.id === room.playerId && ' (you)'}</span>
                  <small>{!p.connected ? 'Offline' : needsAi && !p.modelReady ? 'Loading AI…' : p.id === room.hostId ? 'Host' : 'Ready'}</small>
                </li>
              ))}
            </ul>
            {room.isHost ? (
              <div className="options">
                <label>Mode
                  <select value={settings.mode} onChange={e => {
                    const mode = e.target.value as GameMode
                    // Everyone draws once a round, so ten rounds would take hours in a big room.
                    change({ mode, ...(mode === 'skribbl' && { roundCount: 3 }) })
                  }}>
                    {GAME_MODES.map(mode => <option key={mode} value={mode}>{GAME_MODE_LABELS[mode]}</option>)}
                  </select>
                </label>
                {settings.mode !== 'time_attack' && (
                  <label>Rounds
                    <select value={settings.roundCount} onChange={e => change({ roundCount: Number(e.target.value) })}>
                      {[1, 3, 5, 10].map(n => <option key={n}>{n}</option>)}
                    </select>
                  </label>
                )}
                <label>Seconds
                  <select value={settings.roundDurationSec} onChange={e => change({ roundDurationSec: Number(e.target.value) })}>
                    {[15, 30, 60, 90].map(n => <option key={n}>{n}</option>)}
                  </select>
                </label>
              </div>
            ) : (
              <p data-testid="lobby-mode">
                <strong>{GAME_MODE_LABELS[settings.mode]}</strong>
                {settings.mode !== 'time_attack' && ` · ${settings.roundCount} ${settings.roundCount === 1 ? 'round' : 'rounds'}`}
                {` · ${settings.roundDurationSec}s`}
              </p>
            )}
            <p>{MODE_HINTS[settings.mode]}</p>
            {room.isHost ? (
              <>
                <button className="key green" disabled={busy || waitingFor !== ''} onClick={() => void run(room.startMatch)}>
                  Start game
                </button>
                {waitingFor && <p role="status">{waitingFor}</p>}
              </>
            ) : (
              <p role="status">Waiting for the host to start…</p>
            )}
          </section>
        )}

        {game.phase === 'WORD_SELECTION' && (
          <section className="panel" aria-label="Word selection">
            <p>{roundLabel}</p>
            <div className="row">
              <h1>{game.eliminated ? 'You’re out' : skribbl && !isDrawer ? `${artist} is choosing` : words.hasSelected ? 'Locked in!' : 'Pick a word'}</h1>{clock}
            </div>
            {skribbl && !isDrawer ? (
              <div className="skribbl-chooser">
                {drawer && <Critter look={avatarFor(drawer.id, drawer.name)} />}
                <p>Get ready to guess what they draw.</p>
              </div>
            ) : game.eliminated ? (
              <p>{game.aliveCount} players are still in. Stick around for the winner.</p>
            ) : words.hasSelected ? (
              <p>You’re drawing <strong>{words.selectedWord?.label}</strong>. Waiting for the others…</p>
            ) : (
              words.offers?.map((choice, i) => (
                <button
                  className={`key ${['gold', 'blue', 'green'][i]}`}
                  data-testid="word-offer"
                  disabled={busy}
                  key={choice.id}
                  onClick={() => void run(() => words.selectWord(choice.id))}
                >
                  {choice.label}
                </button>
              ))
            )}
          </section>
        )}

        {game.phase === 'COUNTDOWN' && (
          <section className="panel" aria-label="Get ready">
            <p>{game.eliminated ? 'Next round starts in' : canDraw ? 'Get ready to draw' : 'Get ready to guess'}</p>
            {!game.eliminated && <h1>{canDraw ? game.selectedWord?.label : `${artist} is drawing`}</h1>}
            <div className="big" role="timer">{timer.phaseRemainingSec}</div>
          </section>
        )}

        {skribbl && game.phase === 'DRAWING' && (
          <section className={`panel arena ${isDrawer ? 'skribbl-drawer' : 'skribbl-guesser'}`} aria-label="Drawing round">
            <SkribblWordBar
              label={roundLabel}
              isDrawer={isDrawer}
              drawerName={artist}
              word={game.selectedWord?.label ?? null}
              wordHint={skribbl.wordHint}
              wordLengths={skribbl.wordLengths}
              solved={game.solved}
              roundPoints={game.roundPoints}
              solvedCount={room.players.filter(p => p.solved).length}
              guesserCount={online.filter(p => p.id !== skribbl.drawerId).length}
              clock={clock}
            />
            <div className="board">
              {isDrawer
                ? <Surface ref={drawingRef} roundId={`${game.round}:${skribbl.turn}`} />
                : <Sketch strokes={liveStrokes} label={`${artist}’s drawing`} />}
            </div>
            <div className="side skribbl-side">
              <SkribblChat messages={chatMessages} meId={room.playerId} isDrawer={isDrawer} solved={game.solved}
                roundPoints={game.roundPoints} onSend={sendChat} />
            </div>
          </section>
        )}

        {(solo || (game.phase === 'DRAWING' && !skribbl)) && (
          <section className="panel arena" aria-label="Drawing round">
            <div className="row">
              <h1 data-testid="target">{game.eliminated ? 'You’re out' : watching ? `The AI got it! +${points(game.roundPoints)}` : `Draw ${solo?.target.label ?? game.selectedWord?.label ?? ''}`}</h1>
              {solo ? <Countdown seconds={roundTicks * tickMs / 1000} onEnd={finishPractice} /> : clock}
            </div>
            {watching && <Watch avatarFor={avatarFor} />}
            <div className="board" hidden={watching} {...stroke.handlers}>
              <Surface
                ref={drawingRef}
                disabled={!canDraw}
                locked={stroke.locked}
                // A new word also starts a new history, or Undo would bring back the last drawing.
                roundId={solo ? solo.startedAt : `${game.round}:${game.selectedWord?.id}`}
                undoable={game.mode !== 'one_stroke'}
                onClear={() => {
                  ai.clearCanvas()
                  stroke.reset()
                }}
              />
              {stroke.locked && (
                <div className="lock" data-testid="board-lock" role="status">
                  <span>Stroke used. Clear to try again.</span>
                </div>
              )}
            </div>
            <div className="side" hidden={watching}>
              <div className="row">
                <p className="tally">
                  {solo ? (matched ? 'The AI got it!' : ai.status === 'ready' ? 'Solo practice' : 'Loading AI…') : game.mode === 'time_attack'
                    ? `${game.solvedCount} solved · ${points(game.myPlayer?.score ?? 0)}`
                    : `${roundLabel} · ${room.players.filter(p => p.solved).length} of ${game.aliveCount} done`}
                </p>
                {solo && <button className="key green" onClick={finishPractice}>Finish sketch</button>}
                {game.mode === 'time_attack' && (
                  <button
                    className="key gold"
                    disabled={busy || skipCooling}
                    onClick={() => void run(() => room.skipWord()).then(ok => ok && setSkipCooling(true))}
                  >
                    Skip word
                  </button>
                )}
              </div>
              <AiGuessChat entries={ai.chatLog} title="AI guesses" emptyHint="Start drawing. The AI guesses twice a second." />
              <p className="unseen" role="status">{ai.displayedGuess ? `AI guesses ${ai.displayedGuess.label}` : ''}</p>
            </div>
          </section>
        )}

        {game.phase === 'ROUND_RESULTS' && board.roundSummary && (
          <section className="panel" aria-label="Round results">
            <div className="row">
              <h1>{!skribbl ? `Round ${board.roundSummary.round} results`
                : board.roundSummary.word ? `The word was ${board.roundSummary.word.label}!` : `${artist} left`}</h1>
              {clock}
            </div>
            {skribbl && <p>{nextDrawer ? `Next up: ${nextDrawer.name} draws` : 'Final results next!'}</p>}
            <ul className="people">
              {ranked.map(p => (
                <li className={p.playerId === room.playerId ? 'you' : ''} key={p.playerId}>
                  <Critter look={avatarFor(p.playerId, p.name)} />
                  <span className="name">{p.name}{skribbl
                    ? p.playerId === board.roundSummary?.drawerId && <small>Drew this one</small>
                    : <small>{p.target?.label ?? 'No word'}{p.eliminated && ' · Out'}</small>}</span>
                  <strong>{p.solved || skribbl ? `+${p.roundPoints}` : 'Missed'}</strong>
                </li>
              ))}
            </ul>
            <Gallery drawings={drawings} players={ranked.map(p => ({ id: p.playerId, name: p.name }))} me={room.playerId} />
          </section>
        )}

        {game.phase === 'GAME_RESULTS' && (
          <section className="panel" aria-label="Final results">
            <h1>{board.winners.length > 1 ? 'It’s a tie!' : `${board.winner?.name ?? 'Nobody'} wins!`}</h1>
            <ol className="people" data-testid="leaderboard">
              {board.leaderboard.map(p => (
                <li className={p.id === room.playerId ? 'you' : ''} key={p.id}>
                  <b>#{p.rank}</b>
                  <Critter look={avatarFor(p.id, p.name)} />
                  <span className="name">{p.name}{p.id === room.playerId && ' (you)'}
                    {game.mode === 'battle_royale' && <small>{p.eliminated ? `Out in round ${p.eliminatedRound}` : 'Survived'}</small>}
                  </span>
                  <strong>{points(p.score)}</strong>
                </li>
              ))}
            </ol>
            <Gallery drawings={drawings} players={board.leaderboard} me={room.playerId} />
            {room.isHost ? (
              <button className="key green" disabled={busy} onClick={() => void run(room.rematch)}>Play again</button>
            ) : (
              <p role="status">Waiting for the host to start a rematch…</p>
            )}
          </section>
        )}
      </main>
      <dialog ref={help} className="panel" aria-label="How to play">
        <h1>How to play</h1>
        <p>Hit Play! to practice solo, or create a room to race friends. Pick a secret word and draw it before time runs out.</p>
        <p>The AI on your own device guesses as you draw. Once it names your word, you score. It gets less picky halfway through.</p>
        <p>In Skribbl mode there is no AI. One player draws and everyone else types guesses.</p>
        <p>The AI runs on your own device. Your drawing is shared with the players in your room.</p>
        <button className="key green" onClick={() => help.current?.close()}>Got it!</button>
      </dialog>
    </div>
  )
}
