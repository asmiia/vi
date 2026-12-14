import { useRef } from 'react'
import type { CSSProperties } from 'react'
import { RetryImg, useEdges } from '../components/ui'
import type { Track } from '../types'
import type { Mix } from '../lib/weekly'
import { I, IC } from '../components/icons'
import { img } from '../lib/imgcache'

interface Tile { id: string; title: string; sub: string; hue: number; tracks: Track[]; num?: string }

const HUES = [210, 340, 30, 95, 185, 285, 15]
function tilesOf(radar: Track[], weekly: Track[], mixes: Mix[]): Tile[] {
  return [
    { id: 'weekly', title: 'Discover Weekly', sub: 'New songs picked from what you play', hue: 265, tracks: weekly },
    { id: 'radar', title: 'Release Radar', sub: 'New music from artists you listen to', hue: 160, tracks: radar },
    ...mixes.map((m, i) => ({ id: 'mix' + i, title: m.title, sub: m.sub, hue: HUES[i % HUES.length], tracks: m.tracks, num: /^Daily Mix (\d)/.exec(m.title)?.[1].padStart(2, '0') })),
  ].filter((t) => t.tracks.length)
}

type Open = (title: string, t: Track[]) => void
type Play = (t: Track, ctx: Track[], name: string) => void

function Card({ t, onOpen, onPlay }: { t: Tile; onOpen: Open; onPlay: Play }) {
  const art = t.tracks.find((x) => x.art)?.art
  return (
    <div className="mfy-card" role="button" tabIndex={0} style={{ '--h': t.hue } as CSSProperties}
      onClick={() => onOpen(t.title, t.tracks)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(t.title, t.tracks) }}>
      <div className="mfy-cover">
        {art ? <RetryImg className="mfy-art" src={img(art)} alt="" loading="lazy" /> : <div className="mfy-art blank" />}
        <div className="mfy-tag"><span>{t.num ? 'Daily Mix' : t.title}</span>{t.num && <em>{t.num}</em>}</div>
        <button className="mfy-play" aria-label={'Play ' + t.title} onClick={(e) => { e.stopPropagation(); onPlay(t.tracks[0], t.tracks, t.title) }}><I d={IC.play} size={20} /></button>
      </div>
      <span>{t.sub}</span>
    </div>
  )
}

interface Props { name: string; radar: Track[]; weekly: Track[]; mixes: Mix[]; onOpen: Open; onPlay: Play }

export default function MadeForYou({ name, radar, weekly, mixes, onOpen, onPlay, onAll }: Props & { onAll: () => void }) {
  const tiles = tilesOf(radar, weekly, mixes)
  const row = useRef<HTMLDivElement>(null)
  const go = (d: number) => row.current?.scrollBy({ left: d * row.current.clientWidth * 0.85, behavior: 'smooth' })
  const edges = useEdges(row, [tiles.length])
  if (!tiles.length) return null
  return (
    <section className="shelf mfy">
      <header><div><small>Made for</small><h3>{name || 'you'}</h3></div><span className="shelf-nav"><button className="showall" onClick={onAll}>Show all</button></span></header>
      <div className="shelf-wrap">
      <button className="sarrow l" aria-label="Scroll left" disabled={!edges.left} onClick={() => go(-1)}><I d={IC.back} size={20} /></button>
      <button className="sarrow r" aria-label="Scroll right" disabled={!edges.right} onClick={() => go(1)}><I d={IC.fwd} size={20} /></button>
      <div className="mfy-row" ref={row}>{tiles.map((t) => <Card key={t.id} t={t} onOpen={onOpen} onPlay={onPlay} />)}</div>
      </div>
    </section>
  )
}

export function MadeGrid({ name, radar, weekly, mixes, onOpen, onPlay }: Props) {
  return (
    <section className="mfy-page">
      <h1>Made For {name || 'you'}</h1>
      <div className="mfy-grid">{tilesOf(radar, weekly, mixes).map((t) => <Card key={t.id} t={t} onOpen={onOpen} onPlay={onPlay} />)}</div>
    </section>
  )
}
