import { useRef, useState } from 'react'
import type { RoundDrawing } from '../../../../packages/shared/drawings.ts'
import { categories, type Drawing } from '../../../../packages/shared/game.ts'
import type { AckResult, ChatMessageEvent, ChatSendAck } from '../../../../packages/shared/protocol.ts'
import {
  evaluateSkribblGuess,
  maskWord,
  revealableIndices,
  wordHintLengths,
} from '../../../../packages/shared/skribbl.ts'
import { sortLeaderboard } from '../../../../packages/shared/scoring.ts'
import { GAME_MODES, GAME_MODE_LABELS, type GameMode } from '../../../../packages/shared/state.ts'
import type { SharedStroke } from '../../../../packages/shared/strokes.ts'
import { Sketch } from '../canvas/Sketch.tsx'
import { Surface } from '../canvas/Surface.tsx'
import { Gallery } from '../play/Gallery.tsx'
import { SkribblChat, SkribblWordBar } from '../play/SkribblParts.tsx'
import { Critter, Logo, type Look } from '../split/Art.tsx'
import '../split/style.css'
import '../play/game.css'
import '../play/skribbl.css'

type PreviewTab =
  | 'lobby'
  | 'choose-drawer'
  | 'choose-guesser'
  | 'draw-drawer'
  | 'draw-guesser'
  | 'guesser-solved'
  | 'turn-results'
  | 'game-results'

const TABS: { id: PreviewTab; label: string }[] = [
  { id: 'lobby', label: 'Lobby' },
  { id: 'choose-drawer', label: 'Choose (Drawer)' },
  { id: 'choose-guesser', label: 'Choose (Guesser)' },
  { id: 'draw-drawer', label: 'Draw (Drawer)' },
  { id: 'draw-guesser', label: 'Draw (Guesser)' },
  { id: 'guesser-solved', label: 'Guesser Solved' },
  { id: 'turn-results', label: 'Turn Results' },
  { id: 'game-results', label: 'Game Results' },
]

type FixturePlayer = {
  id: string
  name: string
  look: Look
  roundPoints: number
  score: number
  solved: boolean
}

const NORMAL_PLAYERS: FixturePlayer[] = [
  { id: 'me', name: 'Alex', look: [0, 0, 2], roundPoints: 380, score: 860, solved: true },
  { id: 'maya', name: 'Maya', look: [1, 2, 1], roundPoints: 233, score: 740, solved: false },
  { id: 'leo', name: 'Leo', look: [2, 0, 4], roundPoints: 260, score: 620, solved: true },
  { id: 'sam', name: 'Sam', look: [3, 1, 5], roundPoints: 0, score: 310, solved: false },
]

const WORST_PLAYERS: FixturePlayer[] = [
  { id: 'me', name: 'Alexandria_SuperLongName24', look: [0, 0, 2], roundPoints: 410, score: 920, solved: true },
  { id: 'maya', name: 'Bartholomew_The_Sketcher', look: [1, 2, 1], roundPoints: 300, score: 920, solved: false },
  { id: 'leo', name: 'ChrysanthemumDrawings99', look: [2, 0, 4], roundPoints: 350, score: 810, solved: true },
  { id: 'sam', name: 'DoodleMasterExtraordinaire', look: [3, 1, 5], roundPoints: 290, score: 710, solved: true },
  { id: 'p5', name: 'Eleanor_Vance_Sketchbook', look: [0, 1, 0], roundPoints: 210, score: 540, solved: true },
  { id: 'p6', name: 'Frederick_Pen_And_Paper', look: [1, 0, 3], roundPoints: 140, score: 420, solved: true },
  { id: 'p7', name: 'Gwendolyn_Lines_And_Fills', look: [2, 2, 1], roundPoints: 0, score: 260, solved: false },
  { id: 'p8', name: 'X', look: [3, 0, 4], roundPoints: 0, score: 120, solved: false },
]

