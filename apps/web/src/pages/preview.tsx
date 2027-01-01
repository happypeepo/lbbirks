// Offline development harness for the player screens. All fixture state, timers and
// scenario switches live here only; the exported components stay controlled by props.
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { sampleOffers, sampleRoom } from '../networking/fixtures.ts'
import {
  ME, HOST_GUEST_VIEW, ROUNDS, PICK_SECONDS, NET_DELAY, lobbyPlayers, roundSummary, type Scores,
} from './previewData.ts'
import type { Choice, Player } from '../../../../packages/shared/game.ts'
import type { RoundPlayerSummary } from '../../../../packages/shared/state.ts'
import { FinalResults, Home, Lobby, RoundResults, Selection, startBlocker, type LobbyPlayer } from './index.ts'
import '../components/theme.css'
import './preview.css'

type Stage =
  | { at: 'home'; busy: boolean; error: string | null }
  | { at: 'lobby' }
  | { at: 'select'; seconds: number; choice: Choice | null; locked: boolean }
  | { at: 'between'; choice: Choice }
  | { at: 'round'; summary: RoundPlayerSummary[] }
  | { at: 'final' }

type Match = { code: string; hostId: string; players: LobbyPlayer[]; totals: Record<string, number>; round: number }

const fresh = (): Stage => ({ at: 'home', busy: false, error: null })
const selecting = (): Stage => ({ at: 'select', seconds: PICK_SECONDS, choice: null, locked: false })

