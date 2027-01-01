import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { checkCode, checkName } from './logic.ts'
import './screens.css'

type Props = {
  onCreate: (name: string) => void
  onJoin: (name: string, code: string) => void
  /** True while the server handles a create or join request. */
  busy?: boolean
  /** Server error, e.g. an unknown room code. */
  error?: string | null
  initialName?: string
}

export function Home({onCreate, onJoin, busy = false, error = null, initialName = ''}: Props) {
  const id = useId()
  const [name, setName] = useState(initialName)
  const [code, setCode] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  // Blocks a double tap from sending two requests before the parent marks the form busy.
  const sent = useRef(false)
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) sent.current = false
    wasBusy.current = busy
  }, [busy])
  useEffect(() => { if (error) sent.current = false }, [error])

  function submit(join: boolean) {
    if (busy || sent.current) return
    const checkedName = checkName(name)
    const checkedCode = join ? checkCode(code) : null
    setNameError(checkedName.ok ? null : checkedName.message)
    setCodeError(checkedCode && !checkedCode.ok ? checkedCode.message : null)
    if (!checkedName.ok) return nameRef.current?.focus()
    if (checkedCode && !checkedCode.ok) return codeRef.current?.focus()
    sent.current = true
    if (checkedCode?.ok) {
      setCode(checkedCode.value)
      onJoin(checkedName.value, checkedCode.value)
    } else {
      onCreate(checkedName.value)
    }
  }
  const onSubmit = (join: boolean) => (e: FormEvent) => { e.preventDefault(); submit(join) }

  return <section className="lb lb-home" aria-busy={busy}>
    <h1>Lbbirks.io</h1>

    <form className="lb-card" noValidate onSubmit={onSubmit(false)}>
      <label className="lb-label" htmlFor={`${id}-name`}>Your name</label>
      <input id={`${id}-name`} ref={nameRef} className="lb-input" value={name}
        autoComplete="nickname" enterKeyHint="go" maxLength={40}
        aria-invalid={!!nameError} aria-describedby={nameError ? `${id}-name-err` : undefined}
        onChange={e => { setName(e.target.value); setNameError(null) }} />
      {nameError && <p id={`${id}-name-err`} className="lb-error" role="alert">{nameError}</p>}
      <button className="lb-btn" type="submit" disabled={busy}>Create room</button>
    </form>

    <form className="lb-card" noValidate onSubmit={onSubmit(true)}>
      <label className="lb-label" htmlFor={`${id}-code`}>Room code</label>
      <input id={`${id}-code`} ref={codeRef} className="lb-input lb-code-input" value={code}
        autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="go"
        placeholder="INK4" maxLength={12}
        aria-invalid={!!codeError} aria-describedby={codeError ? `${id}-code-err` : undefined}
        onChange={e => { setCode(e.target.value.toUpperCase()); setCodeError(null) }} />
      {codeError && <p id={`${id}-code-err`} className="lb-error" role="alert">{codeError}</p>}
      <button className="lb-btn lb-btn-alt" type="submit" disabled={busy}>Join room</button>
    </form>

    <p className="lb-status" role="status">{busy ? 'Connecting…' : ''}</p>
    {error && !busy && <p className="lb-error lb-error-box" role="alert">{error}</p>}
  </section>
}
