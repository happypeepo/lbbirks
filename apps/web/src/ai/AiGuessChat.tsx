import { useEffect, useRef } from 'react'
import {
  MAX_AI_CHAT_ENTRIES,
  appendAiChatEntry,
  formatAiGuessEntry,
  type AiGuessChatEntry,
  type AiGuessChatKind,
  type FormatAiGuessEntryParams,
} from './scheduler.ts'
import './ai-chat.css'

export { MAX_AI_CHAT_ENTRIES, appendAiChatEntry, formatAiGuessEntry }
export type { AiGuessChatEntry, AiGuessChatKind, FormatAiGuessEntryParams }

export type AiGuessChatProps = {
  entries: readonly AiGuessChatEntry[]
  title?: string
  status?: string
  emptyHint?: string
  className?: string
}

const STICKY_BOTTOM_PX = 24

function formatConfidenceBadge(confidence: number): string {
  return `${Math.round(confidence * 100)}%`
}

export function AiGuessChat({
  entries,
  title = 'AI Guess Chat',
  status,
  emptyHint = 'Start drawing — the AI guesses every 0.5s.',
  className,
}: AiGuessChatProps) {
  const feedRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)

  function handleScroll() {
    const el = feedRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distance <= STICKY_BOTTOM_PX
  }

  useEffect(() => {
    const el = feedRef.current
    if (entries.length === 0) {
      stickToBottomRef.current = true
      return
    }
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [entries])

  const rootClass = className ? `aichat-root ${className}` : 'aichat-root'

  return (
    <aside className={rootClass} data-testid="ai-guess-chat" aria-label={title}>
      <header className="aichat-header">
        <div className="aichat-title-wrap">
          <span className="aichat-avatar" aria-hidden="true">AI</span>
          <h2 className="aichat-title">{title}</h2>
        </div>
        {status ? (
          <span className="aichat-status" data-testid="ai-chat-status">
            {status}
          </span>
        ) : null}
      </header>

      <div
        ref={feedRef}
        className="aichat-feed"
        role="log"
        // Two entries a second would flood a screen reader. Parents announce changed guesses instead.
        aria-live="off"
        aria-label={title}
        data-testid="ai-guess-chat-feed"
        onScroll={handleScroll}
      >
        {entries.length === 0 ? (
          <div className="aichat-empty" data-testid="ai-chat-empty">
            {emptyHint}
          </div>
        ) : (
          entries.map(entry => {
            if (entry.kind === 'system') {
              return (
                <div
                  key={entry.id}
                  className="aichat-row aichat-row--system"
                  data-testid="ai-chat-entry"
                  data-kind="system"
                >
                  <span className="aichat-system-pill">{entry.text}</span>
                </div>
              )
            }

            return (
              <div
                key={entry.id}
                className={`aichat-row aichat-row--${entry.kind}`}
                data-testid="ai-chat-entry"
                data-kind={entry.kind}
              >
                <div className={`aichat-bubble aichat-bubble--${entry.kind}`}>
                  <span className="aichat-text">{entry.text}</span>
                  <span className="aichat-meta">
                    {entry.confidence !== undefined ? (
                      <span className="aichat-conf" data-testid="ai-chat-confidence">
                        {formatConfidenceBadge(entry.confidence)}
                      </span>
                    ) : null}
                    <span className="aichat-tick" data-testid="ai-chat-tick">
                      #{entry.tick}
                    </span>
                  </span>
                </div>
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
