import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import type { Lyrics } from '../lib/lyrics'
import { posStore } from '../lib/store'

interface Word { text: string; from: number; to: number }
type Item =
  | { kind: 'line'; i: number; t: number; end: number; text: string; words: Word[]; bg: boolean }
  | { kind: 'gap'; from: number; to: number }

const GAP = 4500

function wordWeight(w: string): number {
  const cjk = (w.match(/[぀-ヿ㐀-鿿가-힯]/g) || []).length
  const syl = (w.replace(/[぀-ヿ㐀-鿿가-힯]/g, '').toLowerCase().match(/[aeiouyáàâäãåéèêëíìîïóòôöõúùûüæœ]+/g) || []).length
  const rest = /[.!?…]$/.test(w) ? 1.2 : /[,;:—-]$/.test(w) ? 0.6 : 0
  return Math.max(1, syl + cjk * 1.4) + (w.length > 7 ? 0.4 : 0) + rest
}

function build(ly: Lyrics): Item[] {
  const out: Item[] = []
  const L = ly.lines
  if (ly.synced && L[0] && L[0].t > GAP) out.push({ kind: 'gap', from: 0, to: L[0].t })
  L.forEach((l, i) => {
    const next = L[i + 1]?.t ?? l.t + 6000
    if (ly.synced && /^[\s♪♫🎵🎶-]*$/.test(l.text)) { out.push({ kind: 'gap', from: l.t, to: next }); return }
    const chars = l.text.length || 1
    const sung = Math.min(next - l.t - 60, Math.max(4000, chars * 200))
    const bg = /^\(.*\)$/.test(l.text.trim())
    const parts = l.text.split(/\s+/).filter(Boolean)
    const weights = parts.map(wordWeight)
    const sum = weights.reduce((a, b) => a + b, 0) || 1
    let acc = l.t
    const words = parts.map((text, k) => { const d = (sung * weights[k]) / sum; const w = { text, from: acc, to: acc + d }; acc += d; return w })
    out.push({ kind: 'line', i, t: l.t, end: l.t + sung, text: l.text, words, bg })
    if (ly.synced && next - (l.t + sung) > GAP && L[i + 1]) out.push({ kind: 'gap', from: l.t + sung, to: next })
  })
  return out
}

