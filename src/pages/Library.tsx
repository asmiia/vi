import { memo, useMemo, useState, type ReactNode } from 'react'
import type { Track } from '../types'
import { I, IC } from '../components/icons'
import { Art, DjLogo } from '../components/ui'
import { useArtistImages } from '../lib/artistImages'
import { img } from '../lib/imgcache'
import { albumKey as albumKeyOf, mainArtist, trackKey, type Playlist, type SavedAlbum } from '../lib/store'

interface Props {
  liked: Track[]
  playlists: Playlist[]
  history: Track[]
  followed: string[]
  active: string | null
  onLiked: () => void
  onPlaylist: (id: string) => void
  onArtist: (name: string) => void
  albums: SavedAlbum[]
  onAlbum: (a: SavedAlbum) => void
  onNew: () => void
  pinned: string[]
  onMenu: (kind: 'liked' | 'playlist' | 'artist' | 'album', id: string, e: React.MouseEvent) => void
  dj?: { on: boolean; onStart: () => void }
  downloads?: { count: number; onOpen: () => void }
  all?: { count: number; onOpen: () => void }
  rail: boolean
  onRail: () => void
}

type Kind = 'playlists' | 'artists' | 'albums'

export default memo(function Library({ liked, playlists, history, followed, active, albums: saved, dj, downloads, all, onLiked, onPlaylist, onArtist, onAlbum, onNew, onMenu, pinned, rail, onRail }: Props) {
  const [kind, setKind] = useState<Kind | null>(null)

  const items = useMemo(() => {
    const recent = new Map<string, number>()
    history.forEach((h, i) => { const k = trackKey(h); if (!recent.has(k)) recent.set(k, i) })
    const A = new Map<string, { name: string; n: number; t: Track; r: number }>()
    const rank = (t: Track) => recent.get(trackKey(t)) ?? 1e4
    for (const t of [...liked, ...playlists.flatMap((p) => p.tracks), ...history]) {
      const a = mainArtist(t.artist)
      const r = rank(t)
      if (a && a !== 'Unknown artist') {
        const e = A.get(a)
        e ? (e.n++, e.r = Math.min(e.r, r), !e.t.art && t.art && (e.t = t)) : A.set(a, { name: a, n: 1, t, r })
      }
    }
    for (const name of followed) {
      const e = A.get(name)
      if (e) e.r = Math.min(e.r, 30)
      else A.set(name, { name, n: 1, r: 30, t: { id: name, provider: 'youtube', title: name, artist: name, durationMs: 0, uri: '' } })
    }
    const top = <T extends { r: number; n: number }>(m: Map<string, T>) => [...m.values()].sort((x, y) => x.r - y.r || y.n - x.n).slice(0, 80)
    type Item = { kind: Kind; key: string; r: number; name?: string; fol?: boolean; node: (imgs: Record<string, string | null>) => ReactNode }
    const out: Item[] = playlists.map((p, i) => {
      const r = Math.min(...p.tracks.map(rank), 20 + i)
      const n = p.remote ? p.count ?? p.tracks.length : p.tracks.length
      return { kind: 'playlists' as const, key: 'p' + p.id, r, node: () => (
        <li key={p.id} title={p.name} className={active === p.id ? 'cur' : ''} onClick={() => onPlaylist(p.id)} onContextMenu={(e) => onMenu('playlist', p.id, e)}>
          <div className="thumb">{p.art ? <img src={img(p.art)} alt="" loading="lazy" /> : p.tracks[0] ? <Art t={p.tracks[0]} /> : <div className="ph blank"><I d={IC.note} size={22} /></div>}</div>
          <div><b>{p.name}</b><span>Playlist · {n} {n === 1 ? 'song' : 'songs'}{p.remote ? ' · Spotify' : ''}</span></div>
        </li>
      ) }
    })
    top(A).forEach((x) => out.push({ kind: 'artists', key: 'a' + x.name, r: x.r, name: x.name, fol: followed.includes(x.name), node: (imgs) => (
      <li key={'a' + x.name} title={x.name} onClick={() => onArtist(x.name)} onContextMenu={(e) => onMenu('artist', x.name, e)}>
        <div className="thumb round"><Art t={{ ...x.t, art: imgs[x.name] ?? undefined }} round /></div>
        <div><b>{x.name}</b><span>Artist</span></div>
      </li>
    ) }))
    saved.forEach((x, i) => {
      const r = Math.min(...history.map((h, j) => (h.album && albumKeyOf(h.album, h.artist) === x.id ? j : 1e4)), 15 + i)
      out.push({ kind: 'albums', key: 'b' + x.id, r, node: () => (
        <li key={'b' + x.id} title={x.title} onClick={() => onAlbum(x)} onContextMenu={(e) => onMenu('album', x.id, e)}>
          <div className="thumb">{x.art ? <img src={img(x.art)} alt="" loading="lazy" /> : <div className="ph blank"><I d={IC.note} size={22} /></div>}</div>
          <div><b>{x.title}</b><span>Album · {x.artist}</span></div>
        </li>
      ) })
    })
    const pin = (k: string) => { const i = pinned.indexOf(k); return i < 0 ? 1e9 : i }
    return out.sort((x, y) => pin(x.key) - pin(y.key) || x.r - y.r)
  }, [liked, playlists, history, followed, active, saved, onMenu, pinned])

  const imgs = useArtistImages(items.flatMap((x) => (x.name ? [x.name] : [])))
  const show = (k: Kind) => !kind || kind === k
  const empty = !playlists.length && !items.length

  return (
    <section className="lib">
      <header>
        <button className="libt" title={rail ? 'Expand your library' : 'Collapse your library'} aria-label={rail ? 'Expand your library' : 'Collapse your library'} onClick={onRail}><I d={IC.lib} /><em>Your Library</em></button>
        <button className="icon" title="Create playlist" aria-label="Create playlist" onClick={onNew}><I d={IC.plus} size={20} /></button>
      </header>
      <div className="pills">
        {(['playlists', 'artists', 'albums'] as const).map((k) => (
          <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(kind === k ? null : k)}>{k[0].toUpperCase() + k.slice(1)}</button>
        ))}
      </div>
      <ul>
        {show('playlists') && (
          <li title="Liked Songs" className={active === 'liked' ? 'cur' : ''} onClick={onLiked} onContextMenu={(e) => onMenu('liked', 'liked', e)}>
            <div className="thumb liked"><I d={IC.heart} size={22} /></div>
            <div><b>Liked Songs</b><span>Playlist · {liked.length} {liked.length === 1 ? 'song' : 'songs'}</span></div>
          </li>
        )}
        {show('playlists') && all && all.count > 0 && (
          <li title="All music" onClick={all.onOpen}>
            <div className="thumb dlthumb"><I d={IC.note} size={22} /></div>
            <div><b>All music</b><span>Everything you have · {all.count} {all.count === 1 ? 'song' : 'songs'}</span></div>
          </li>
        )}
        {show('playlists') && dj && (
          <li title="DJ" className={dj.on ? 'cur' : ''} onClick={dj.onStart}>
            <div className="thumb"><DjLogo /></div>
            <div><b>{dj.on ? 'DJ · on' : 'DJ'}</b><span>{dj.on ? 'Use the DJ button to switch the vibe' : 'Click to start listening'}</span></div>
          </li>
        )}
        {show('playlists') && downloads && downloads.count > 0 && (
          <li title="Downloads" onClick={downloads.onOpen}>
            <div className="thumb dlthumb"><I d={IC.queue} size={22} /></div>
            <div><b>Downloads</b><span>Playlist · {downloads.count} {downloads.count === 1 ? 'song' : 'songs'} · on this computer</span></div>
          </li>
        )}
        {items.filter((x) => (x.kind === 'artists' ? kind === 'artists' || (!kind && x.fol) : show(x.kind))).map((x) => x.node(imgs))}
        {empty && !kind && <li className="none">Like songs and create playlists to fill your library. Artists and albums appear here as you listen.</li>}
      </ul>
    </section>
  )
})

export { trackKey }