const SAMPLE_STROKES: SharedStroke[] = [
  {
    tool: 'pen',
    width: 10,
    color: '#ef130b',
    points: [90, 360, 120, 240, 180, 170, 256, 145, 332, 170, 392, 240, 422, 360],
  },
  {
    tool: 'pen',
    width: 10,
    color: '#ff7100',
    points: [115, 360, 142, 258, 195, 196, 256, 175, 317, 196, 370, 258, 397, 360],
  },
  {
    tool: 'pen',
    width: 10,
    color: '#ffe400',
    points: [140, 360, 165, 276, 210, 224, 256, 205, 302, 224, 347, 276, 372, 360],
  },
  {
    tool: 'pen',
    width: 10,
    color: '#00cc00',
    points: [165, 360, 186, 294, 222, 252, 256, 236, 290, 252, 326, 294, 347, 360],
  },
  {
    tool: 'pen',
    width: 10,
    color: '#00b2ff',
    points: [190, 360, 208, 312, 234, 280, 256, 268, 278, 280, 304, 312, 322, 360],
  },
  {
    tool: 'pen',
    width: 8,
    color: '#505050',
    points: [60, 372, 130, 355, 190, 374, 60, 372],
  },
  {
    tool: 'pen',
    width: 8,
    color: '#505050',
    points: [320, 372, 385, 354, 452, 374, 320, 372],
  },
]

const NORMAL_OFFERS = ['rainbow', 'alarm clock', 'penguin']
const WORST_OFFERS = ['the great wall of china', 'fire hydrant', 'roller coaster']

function categoryIndex(label: string): number {
  const idx = categories.findIndex(c => c.toLowerCase() === label.toLowerCase())
  return idx >= 0 ? idx : 0
}

function initialMessages(word: string): ChatMessageEvent[] {
  const base = { roomCode: 'SKRB', round: 1, turn: 2 }
  return [
    { ...base, id: 'm1', kind: 'system', playerId: null, playerName: null, text: 'Maya is drawing!', at: 1 },
    { ...base, id: 'm2', kind: 'chat', playerId: 'sam', playerName: 'Sam', text: 'bridge', at: 2 },
    { ...base, id: 'm3', kind: 'chat', playerId: 'leo', playerName: 'Leo', text: 'sun', at: 3 },
    {
      ...base,
      id: 'm4',
      kind: 'correct',
      playerId: 'leo',
      playerName: 'Leo',
      text: 'Leo guessed the word!',
      points: 260,
      at: 4,
    },
    {
      ...base,
      id: 'm5',
      kind: 'system',
      playerId: null,
      playerName: null,
      text: `Hint: a letter was revealed (${wordHintLengths(word).join(' + ')} letters)`,
      at: 5,
    },
  ]
}

