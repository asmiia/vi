import { useEffect, useRef, useState } from 'react'
import type { Track } from '../types'
import { trackKey as key } from '../lib/store'
import { Art, Ex } from './ui'

interface Props {
  seeds: Track[]
  related: (t: Track) => Promise<Track[]>
  onAdd: (t: Track) => void
  onPlay: (t: Track, list: Track[]) => void
}

const SHOWN = 5

export default function Recommended({ seeds, related, onAdd, onPlay }: Props) {
  const [pool, setPool] = useState<Track[]>([])
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const seen = useRef(new Set<string>())
  const sig = seeds.map(key).join('|')

  useEffect(() => { seen.current.clear(); setRound(0) }, [sig])
  useEffect(() => {
    if (!seeds.length) { setPool([]); return }
    let alive = true
    setBusy(true)
    const pick = [...seeds].sort(() => Math.random() - 0.5).slice(0, 3)
    Promise.all(pick.map((t) => related(t).catch(() => [] as Track[]))).then((lists) => {
      if (!alive) return
      const own = new Set(seeds.map(key))
      const out: Track[] = []
      for (let i = 0; out.length < SHOWN * 2; i++) {
        const row = lists.map((l) => l[i]).filter(Boolean)
        if (!row.length) break
        for (const t of row) if (!own.has(key(t)) && !seen.current.has(key(t)) && !out.some((x) => key(x) === key(t))) out.push(t)
      }
      setPool(out.slice(0, SHOWN))
      out.slice(0, SHOWN).forEach((t) => seen.current.add(key(t)))
    }).finally(() => alive && setBusy(false))
    return () => { alive = false }
  }, [sig, round])

  if (!seeds.length || (!pool.length && !busy)) return null
  return (
    <section className="recs">
      <h3>Recommended</h3>
      <p>Based on what's in this playlist</p>
      <div className="recl">
        {pool.map((t) => (
          <div key={key(t)} className="rec" onClick={() => onPlay(t, pool)}>
            <div className="thumb"><Art t={t} /></div>
            <div className="tt"><b>{t.title}<Ex t={t} /></b><small>{t.artist}</small></div>
            <span className="mut al">{t.album || t.title}</span>
            <button className="btn rec-add" onClick={(e) => { e.stopPropagation(); onAdd(t); setPool((p) => p.filter((x) => key(x) !== key(t))) }}>Add</button>
          </div>
        ))}
        {busy && !pool.length && <p className="empty">Finding songs…</p>}
      </div>
      <button className="recmore" disabled={busy} onClick={() => setRound((r) => r + 1)}>Refresh</button>
    </section>
  )
}
