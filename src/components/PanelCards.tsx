import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { Track } from '../types'
import { Art, Ex, useClosing } from './ui'

interface Props {
  now: Track
  followed: string[]
  next: Track[]
  onFollow: (name: string) => void
  onArtist: (name: string) => void
  onPlay: (t: Track) => void
}

const SRC: Record<string, string> = { youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify', apple: 'Apple Music', local: 'Your files' }

function CreditsDialog({ now, names, follow, onArtist, onGone }: { now: Track; names: string[]; follow: (n: string) => JSX.Element; onArtist: (n: string) => void; onGone: () => void }) {
  const [closing, close] = useClosing(onGone, 160)
  return (
    <div className={'imask' + (closing ? ' closing' : '')} onMouseDown={close}>
      <div className="idlg cdlg" role="dialog" aria-label="Credits" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') close() }} tabIndex={-1} ref={(el) => el?.focus()}>
        <div className="cdlg-head"><div><h3>Credits</h3><p>{now.title}</p></div><button className="cdlg-x" onClick={close} aria-label="Close">✕</button></div>
        <hr />
        <h4>Artist</h4>
        {names.map((n, i) => <div className="crow" key={n}><div><button className="alink strong" onClick={() => { close(); onArtist(n) }}>{n}</button><small>{i === 0 ? 'Main Artist' : 'Featured Artist'}</small></div>{follow(n)}</div>)}
        <h4>Sources</h4>
        <p className="cdlg-src">{[now.album, SRC[now.provider] ?? now.provider].filter(Boolean).join(' / ')}</p>
      </div>
    </div>
  )
}

export default function PanelCards({ now, followed, next, onFollow, onArtist, onPlay }: Props) {
  const names = [...new Set(now.artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b)\s*/i).map((s) => s.trim()).filter(Boolean))]
  const [all, setAll] = useState(false)
  const follow = (n: string) => (
    <button className={'fbtn' + (followed.includes(n) ? ' on' : '')} onClick={() => onFollow(n)}>{followed.includes(n) ? 'Following' : 'Follow'}</button>
  )
  return (
    <>
      <section className="pcard2">
        <h4 className="chead">Credits<button className="qclear" onClick={() => setAll(true)}>Show all</button></h4>
        {names.map((n, i) => (
          <div className="crow" key={n}>
            <div><button className="alink strong" onClick={() => onArtist(n)}>{n}</button><small>{i === 0 ? 'Main artist' : 'Featured artist'}</small></div>
            {follow(n)}
          </div>
        ))}
        {now.album && <div className="crow"><div><b>{now.album}</b><small>Album</small></div></div>}
      </section>

      {next.length > 0 && (
        <section className="pcard2">
          <h4>Next in queue</h4>
          {next.map((t) => (
            <button key={t.provider + t.id} className="qrow" onClick={() => onPlay(t)}>
              <span className="qimg"><Art t={t} /></span>
              <span className="qtxt"><b>{t.title}<Ex t={t} /></b><small>{t.artist}</small></span>
            </button>
          ))}
        </section>
      )}
      {all && createPortal(<CreditsDialog now={now} names={names} follow={follow} onArtist={onArtist} onGone={() => setAll(false)} />, document.body)}
    </>
  )
}