export function SkribblPreview() {
  const drawingRef = useRef<Drawing>(null)
  const [tab, setTab] = useState<PreviewTab>('draw-guesser')
  const [worstCase, setWorstCase] = useState(false)
  const [mode, setMode] = useState<GameMode>('skribbl')
  const [chosenWord, setChosenWord] = useState<string | null>(null)
  const [revealCount, setRevealCount] = useState(1)
  const [guesserSolved, setGuesserSolved] = useState(false)
  const [guesserPoints, setGuesserPoints] = useState(0)
  const [seq, setSeq] = useState(10)

  const targetWord = chosenWord ?? (worstCase ? 'the great wall of china' : 'rainbow')
  const [messages, setMessages] = useState<ChatMessageEvent[]>(() => initialMessages('rainbow'))

  const players = worstCase ? WORST_PLAYERS : NORMAL_PLAYERS
  const offers = worstCase ? WORST_OFFERS : NORMAL_OFFERS
  const drawer = players[1]
  const nextDrawer = players[2]

  const indices = revealableIndices(targetWord)
  const revealed = indices.slice(0, Math.min(revealCount, Math.max(0, Math.floor((indices.length - 1) / 2))))
  const wordHint = maskWord(targetWord, revealed)
  const wordLengths = wordHintLengths(targetWord)

  function toggleWorstCase() {
    const next = !worstCase
    const nextWord = next ? 'the great wall of china' : 'rainbow'
    setWorstCase(next)
    setChosenWord(null)
    setRevealCount(next ? 3 : 1)
    setGuesserSolved(false)
    setGuesserPoints(0)
    setMessages(initialMessages(nextWord))
  }

  function resetGuesser(word = targetWord) {
    setGuesserSolved(false)
    setGuesserPoints(0)
    setRevealCount(1)
    setMessages(initialMessages(word))
  }

  async function handleGuessSend(text: string): Promise<AckResult<ChatSendAck>> {
    const nextSeq = seq + 1
    setSeq(nextSeq)
    const outcome = evaluateSkribblGuess(text, targetWord)
    const base = { roomCode: 'SKRB', round: 1, turn: 2, at: Date.now() }

    if (outcome === 'exact') {
      const pts = 380
      setGuesserSolved(true)
      setGuesserPoints(pts)
      setMessages(prev => [
        ...prev,
        {
          ...base,
          id: `local-${nextSeq}`,
          kind: 'correct',
          playerId: 'me',
          playerName: players[0].name,
          text: `${players[0].name} guessed the word!`,
          points: pts,
        },
      ])
      return { ok: true, outcome: 'correct', points: pts }
    }
    if (outcome === 'close') {
      setMessages(prev => [
        ...prev,
        {
          ...base,
          id: `local-${nextSeq}`,
          kind: 'close',
          playerId: 'me',
          playerName: players[0].name,
          text: `"${text}" is close!`,
          private: true,
        },
      ])
      return { ok: true, outcome: 'close' }
    }
    setMessages(prev => [
      ...prev,
      {
        ...base,
        id: `local-${nextSeq}`,
        kind: 'chat',
        playerId: 'me',
        playerName: players[0].name,
        text,
      },
    ])
    return { ok: true, outcome: 'chat' }
  }

  const screenClass =
    tab === 'lobby'
      ? 'room'
      : tab === 'choose-drawer' || tab === 'choose-guesser'
        ? 'choose'
        : tab === 'turn-results' || tab === 'game-results'
          ? 'result'
          : 'draw'

  const sampleDrawings: RoundDrawing[] = [
    {
      playerId: drawer.id,
      categoryId: categoryIndex(targetWord),
      roundStartAt: 1000,
      strokes: SAMPLE_STROKES,
    },
    ...(tab === 'game-results'
      ? [
          {
            playerId: players[0].id,
            categoryId: categoryIndex('penguin'),
            roundStartAt: 2000,
            strokes: SAMPLE_STROKES,
          },
        ]
      : []),
  ]

  const clock = <span className="clock" role="timer">42s</span>
  const rankedFinal = sortLeaderboard(players)
  const winners = rankedFinal.filter(p => p.rank === 1 && p.score > 0)

  return (
    <div className={`game live ${screenClass}`} style={{ paddingTop: 0 }}>
      <div className="sky" aria-hidden="true" />
      <aside
        aria-label="Skribbl preview controls"
        data-testid="skribbl-preview-bar"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '6px',
          width: '100%',
          padding: '8px 10px',
          background: '#fffcf0ee',
          borderBottom: '3px solid #18213b',
          fontSize: '14px',
        }}
      >
        <strong style={{ marginRight: 4 }}>Skribbl preview</strong>
        {TABS.map(item => (
          <button
            key={item.id}
            type="button"
            data-testid={`preview-tab-${item.id}`}
            aria-pressed={tab === item.id}
            onClick={() => setTab(item.id)}
            style={{
              minHeight: 36,
              padding: '4px 9px',
              border: '2px solid #18213b',
              borderRadius: 10,
              background: tab === item.id ? '#85ea4a' : '#fff',
              fontWeight: 600,
            }}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          data-testid="preview-worst-case"
          aria-pressed={worstCase}
          onClick={toggleWorstCase}
          style={{
            minHeight: 36,
            padding: '4px 9px',
            border: '2px solid #18213b',
            borderRadius: 10,
            background: worstCase ? '#ffcf48' : '#dcf5ff',
            fontWeight: 600,
          }}
        >
          Worst-case: {worstCase ? 'ON' : 'OFF'}
        </button>
        {tab === 'draw-guesser' && (
          <>
            <button
              type="button"
              data-testid="preview-reveal-hint"
              onClick={() => setRevealCount(c => c + 1)}
              style={{
                minHeight: 36,
                padding: '4px 9px',
                border: '2px solid #18213b',
                borderRadius: 10,
                background: '#ffcf48',
                fontWeight: 600,
              }}
            >
              Reveal hint
            </button>
            <button
              type="button"
              onClick={() => resetGuesser()}
              style={{
                minHeight: 36,
                padding: '4px 9px',
                border: '2px solid #18213b',
                borderRadius: 10,
                background: '#fff',
                fontWeight: 600,
              }}
            >
              Reset chat
            </button>
          </>
        )}
      </aside>

      <main style={{ paddingTop: 14 }}>
        {screenClass !== 'draw' && <Logo />}

        {tab === 'lobby' && (
          <section className="panel" aria-label="Lobby">
            <div className="row">
              <div className="code">
                <small>Room code</small>
                <h1 data-testid="room-code">SKRB</h1>
              </div>
              <button type="button" className="key gold">Copy invite</button>
            </div>
            <ul className="people" aria-label={`Players, ${players.length} of 32`}>
              {players.map((p, i) => (
                <li className={p.id === 'me' ? 'you' : ''} key={p.id}>
                  <Critter look={p.look} />
                  <span className="name">
                    {p.name}
                    {p.id === 'me' && ' (you)'}
                  </span>
                  <small>{i === 0 ? 'Host' : 'Ready'}</small>
                </li>
              ))}
            </ul>
            <div className="options">
              <label>
                Mode
                <select value={mode} onChange={e => setMode(e.target.value as GameMode)}>
                  {GAME_MODES.map(m => (
                    <option key={m} value={m}>
                      {GAME_MODE_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Rounds
                <select defaultValue="3">
                  {[1, 3, 5, 10].map(n => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                Seconds
                <select defaultValue="80">
                  {[15, 30, 60, 80, 90].map(n => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            <p>Take turns drawing while everyone else types guesses in chat. No AI needed.</p>
            <button type="button" className="key green" onClick={() => setTab('choose-drawer')}>
              Start game
            </button>
          </section>
        )}

        {tab === 'choose-drawer' && (
          <section className="panel" aria-label="Word selection">
            <p data-testid="skribbl-turn-meta">Round 1/3 · Turn 2/{players.length}</p>
            <div className="row">
              <h1>Your turn! Pick a word</h1>
              <span className="clock" role="timer">10s</span>
            </div>
            {offers.map((label, i) => (
              <button
                key={label}
                type="button"
                className={`key ${['gold', 'blue', 'green'][i]}`}
                data-testid="word-offer"
                onClick={() => {
                  setChosenWord(label)
                  resetGuesser(label)
                  setTab('draw-drawer')
                }}
              >
                {label}
              </button>
            ))}
          </section>
        )}

        {tab === 'choose-guesser' && (
          <section className="panel" aria-label="Word selection">
            <p data-testid="skribbl-turn-meta">Round 1/3 · Turn 2/{players.length}</p>
            <div className="row">
              <h1>Choosing a word…</h1>
              <span className="clock" role="timer">8s</span>
            </div>
            <div className="skribbl-chooser" data-testid="skribbl-waiting-drawer">
              <Critter look={drawer.look} />
              <p>
                <strong>{drawer.name}</strong> is choosing a word…
              </p>
            </div>
          </section>
        )}

        {tab === 'draw-drawer' && (
          <section className="panel arena skribbl-drawer" aria-label="Drawing round">
            <SkribblWordBar
              label={`Round 1 of 3 · Turn 2 of ${players.length}`}
              isDrawer
              drawerName={players[0].name}
              word={targetWord}
              wordHint={null}
              wordLengths={null}
              solved={false}
              roundPoints={0}
              solvedCount={1}
              guesserCount={players.length - 1}
              clock={clock}
            />
            <div className="board">
              <Surface
                ref={drawingRef}
                disabled={false}
                roundId={`preview-drawer:${targetWord}`}
                undoable
              />
            </div>
            <div className="side skribbl-side">
              <SkribblChat
                messages={messages}
                meId="me"
                isDrawer
                solved={false}
                onSend={handleGuessSend}
              />
            </div>
          </section>
        )}

        {(tab === 'draw-guesser' || tab === 'guesser-solved') && (
          <section className="panel arena skribbl-guesser" aria-label="Drawing round">
            <SkribblWordBar
              label={`Round 1 of 3 · Turn 2 of ${players.length}`}
              isDrawer={false}
              drawerName={drawer.name}
              word={null}
              wordHint={tab === 'guesser-solved' || guesserSolved ? targetWord : wordHint}
              wordLengths={wordLengths}
              solved={tab === 'guesser-solved' || guesserSolved}
              roundPoints={tab === 'guesser-solved' ? 380 : guesserPoints}
              solvedCount={tab === 'guesser-solved' || guesserSolved ? 2 : 1}
              guesserCount={players.length - 1}
              clock={clock}
            />
            <div className="board watch">
              <Sketch strokes={SAMPLE_STROKES} label={`${drawer.name}’s drawing`} />
            </div>
            <div className="side skribbl-side">
              <SkribblChat
                messages={messages}
                meId="me"
                isDrawer={false}
                solved={tab === 'guesser-solved' || guesserSolved}
                roundPoints={tab === 'guesser-solved' ? 380 : guesserPoints}
                onSend={handleGuessSend}
              />
            </div>
          </section>
        )}

        {tab === 'turn-results' && (
          <section className="panel" aria-label="Turn results">
            <p className="skribbl-turn" data-testid="skribbl-turn-meta">
              Round 1/3 · Turn 2/{players.length}
            </p>
            <div className="row">
              <h1 data-testid="skribbl-revealed-word">The word was {targetWord}!</h1>
              <span className="clock" role="timer">6s</span>
            </div>
            <ul className="people">
              {[...players]
                .sort((a, b) => b.roundPoints - a.roundPoints)
                .map(p => (
                  <li className={p.id === 'me' ? 'you' : ''} key={p.id}>
                    <Critter look={p.look} />
                    <span className="name">
                      {p.name}
                      {p.id === 'me' && ' (you)'}
                      <small>
                        {p.id === drawer.id ? 'Drawer' : p.solved ? 'Guessed it!' : 'Didn’t guess'} · {p.score} pts
                      </small>
                    </span>
                    <strong>{p.roundPoints > 0 ? `+${p.roundPoints}` : '+0'}</strong>
                  </li>
                ))}
            </ul>
            <Gallery drawings={sampleDrawings} players={players} me="me" />
            <p className="skribbl-next" role="status">
              Next up: {nextDrawer.name} draws
            </p>
          </section>
        )}

        {tab === 'game-results' && (
          <section className="panel" aria-label="Final results">
            <h1>{winners.length > 1 ? 'It’s a tie!' : `${winners[0].name} wins!`}</h1>
            <ol className="people" data-testid="leaderboard">
              {rankedFinal.map(p => (
                <li className={p.id === 'me' ? 'you' : ''} key={p.id}>
                  <b>#{p.rank}</b>
                  <Critter look={p.look} />
                  <span className="name">
                    {p.name}
                    {p.id === 'me' && ' (you)'}
                  </span>
                  <strong>{p.score} pts</strong>
                </li>
              ))}
            </ol>
            <Gallery drawings={sampleDrawings} players={rankedFinal} me="me" />
            <button type="button" className="key green" onClick={() => setTab('lobby')}>
              Play again
            </button>
          </section>
        )}
      </main>
    </div>
  )
}
