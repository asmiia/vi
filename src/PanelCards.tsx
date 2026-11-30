import type { Track } from './types'
import { Art } from './ui'

interface Props {
  now: Track
  followed: string[]
  next: Track[]
  onFollow: (name: string) => void
  onArtist: (name: string) => void
  onPlay: (t: Track) => void
}

/** "Credits" and "Next in queue" cards under the now-playing cover. */
export default function PanelCards({ now, followed, next, onFollow, onArtist, onPlay }: Props) {
  const names = [...new Set(now.artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b)\s*/i).map((s) => s.trim()).filter(Boolean))]
  const follow = (n: string) => (
    <button className={'fbtn' + (followed.includes(n) ? ' on' : '')} onClick={() => onFollow(n)}>{followed.includes(n) ? 'Following' : 'Follow'}</button>
  )
  return (
    <>
      <section className="pcard2">
        <h4>Credits</h4>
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
              <span className="qtxt"><b>{t.title}</b><small>{t.artist}</small></span>
            </button>
          ))}
        </section>
      )}
    </>
  )
}
