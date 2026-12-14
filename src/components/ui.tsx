import { override, useOverrides } from '../lib/overrides'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { Card, ProviderId, Track } from '../types'
import { I, IC } from './icons'
import { useArtistImages } from '../lib/artistImages'
import { img } from '../lib/imgcache'

export const COLORS: Record<string, string> = { youtube: '#ff4444', soundcloud: '#ff7a1a', spotify: '#1db954', apple: '#fa2d48', local: '#6a7bff' }

const PROV: Record<string, JSX.Element> = {
  youtube: <><rect x="2" y="5" width="20" height="14" rx="4.5" /><path d="m10 9 5.5 3-5.5 3z" fill="#fff" /></>,
  soundcloud: <path d="M2 14.5v2m2.5-4v6m2.5-7v7m2.5-8v8M12 9.5v8h6.2a3.3 3.3 0 0 0 .4-6.6A5.5 5.5 0 0 0 12 9.5Z" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="currentColor" />,
  spotify: <><circle cx="12" cy="12" r="10" /><path d="M6.5 9.5c3.7-1.1 7.5-.8 11 1M7 12.7c3.2-.9 6.3-.6 9.2.9M7.6 15.8c2.6-.6 5-.4 7.3.8" stroke="#000" strokeWidth="1.6" strokeLinecap="round" fill="none" /></>,
  apple: <path d="M9 18.5a2.5 2.5 0 1 1-2-2.45V6.5l11-2.5v11.5a2.5 2.5 0 1 1-2-2.45V7.8L9 9.2z" />,
  local: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />,
}

export const ProvIcon = ({ id, size = 20, name }: { id: string; size?: number; name?: string }) => (
  <svg className="pico" width={size} height={size} viewBox="0 0 24 24" fill={COLORS[id]} style={{ color: COLORS[id] }} role="img" aria-label={name ?? id}><title>{name ?? id}</title>{PROV[id]}</svg>
)

export function Danger({ label, armed, onDo, icon }: { label: string; armed: string; onDo: () => void; icon?: boolean }) {
  const [on, setOn] = useState(false)
  const click = () => (on ? (setOn(false), onDo()) : (setOn(true), setTimeout(() => setOn(false), 3000)))
  if (icon && !on) return <button className="icon" title={label} aria-label={label} onClick={click}><I d={IC.trash} size={28} /></button>
  return <button className={'btn' + (on ? ' warn' : '')} onClick={click}>{on ? armed : label}</button>
}

