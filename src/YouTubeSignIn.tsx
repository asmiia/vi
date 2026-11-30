import { useEffect, useRef, useState } from 'react'
import { isTauri, rust } from './native'
import { ytdlpPath } from './settings'

const msg = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'Failed')

/** Sign in to YouTube: with Google's own page in a window, or by borrowing the login of a browser you already use. */
export default function YouTubeSignIn({ compact = false }: { compact?: boolean }) {
  const [signed, setSigned] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<'' | 'google' | 'browser'>('')
  const [note, setNote] = useState('')
  const [choices, setChoices] = useState<string[] | null>(null) // browsers found on this PC, shown after "Use my browser's sign-in"
  const timer = useRef<ReturnType<typeof setInterval>>()

  useEffect(() => {
    if (isTauri) rust<boolean>('yt_signin_status').then(setSigned).catch(() => setSigned(false))
    return () => clearInterval(timer.current)
  }, [])
  if (!isTauri) return null

  const google = async () => {
    setNote('')
    try { await rust('yt_signin_open') } catch (e) { return setNote(msg(e)) }
    setBusy('google')
    const started = Date.now()
    clearInterval(timer.current)
    timer.current = setInterval(async () => {
      try {
        if (await rust<boolean>('yt_signin_poll')) { clearInterval(timer.current); setBusy(''); setSigned(true); setNote('Signed in') }
        else if (Date.now() - started > 10 * 60_000) { clearInterval(timer.current); setBusy(''); rust('yt_signin_cancel') }
      } catch { clearInterval(timer.current); setBusy(''); setNote('The sign-in window was closed') }
    }, 2000)
  }
  const cancel = () => { clearInterval(timer.current); setBusy(''); rust('yt_signin_cancel').catch(() => {}) }
  const choose = async () => {
    setNote('')
    try { const found = await rust<string[]>('yt_browsers'); found.length ? setChoices(found) : setNote('No browser found on this PC') } catch (e) { setNote(msg(e)) }
  }
  const browser = async (name: string) => {
    setNote('')
    setChoices(null)
    setBusy('browser')
    try { const b = await rust<string>('yt_signin_browser', { bin: ytdlpPath() || null, browser: name }); setSigned(true); setNote(`Using your ${b} sign-in`) } catch (e) { setNote(msg(e)) }
    setBusy('')
  }
  const out = async () => { await rust('yt_signout').catch(() => {}); setSigned(false); setNote('') }

  return (
    <div className={'ytsign' + (compact ? ' compact' : '')}>
      {signed ? (
        <><span className="ok">✓ Signed in to YouTube</span><button className="btn" onClick={out}>Sign out</button></>
      ) : busy === 'google' ? (
        <><span>Finish signing in in the window that opened…</span><button className="btn" onClick={cancel}>Cancel</button></>
      ) : (
        choices ? (
          <>
            <span>Which browser are you signed in with?</span>
            {choices.map((b) => <button key={b} className="btn" onClick={() => browser(b)}>{b}</button>)}
            <button className="btn" onClick={() => setChoices(null)}>Cancel</button>
          </>
        ) : (
          <>
            <button className="btn pri" disabled={!!busy} onClick={google}>Sign in with Google</button>
            <button className="btn" disabled={!!busy} onClick={choose}>{busy === 'browser' ? 'Looking…' : "Use my browser's sign-in"}</button>
          </>
        )
      )}
      {note && <small className="ysnote">{note}</small>}
    </div>
  )
}
