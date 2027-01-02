import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { AckResult, ChatMessageEvent, ChatSendAck } from '../../../../packages/shared/protocol.ts'
import { MAX_CHAT_LENGTH, isHintLetter, wordHintLengths } from '../../../../packages/shared/skribbl.ts'
import './skribbl.css'

const STICKY_BOTTOM_PX = 24

function describeWordHint(wordHint: string, lengths: readonly number[]): string {
  const parts = lengths.length > 0 ? lengths.map(n => `${n} ${n === 1 ? 'letter' : 'letters'}`).join(', ') : ''
  const revealed = Array.from(wordHint).filter(ch => isHintLetter(ch) && ch !== '_')
  if (revealed.length === 0) return parts ? `Word hint: ${parts}` : 'Word hint'
  return parts
    ? `Word hint: ${parts}; revealed letters ${revealed.join(', ')}`
    : `Word hint; revealed letters ${revealed.join(', ')}`
}

export type WordBlanksProps = {
  wordHint: string | null
  wordLengths?: readonly number[] | null
  solved?: boolean
  roundPoints?: number
}

export function WordBlanks({ wordHint, wordLengths, solved = false, roundPoints = 0 }: WordBlanksProps) {
  const mask = wordHint?.trim() ?? ''
  const segments = mask ? mask.split(' ').filter(Boolean) : []
  const lengths = wordLengths && wordLengths.length > 0 ? wordLengths : wordHintLengths(mask)
  const label = mask ? describeWordHint(mask, lengths) : 'Waiting for word'

  return (
    <div
      className="skribbl-blanks"
      data-testid="skribbl-word-blanks"
      data-solved={solved || undefined}
      role="img"
      aria-label={solved ? `Solved! ${label}` : label}
    >
      {segments.length === 0 ? (
        <span className="skribbl-blanks-empty" aria-hidden="true">…</span>
      ) : (
        <span className="skribbl-words" aria-hidden="true">
          {segments.map((part, segIndex) => {
            const count = lengths[segIndex] ?? wordHintLengths(part)[0] ?? 0
            return (
              <span className="skribbl-word" key={segIndex}>
                {Array.from(part).map((ch, charIndex) => {
                  const kind = ch === '_' ? 'blank' : ch === '-' ? 'hyphen' : 'letter'
                  return (
                    <span className={`skribbl-cell skribbl-cell--${kind}`} key={charIndex}>
                      {ch}
                    </span>
                  )
                })}
                {count > 0 && <sup className="skribbl-len">{count}</sup>}
              </span>
            )
          })}
        </span>
      )}
      {solved && (
        <span className="skribbl-solved-tag">
          ✓ Solved{roundPoints > 0 ? ` +${roundPoints}` : ''}
        </span>
      )}
    </div>
  )
}

export type SkribblWordBarProps = {
  label: string
  isDrawer: boolean
  drawerName: string
  word: string | null
  wordHint: string | null
  wordLengths?: readonly number[] | null
  solved: boolean
  roundPoints: number
  solvedCount: number
  guesserCount: number
  clock: ReactNode
}

export function SkribblWordBar({
  label,
  isDrawer,
  drawerName,
  word,
  wordHint,
  wordLengths,
  solved,
  roundPoints,
  solvedCount,
  guesserCount,
  clock,
}: SkribblWordBarProps) {
  return (
    <header className="skribbl-head">
      <div className="skribbl-meta">
        <span className="skribbl-turn" data-testid="skribbl-turn-meta">
          {label}
        </span>
        <span className="skribbl-progress">
          {isDrawer ? 'You are drawing' : `${drawerName} is drawing`} · {solvedCount}/{guesserCount} guessed
        </span>
      </div>
      <div className="row skribbl-head-row">
        {isDrawer ? (
          <h1 data-testid="target">Draw {word ?? '…'}</h1>
        ) : (
          <WordBlanks
            wordHint={wordHint}
            wordLengths={wordLengths}
            solved={solved}
            roundPoints={roundPoints}
          />
        )}
        {clock}
      </div>
    </header>
  )
}

export type SkribblChatProps = {
  messages: readonly ChatMessageEvent[]
  meId: string | null
  isDrawer: boolean
  solved: boolean
  roundPoints?: number
  onSend: (text: string) => Promise<AckResult<ChatSendAck>> | void
  disabled?: boolean
  className?: string
}