function PreviewApp() {
  const [stage, setStage] = useState<Stage>(fresh)
  const [match, setMatch] = useState<Match | null>(null)
  const [scores, setScores] = useState<Scores>('spread')
  const [copyWorks, setCopyWorks] = useState(true)
  const [homeKey, setHomeKey] = useState(0)
  const [requests, setRequests] = useState(0)

  // Deterministic 1-second countdown; Playwright drives it with a fake clock.
  const ticking = stage.at === 'select' && stage.seconds > 0 && !stage.choice && !stage.locked
  useEffect(() => {
    if (!ticking) return
    const t = setInterval(() => setStage(s => s.at === 'select' && s.seconds > 0
      ? { ...s, seconds: s.seconds - 1 } : s), 1000)
    return () => clearInterval(t)
  }, [ticking])

  // Simulated server: auto-pick at zero, then start once this player has a word.
  useEffect(() => {
    if (stage.at !== 'select') return
    if (stage.seconds <= 0 && !stage.choice && !stage.locked) {
      const t = setTimeout(() => setStage({ ...stage, choice: null, locked: true }), 1000)
      return () => clearTimeout(t)
    }
    if (stage.choice || stage.locked) {
      const word = stage.choice ?? sampleOffers[0]
      const t = setTimeout(() => setStage({ at: 'between', choice: word }), 1200)
      return () => clearTimeout(t)
    }
  }, [stage])

  const name = match?.players.find(p => p.id === ME)?.name ?? ''

  function leave() {
    setMatch(null)
    setStage(fresh())
    setHomeKey(k => k + 1)
  }

  function enterRoom(me: string, host: string) {
    setMatch({ code: sampleRoom.code, hostId: host, players: lobbyPlayers(me, host === ME), totals: {}, round: 1 })
    setStage({ at: 'lobby' })
  }

  function request(run: () => void) {
    setRequests(n => n + 1)
    setStage({ at: 'home', busy: true, error: null })
    setTimeout(run, NET_DELAY)
  }

  function finishRound() {
    if (!match) return
    const { summary, totals } = roundSummary(match.players, match.totals, scores)
    setMatch({ ...match, totals })
    setStage({ at: 'round', summary })
  }

  function nextRound() {
    if (!match) return
    if (match.round >= ROUNDS) return setStage({ at: 'final' })
    setMatch({ ...match, round: match.round + 1 })
    setStage(selecting())
  }

  const finalPlayers: Player[] = match?.players.map(p =>
    ({ id: p.id, name: p.name, score: match.totals[p.id] ?? 0 })) ?? []
  const room = match ? { code: match.code, players: finalPlayers } : sampleRoom
  const lobbyReady = match && !startBlocker({ isHost: true, players: match.players })

  return <main className="lb-preview">
    <header className="lb-top">
      <b>Lbbirks.io</b>
      <small className="lb-badge">Offline preview</small>
    </header>
    <aside className="lb-dev" aria-label="Preview controls">
      <span>Preview only{name ? ` · you are ${name}` : ''}</span>
      {requests > 0 && <span>Server requests: {requests}</span>}
      {stage.at === 'home' && <span>Try room code {sampleRoom.code}, or any other code to see an error.</span>}
      {stage.at === 'lobby' && match && <>
        <button onClick={() => setMatch({ ...match, hostId: match.hostId === ME ? HOST_GUEST_VIEW : ME })}>
          View as {match.hostId === ME ? 'guest' : 'host'}
        </button>
        <button onClick={() => setMatch({ ...match,
          players: match.players.map(p => p.id === ME ? p : { ...p, ready: true, loading: false }) })}>
          Everyone else ready
        </button>
        <button onClick={() => setCopyWorks(w => !w)}>Copy {copyWorks ? 'works' : 'fails'}</button>
        {match.hostId !== ME && <button disabled={!lobbyReady} onClick={() => setStage(selecting())}>
          Host starts game
        </button>}
      </>}
      {stage.at === 'between' && <button onClick={finishRound}>Finish sample round</button>}
      {(stage.at === 'select' || stage.at === 'between' || stage.at === 'round') && <label>
        Scores <select value={scores} onChange={e => setScores(e.target.value as Scores)}>
          <option value="spread">Spread</option><option value="tie">Tie</option><option value="zero">All zero</option>
        </select>
      </label>}
    </aside>

    {stage.at === 'home' && <Home key={homeKey} busy={stage.busy} error={stage.error}
      onCreate={n => request(() => enterRoom(n, ME))}
      onJoin={(n, code) => request(() => code === sampleRoom.code ? enterRoom(n, HOST_GUEST_VIEW)
        : setStage({ at: 'home', busy: false,
            error: `Room ${code} doesn’t exist. Check the code with your host, or try ${sampleRoom.code}.` }))} />}

    {stage.at === 'lobby' && match && <Lobby code={match.code} players={match.players} meId={ME}
      hostId={match.hostId} onLeave={leave} onStart={() => setStage(selecting())}
      onReady={ready => setMatch({ ...match,
        players: match.players.map(p => p.id === ME ? { ...p, ready } : p) })}
      copyText={copyWorks ? undefined : () => Promise.reject(new Error('Blocked'))} />}

    {stage.at === 'select' && <Selection key={match?.round} room={room} choices={sampleOffers}
      secondsLeft={stage.seconds} locked={stage.locked}
      onSelect={choice => setStage({ ...stage, choice })} />}

    {stage.at === 'between' && <section className="lb lb-between">
      <p className="lb-meta">Round {match?.round} of {ROUNDS}</p>
      <h1>Your word: {stage.choice.label}</h1>
      <p className="lb-lead">The drawing board appears here in the live game.</p>
    </section>}

    {stage.at === 'round' && match && <RoundResults round={match.round} totalRounds={ROUNDS}
      players={stage.summary} meId={ME} onNext={nextRound} onLeave={leave} />}

    {stage.at === 'final' && <FinalResults players={finalPlayers} meId={ME} onLeave={leave}
      onRematch={() => { setMatch(m => m && { ...m, totals: {}, round: 1,
        players: m.players.map(p => ({ ...p, ready: p.id !== ME })) }); setStage({ at: 'lobby' }) }} />}

  </main>
}

createRoot(document.getElementById('root')!).render(<PreviewApp />)
