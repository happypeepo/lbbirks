import { useId, useRef, useState } from 'react'
import { lobbySlots, startBlocker, type LobbyPlayer } from './logic.ts'
import './screens.css'

type Props = {
  code: string
  players: readonly LobbyPlayer[]
  meId: string
  hostId: string
  onStart: () => void
  onLeave: () => void
  /** Lets the current player toggle readiness. Omit to hide the toggle. */
  onReady?: (ready: boolean) => void
  /** Injected for tests and insecure origins; defaults to the async clipboard. */
  copyText?: (text: string) => Promise<void>
}

const clipboardCopy = (text: string) =>
  navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('No clipboard'))

export function Lobby({code, players, meId, hostId, onStart, onLeave, onReady, copyText = clipboardCopy}: Props) {
  const id = useId()
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle')
  const manual = useRef<HTMLInputElement>(null)
  const isHost = meId === hostId
  const me = players.find(p => p.id === meId)
  const blocker = startBlocker({isHost, players})
  const empty = lobbySlots(players.length) - players.length

  async function copyCode() {
    try {
      await copyText(code)
      setCopy('done')
    } catch {
      setCopy('failed')
      requestAnimationFrame(() => manual.current?.select())
    }
  }

  return <section className="lb lb-lobby">
    <div className="lb-card lb-room">
      <p className="lb-label">Room code</p>
      <h1 className="lb-code">{code}</h1>
      <button className="lb-btn lb-btn-ghost" onClick={copyCode}>
        {copy === 'done' ? 'Copied!' : 'Copy code'}
      </button>
      {copy === 'failed' && <div className="lb-fallback" role="alert">
        <label htmlFor={`${id}-manual`}>Couldn’t copy automatically. Select the code and copy it:</label>
        <input id={`${id}-manual`} ref={manual} className="lb-input lb-code-input" readOnly value={code}
          onFocus={e => e.currentTarget.select()} />
      </div>}
    </div>

    <div className="lb-card">
      <h2 className="lb-label">Players · {players.length}</h2>
      <ul className="lb-slots">
        {players.map(p => <li key={p.id} className="lb-slot" data-me={p.id === meId || undefined}>
          <span className="lb-avatar" aria-hidden>{p.name.slice(0, 1).toUpperCase()}</span>
          <span className="lb-name">
            {p.name}{p.id === meId && <small> (you)</small>}{p.id === hostId && <small className="lb-tag">Host</small>}
          </span>
          <span className="lb-state" data-state={p.loading ? 'loading' : p.ready ? 'ready' : 'waiting'}>
            {p.loading ? 'Loading…' : p.ready ? 'Ready' : 'Not ready'}
          </span>
        </li>)}
        {Array.from({length: empty}, (_, i) =>
          <li key={`open-${i}`} className="lb-slot lb-open">Open</li>)}
      </ul>
    </div>

    <div className="lb-actions">
      {onReady && me && !me.loading &&
        <button className="lb-btn lb-btn-alt" aria-pressed={me.ready} onClick={() => onReady(!me.ready)}>
          {me.ready ? 'I’m not ready' : 'I’m ready'}
        </button>}
      {isHost
        ? <button className="lb-btn" disabled={!!blocker} aria-describedby={blocker ? `${id}-why` : undefined}
            onClick={() => { if (!blocker) onStart() }}>Start game</button>
        : null}
      <p id={`${id}-why`} className="lb-status" role="status">
        {isHost ? blocker ?? 'Everyone is ready!' : 'Waiting for the host to start the game.'}
      </p>
      <button className="lb-btn lb-btn-ghost" onClick={onLeave}>Leave room</button>
    </div>
  </section>
}
