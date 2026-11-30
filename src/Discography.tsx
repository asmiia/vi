import { useEffect, useMemo, useRef, useState } from 'react'
import type { Card, Track } from './types'
import { rust } from './native'
import { I, IC } from './icons'
import Select from './Select'
import { fmt } from './ui'
import { img } from './imgcache'
import { albumKey, type SavedAlbum } from './store'

type Kind = 'albums' | 'singles'
interface Rel { c: Card; kind: Kind }
const tracksOf = new Map<string, Track[]>() // per session
const year = (c: Card) => Number(/\b(19|20)\d{2}\b/.exec(c.sub)?.[0] ?? 0)

/** One release: cover, title, and its songs. The songs load when the block scrolls near the screen. */
function Release({ r, artist, saved, onSave, isCur, onPlay }: { r: Rel; artist: string; saved: boolean; onSave: (a: SavedAlbum) => void; isCur: (t: Track) => boolean; onPlay: (t: Track, list: Track[]) => void }) {
  const box = useRef<HTMLElement>(null)
  const [ts, setTs] = useState<Track[] | null>(tracksOf.get(r.c.id) ?? null)
  const [bad, setBad] = useState(false)
  useEffect(() => {
    if (ts || !box.current) return
    const io = new IntersectionObserver((e) => {
      if (!e[0].isIntersecting) return
      io.disconnect()
      rust<Track[]>('yt_album', { browseId: r.c.id }).then((t) => { tracksOf.set(r.c.id, t); setTs(t) }).catch(() => setBad(true))
    }, { rootMargin: '700px 0px' })
    io.observe(box.current)
    return () => io.disconnect()
  }, [r.c.id, ts])
  return (
    <section className="drel" ref={box}>
      <div className="drhead">
        {r.c.art ? <img src={img(r.c.art)} alt="" loading="lazy" /> : <div className="ph blank" />}
        <div>
          <h2>{r.c.title}</h2>
          <p>{r.c.sub}{ts ? ` • ${ts.length} ${ts.length === 1 ? 'song' : 'songs'}` : ''}</p>
          <div className="nract">
            <button className="bigplay sm" aria-label={'Play ' + r.c.title} disabled={!ts} onClick={() => ts && onPlay(ts[0], ts)}><I d={IC.play} size={20} /></button>
            <button className={'icon' + (saved ? ' lit' : '')} title={saved ? 'Remove from your library' : 'Save to your library'} aria-label="Save album" onClick={() => onSave({ id: albumKey(r.c.title, artist), title: r.c.title, artist, art: r.c.art ?? undefined, browse: r.c.id })}><I d={saved ? IC.check : IC.plusCircle} size={28} /></button>
          </div>
        </div>
      </div>
      <div className="drtracks">
        {ts?.map((t, i) => (
          <button key={t.id} className={'drrow' + (isCur(t) ? ' cur' : '')} onClick={() => onPlay(t, ts)}>
            <span className="n">{i + 1}</span>
            <span className="tt"><b>{t.title}</b><small>{t.artist}</small></span>
            <span className="mut">{t.durationMs ? fmt(t.durationMs) : ''}</span>
          </button>
        ))}
        {!ts && <p className="dload">{bad ? 'Could not load this release.' : 'Loading…'}</p>}
      </div>
    </section>
  )
}

/** Spotify's "Discography" page: every release, newest first, each with its songs, loading as you scroll. */
export default function Discography({ name, singlesLabel = 'Singles & EPs', albums, singles, savedIds, onSave, isCur, onPlay }: { name: string; singlesLabel?: string; albums: Card[]; singles: Card[]; savedIds: Set<string>; onSave: (a: SavedAlbum) => void; isCur: (t: Track) => boolean; onPlay: (t: Track, list: Track[]) => void }) {
  const [f, setF] = useState<'all' | Kind>('all')
  const rels = useMemo(() => {
    const all: Rel[] = [...albums.map((c) => ({ c, kind: 'albums' as const })), ...singles.map((c) => ({ c, kind: 'singles' as const }))]
    return all.filter((r) => f === 'all' || r.kind === f).sort((a, b) => year(b.c) - year(a.c))
  }, [albums, singles, f])
  return (
    <div className="disco">
      <header>
        <h1>{name}</h1>
        <Select label="Filter" value={f} options={[{ value: 'all', label: 'All' }, { value: 'albums', label: 'Albums' }, { value: 'singles', label: singlesLabel }]} onChange={(v) => setF(v as typeof f)} />
      </header>
      {rels.map((r) => <Release key={r.c.id} r={r} artist={name} saved={savedIds.has(albumKey(r.c.title, name))} onSave={onSave} isCur={isCur} onPlay={onPlay} />)}
      {!rels.length && <p className="dload">Nothing here.</p>}
    </div>
  )
}