export default function LyricLines({ ly, playing, onSeek, size, offset = 0, trans }: { ly: Lyrics; playing: boolean; onSeek: (ms: number) => void; size: 'page' | 'full'; offset?: number; trans?: string[] | null }) {
  const items = useMemo(() => build(ly), [ly])
  const root = useRef<HTMLDivElement>(null)
  const active = useRef(-1)
  const playRef = useRef(playing)
  playRef.current = playing
  const offRef = useRef(offset)
  offRef.current = offset

  useEffect(() => {
    const el = root.current
    if (!el || !ly.synced) return
    let raf = 0
    let lastMs = posStore.get().positionMs
    let stamp = performance.now()
    const rows = [...el.querySelectorAll<HTMLElement>('[data-i]')]
    let wordEls: HTMLElement[] = []
    let lastF: string[] = []
    let lastG = ''
    let lastPos = -1
    let shown = 0

    let scroller: HTMLElement | null = el.parentElement
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    let target: HTMLElement | undefined
    let glideRaf = 0
    let from = 0
    let t0 = 0
    let dur = 400

    const glideStep = (now: number) => {
      if (!scroller || !target) { glideRaf = 0; return }
      const box = scroller.getBoundingClientRect()
      const r = target.getBoundingClientRect()
      const lastBox = rows[rows.length - 1]?.getBoundingClientRect()
      const stop = lastBox ? scroller.scrollTop + lastBox.bottom - box.bottom + box.height * 0.14 : Infinity
      const need = Math.min(scroller.scrollTop + r.top + r.height / 2 - (box.top + box.height / 2), Math.max(stop, 0))
      const k = dur ? Math.max(0, Math.min(1, (now - t0) / dur)) : 1
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2
      scroller.scrollTop = from + (need - from) * e
      glideRaf = k < 1 ? requestAnimationFrame(glideStep) : 0
    }
    const glide = (row?: HTMLElement) => {
      target = row
      if (!row || !scroller) return
      const box = scroller.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      const d = r.top + r.height / 2 - (box.top + box.height / 2)
      from = scroller.scrollTop
      t0 = performance.now()
      dur = Math.abs(d) > scroller.clientHeight ? 0 : Math.max(220, Math.min(520, 320 + Math.abs(d) * 0.3))
      cancelAnimationFrame(glideRaf)
      glideRaf = requestAnimationFrame(glideStep)
    }
    const tick = () => {
      raf = requestAnimationFrame(tick)
      if (document.hidden) return
      const p = posStore.get().positionMs
      const now = performance.now()
      if (p !== lastMs) { lastMs = p; stamp = now }
      let pos = lastMs + (playRef.current ? Math.min(now - stamp, 400) : 0) - offRef.current
      if (playRef.current && pos < shown && shown - pos < 200) pos = shown
      shown = pos
      if (Math.abs(pos - lastPos) < 8 && active.current >= 0) return
      lastPos = pos

      let a = -1
      for (let k = 0; k < items.length; k++) {
        const it = items[k]
        const start = it.kind === 'line' ? it.t : it.from
        if (start <= pos) a = k
        else break
      }
      if (a !== active.current) {
        active.current = a
        rows.forEach((r, k) => {
          const d = a < 0 ? 9 : k - a
          r.dataset.state = d === 0 ? 'on' : d < 0 ? 'past' : 'next'
          r.style.setProperty('--d', String(Math.min(Math.abs(d), 4)))
        })
        glide(rows[a])
        wordEls = [...(rows[a]?.querySelectorAll<HTMLElement>('[data-w]') ?? [])]
        lastF = []
        lastG = ''
      }
      const it = items[a]
      const row = rows[a]
      if (!it || !row) return
      if (it.kind === 'line') {
        wordEls.forEach((w, k) => {
          const wd = it.words[k]
          const f = Math.max(0, Math.min(1, (pos - wd.from) / Math.max(1, wd.to - wd.from))).toFixed(3)
          if (lastF[k] !== f) { lastF[k] = f; w.style.setProperty('--f', f) }
        })
      } else {
        const g = Math.max(0, Math.min(1, (pos - it.from) / Math.max(1, it.to - it.from))).toFixed(3)
        if (g !== lastG) { lastG = g; row.style.setProperty('--g', g) }
      }
    }
    tick()
    return () => { cancelAnimationFrame(raf); cancelAnimationFrame(glideRaf) }
  }, [items, ly.synced])

  if (!ly.synced) {
    return <div className={'lyx plain ' + size}>{ly.lines.map((l, i) => <p key={i} className="lyl">{l.text || '♪'}{trans?.[i] && <span className="lyt">{trans[i]}</span>}</p>)}</div>
  }
  return (
    <div ref={root} className={'lyx ' + size}>
      {items.map((it, k) =>
        it.kind === 'gap' ? (
          <div key={'g' + k} data-i={k} data-state="next" className="lygap" style={{ '--g': 0 } as CSSProperties} aria-hidden>
            <i /><i /><i />
          </div>
        ) : (
          <p key={k} data-i={k} data-state="next" className={'lyl' + (it.bg ? ' bgv' : '')} onClick={() => onSeek(it.t + offset)}>
            {it.words.map((w, wi) => <span key={wi} data-w className="lyw" style={{ '--f': 0 } as CSSProperties}>{w.text}{' '}</span>)}
            {it.words.length === 0 && '♪'}
            {trans?.[it.i] && <span className="lyt">{trans[it.i]}</span>}
          </p>
        ),
      )}
    </div>
  )
}