export function SkribblChat({
  messages,
  meId,
  isDrawer,
  solved,
  roundPoints = 0,
  onSend,
  disabled = false,
  className,
}: SkribblChatProps) {
  const feedRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const stickToBottomRef = useRef(true)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)

  function handleScroll() {
    const el = feedRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distance <= STICKY_BOTTOM_PX
  }

  useEffect(() => {
    const el = feedRef.current
    if (messages.length === 0) {
      stickToBottomRef.current = true
      return
    }
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed || sending || disabled || isDrawer || solved) return
    setDraft('')
    setSendError(null)
    setSending(true)
    inputRef.current?.focus()
    try {
      const res = await onSend(trimmed)
      if (res && !res.ok) {
        setSendError(res.message)
        setDraft(next => next || trimmed)
      }
    } finally {
      setSending(false)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }

  const latestAnnouncement = [...messages].reverse().find(m => m.kind !== 'chat')?.text ?? ''
  const rootClass = className ? `skribbl-chat ${className}` : 'skribbl-chat'

  return (
    <aside className={rootClass} aria-label="Guess chat">
      <div
        ref={feedRef}
        className="skribbl-feed"
        role="log"
        aria-live="off"
        aria-label="Live guesses"
        data-testid="skribbl-chat-log"
        onScroll={handleScroll}
      >
        {messages.length === 0 ? (
          <p className="skribbl-empty">
            {isDrawer ? 'Guesses will show up here as players type.' : 'Type a guess below to start!'}
          </p>
        ) : (
          messages.map(msg => {
            if (msg.kind === 'correct') {
              return (
                <div
                  key={msg.id}
                  className="skribbl-msg skribbl-msg--correct"
                  data-kind="correct"
                  data-testid="skribbl-chat-entry"
                >
                  <span className="skribbl-msg-badge" aria-hidden="true">✓</span>
                  <span className="skribbl-msg-text">{msg.text}</span>
                  {msg.points !== undefined && !msg.text.includes('+') && (
                    <span className="skribbl-msg-pts">+{msg.points}</span>
                  )}
                </div>
              )
            }
            if (msg.kind === 'close') {
              return (
                <div
                  key={msg.id}
                  className="skribbl-msg skribbl-msg--close"
                  data-kind="close"
                  data-testid="skribbl-chat-entry"
                >
                  <span className="skribbl-msg-badge">Close!</span>
                  <span className="skribbl-msg-text">{msg.text}</span>
                </div>
              )
            }
            if (msg.kind === 'system') {
              return (
                <div
                  key={msg.id}
                  className="skribbl-msg skribbl-msg--system"
                  data-kind="system"
                  data-testid="skribbl-chat-entry"
                >
                  <span className="skribbl-msg-text">{msg.text}</span>
                </div>
              )
            }
            return (
              <div
                key={msg.id}
                className="skribbl-msg skribbl-msg--chat"
                data-kind="chat"
                data-mine={msg.playerId === meId || undefined}
                data-testid="skribbl-chat-entry"
              >
                <strong className="skribbl-msg-author">{msg.playerName ?? 'Player'}:</strong>{' '}
                <span className="skribbl-msg-text">{msg.text}</span>
              </div>
            )
          })
        )}
      </div>

      <p className="unseen" role="status" aria-live="polite">
        {latestAnnouncement}
      </p>

      {isDrawer ? (
        <div className="skribbl-footer skribbl-footer--note" data-testid="skribbl-drawer-note">
          You’re drawing · Guesses appear above
        </div>
      ) : solved ? (
        <div className="skribbl-footer skribbl-footer--solved" data-testid="skribbl-solved-banner">
          <div className="skribbl-solved-bar">
            <span className="skribbl-solved-pill">
              ✓ You guessed it!{roundPoints > 0 ? ` +${roundPoints} pts` : ''}
            </span>
          </div>
        </div>
      ) : (
        <div className="skribbl-footer">
          {sendError && (
            <p className="skribbl-send-err" role="alert">
              {sendError}
            </p>
          )}
          <form className="skribbl-form" onSubmit={e => void handleSubmit(e)}>
            <input
              ref={inputRef}
              className="skribbl-input"
              data-testid="skribbl-chat-input"
              type="text"
              maxLength={MAX_CHAT_LENGTH}
              placeholder="Type your guess…"
              aria-label="Type your guess"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="send"
              disabled={disabled}
              value={draft}
              onChange={e => {
                setDraft(e.target.value)
                if (sendError) setSendError(null)
              }}
            />
            <button
              type="submit"
              className="key green skribbl-send"
              data-testid="skribbl-chat-send"
              disabled={disabled || sending || draft.trim().length === 0}
            >
              Send
            </button>
          </form>
        </div>
      )}
    </aside>
  )
}