export const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
export const total = (ts: Track[]) => {
  const m = Math.round(ts.reduce((a, t) => a + t.durationMs, 0) / 60000)
  return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`
}
export const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)

export function dominant(src: string): Promise<string | null> {
  return new Promise((res) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      try {
        const c = document.createElement('canvas')
        c.width = c.height = 16
        const x = c.getContext('2d')!
        x.drawImage(img, 0, 0, 16, 16)
        const d = x.getImageData(0, 0, 16, 16).data
        let r = 0, g = 0, b = 0, w = 0
        for (let i = 0; i < d.length; i += 4) {
          const s = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) + 12
          r += d[i] * s; g += d[i + 1] * s; b += d[i + 2] * s; w += s
        }
        r /= w * 255; g /= w * 255; b /= w * 255
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn
        let h = 0
        if (dl) h = mx === r ? ((g - b) / dl) % 6 : mx === g ? (b - r) / dl + 2 : (r - g) / dl + 4
        const l = (mx + mn) / 2
        const s = dl === 0 ? 0 : dl / (1 - Math.abs(2 * l - 1))
        const cl = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
        res(`hsl(${Math.round((h * 60 + 360) % 360)} ${Math.round(cl(s * 1.1, 0.16, 0.7) * 100)}% ${Math.round(cl(l, 0.36, 0.6) * 100)}%)`)
      } catch { res(null) }
    }
    img.onerror = () => res(null)
    img.src = src
  })
}

export function DjLogo({ ring }: { ring?: boolean }) {

  return (
    <svg viewBox="0 0 24 24" className="djlogo" fill={ring ? 'currentColor' : '#c9cddb'} aria-hidden>
      {!ring && <><defs><linearGradient id="djg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2b2e3b" /><stop offset="1" stopColor="#15161d" /></linearGradient></defs><rect width="24" height="24" fill="url(#djg)" /></>}
      <path transform={ring ? undefined : 'translate(4.8 4.8) scale(.6)'} d="M12 1a9 9 0 0 0-9 9v7a3 3 0 0 0 3 3h3v-8H5v-2a7 7 0 0 1 14 0v2h-4v8h3a3 3 0 0 0 3-3v-7a9 9 0 0 0-9-9z" />
    </svg>
  )
}

export const Anon = () => <div className="anon"><I d={IC.user} size={40} /></div>

export function RetryImg({ src, onFail, ...rest }: React.ImgHTMLAttributes<HTMLImageElement> & { src: string; onFail?: () => void }) {
  const [n, setN] = useState(0)
  const [dead, setDead] = useState(false)
  useEffect(() => { setN(0); setDead(false) }, [src])
  return <img {...rest} data-own="" style={dead ? { ...rest.style, visibility: 'hidden' } : rest.style} src={n ? src + (src.includes('?') ? '&' : '?') + 'r=' + n : src} onError={() => { if (n < 3) setTimeout(() => setN((x) => x + 1), 1500 * 2 ** n); else { setDead(true); if (n < 8) setTimeout(() => setN((x) => x + 1), 20000); else onFail?.() } }} />
}

export const Art = memo(function Art({ t: t0, round }: { t: Track; round?: boolean }) {
  const [bad, setBad] = useState<string | null>(null)
  useOverrides()
  const mine = override(t0)?.art
  const t = mine ? { ...t0, art: mine } : t0

  if (t.art && bad !== t.art) { const src = img(t.art); return <RetryImg src={src} alt="" loading="lazy" decoding="async" crossOrigin={src !== t.art ? 'anonymous' : undefined} onFail={() => setBad(t.art!)} style={round ? { borderRadius: '50%' } : undefined} /> }
  if (round) return <Anon />

  return <div className="ph blank artph"><I d={t.provider === 'radio' ? IC.radio : IC.note} size={24} /></div>
})

export function useEdges(row: React.RefObject<HTMLDivElement>, deps: unknown[]) {
  const [edges, setEdges] = useState({ left: false, right: true })
  useEffect(() => {
    const el = row.current
    if (!el) return
    const calc = () => setEdges((e) => {
      const left = el.scrollLeft > 16, right = el.scrollLeft + el.clientWidth < el.scrollWidth - 16
      return e.left === left && e.right === right ? e : { left, right }
    })
    calc()
    el.addEventListener('scroll', calc, { passive: true })
    const ro = new ResizeObserver(calc)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', calc); ro.disconnect() }
  }, deps)
  return edges
}

export const Shelf = memo(function Shelf({ title, tracks, onPlay, onAll, onHover, onMenu, wide, artist }: { title: string; tracks: Track[]; artist?: (t: Track) => React.ReactNode; onPlay: (t: Track) => void; onAll: () => void; wide?: boolean; onHover?: (t: Track | null, around?: Track[]) => void; onMenu?: (t: Track, e: React.MouseEvent) => void }) {
  const row = useRef<HTMLDivElement>(null)
  const go = (d: number) => row.current?.scrollBy({ left: d * row.current.clientWidth * 0.85, behavior: 'smooth' })
  const edges = useEdges(row, [tracks.length])
  return (
    <section className="shelf">
      <header>
        <h3>{title}</h3>
        <span className="shelf-nav">
          <button className="showall" onClick={onAll}>Show all</button>
        </span>
      </header>
      <div className="shelf-wrap">
      <button className="sarrow l" aria-label="Scroll left" disabled={!edges.left} onClick={() => go(-1)}><I d={IC.back} size={20} /></button>
      <button className="sarrow r" aria-label="Scroll right" disabled={!edges.right} onClick={() => go(1)}><I d={IC.fwd} size={20} /></button>
      <div className={'shelf-row' + (wide ? ' wide' : '')} ref={row}>
        {tracks.map((t) => (
          <button key={t.provider + t.id} className="hcard" onClick={() => onPlay(t)} onMouseEnter={() => onHover?.(t, tracks)} onMouseLeave={() => onHover?.(null)} onContextMenu={(e) => onMenu?.(t, e)}>
            <div className="hcover"><Art t={t} /><span className="go"><I d={IC.play} size={20} /></span></div>
            <b>{t.title}<Ex t={t} /></b>
            <span>{artist ? artist(t) : t.artist}</span>
          </button>
        ))}
      </div>
      </div>
    </section>
  )
})

export const CardShelf = memo(function CardShelf({ title, items, onOpen, round, extra, onAll, startAll }: { title: string; items: Card[]; onOpen: (c: Card) => void; round?: boolean; extra?: React.ReactNode; onAll?: () => void; startAll?: boolean }) {
  const row = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState(!!startAll)
  const go = (d: number) => row.current?.scrollBy({ left: d * row.current.clientWidth * 0.85, behavior: 'smooth' })
  const edges = useEdges(row, [items.length, all])
  const imgs = useArtistImages(round ? items.filter((c) => !c.art).map((c) => c.title) : [])
  if (!items.length) return null
  return (
    <section className="shelf">
      <header>
        <h3>{title}</h3>
        <span className="shelf-nav">
          {extra}
          <button className="showall" onClick={() => (onAll ? onAll() : setAll((a) => !a))}>{onAll ? 'Show all' : all ? 'Show less' : `Show all ${items.length}`}</button>
        </span>
      </header>
      <div className="shelf-wrap">
      {!all && <button className="sarrow l" aria-label="Scroll left" disabled={!edges.left} onClick={() => go(-1)}><I d={IC.back} size={20} /></button>}
      {!all && <button className="sarrow r" aria-label="Scroll right" disabled={!edges.right} onClick={() => go(1)}><I d={IC.fwd} size={20} /></button>}
      <div className={'shelf-row' + (round ? ' round' : '') + (all ? ' all' : '')} ref={row}>
        {items.map((c) => (
          <button key={c.id} className="hcard" onClick={() => onOpen(c)}>
            <div className={'hcover' + (round ? ' round' : '')}>{(c.art ?? imgs[c.title]) ? <img src={img((c.art ?? imgs[c.title])!)} alt="" loading="lazy" /> : round ? <Anon /> : <div className="ph blank"><I d={IC.note} size={32} /></div>}</div>
            <b>{c.title}</b>
            <span>{c.sub}</span>
          </button>
        ))}
      </div>
      </div>
    </section>
  )
})

export function useClosing(onClose: () => void, ms = 150): [boolean, () => void] {
  const [closing, setClosing] = useState(false)
  const done = useRef(false)
  const close = useCallback(() => { if (done.current) return; done.current = true; setClosing(true); window.setTimeout(onClose, ms) }, [onClose, ms])
  return [closing, close]
}

export const Ex = ({ t }: { t: { explicit?: boolean } }) => (t.explicit ? <i className="ex" title="Explicit" aria-label="Explicit">E</i> : null)
