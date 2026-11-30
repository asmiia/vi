import { useEffect, useRef, useState } from 'react'
import { rust } from './native'
import { fmt } from './ui'
import { I, IC } from './icons'

/** Pick a part of a song on its waveform and save it as a new WAV. The original file is never changed. */
export default function AudioEditor({ path, title, onClose, onSaved }: { path: string; title: string; onClose: () => void; onSaved: (p: string) => void }) {
  const cv = useRef<HTMLCanvasElement>(null)
  const [wave, setWave] = useState<{ peaks: number[]; durationMs: number } | null>(null)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState<[number, number]>([0, 1]) // fractions of the song
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const drag = useRef<'a' | 'z' | 'new' | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => {
    let alive = true
    rust<{ peaks: number[]; durationMs: number }>('wave_peaks', { path, buckets: 700 }).then((w) => alive && setWave(w)).catch((e) => alive && setErr(typeof e === 'string' ? e : String(e)))
    return () => { alive = false; clearTimeout(timer.current); rust('local_pause').catch(() => {}) }
  }, [path])

  useEffect(() => {
    const c = cv.current
    if (!c || !wave) return
    const dpr = devicePixelRatio || 1
    const w = c.clientWidth, h = c.clientHeight
    c.width = w * dpr; c.height = h * dpr
    const x = c.getContext('2d')!
    x.scale(dpr, dpr)
    x.clearRect(0, 0, w, h)
    const n = wave.peaks.length
    const css = getComputedStyle(document.documentElement)
    const accent = css.getPropertyValue('--accent').trim() || '#1ed760'
    for (let i = 0; i < n; i++) {
      const f = i / n
      const inside = f >= sel[0] && f <= sel[1]
      x.fillStyle = inside ? accent : 'rgba(255,255,255,.28)'
      const bh = Math.max(2, wave.peaks[i] * (h - 8))
      x.fillRect((i / n) * w, (h - bh) / 2, Math.max(1, w / n - 1), bh)
    }
    x.fillStyle = '#fff'
    for (const f of sel) x.fillRect(f * w - 1, 0, 2, h)
  }, [wave, sel])

  const at = (e: React.PointerEvent) => { const r = cv.current!.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) }
  const down = (e: React.PointerEvent) => {
    const f = at(e)
    const near = (v: number) => Math.abs(v - f) < 0.015
    drag.current = near(sel[0]) ? 'a' : near(sel[1]) ? 'z' : 'new'
    if (drag.current === 'new') setSel([f, f])
    cv.current!.setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    if (!drag.current) return
    const f = at(e)
    setSel((s) => (drag.current === 'a' ? [Math.min(f, s[1]), s[1]] : drag.current === 'z' ? [s[0], Math.max(f, s[0])] : [Math.min(f, s[0]), Math.max(f, s[0])]))
  }
  const up = () => { drag.current = null; setSel((s) => [Math.min(s[0], s[1]), Math.max(s[0], s[1])]) }

  const ms = (f: number) => Math.round(f * (wave?.durationMs ?? 0))
  const preview = async () => {
    clearTimeout(timer.current)
    try {
      await rust('local_play', { path })
      await rust('local_seek', { ms: ms(sel[0]) })
      timer.current = setTimeout(() => { rust('local_pause').catch(() => {}) }, Math.max(300, ms(sel[1]) - ms(sel[0])))
    } catch (e) { setErr(String(e)) }
  }
  const save = async () => {
    setBusy(true); setErr(''); setDone('')
    try { const out = await rust<string>('export_region', { path, startMs: ms(sel[0]), endMs: ms(sel[1]) }); setDone(out); onSaved(out) } catch (e) { setErr(typeof e === 'string' ? e : String(e)) }
    setBusy(false)
  }

  return (
    <div className="pmask aemask" onMouseDown={onClose}>
      <div className="pdialog aedlg" role="dialog" aria-label="Audio editor" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Edit audio</h3>
        <p>{title}. Drag over the waveform to choose a part (drag its edges to adjust). Saving makes a new WAV next to the original, which stays untouched.</p>
        {!wave && !err && <p className="aeload">Reading the song…</p>}
        {err && <p className="perr">{err}</p>}
        {wave && (
          <>
            <canvas ref={cv} className="aewave" onPointerDown={down} onPointerMove={move} onPointerUp={up} />
            <div className="aeinfo">
              <span>Start {fmt(ms(sel[0]))}</span>
              <span>Length {fmt(ms(sel[1]) - ms(sel[0]))}</span>
              <span>End {fmt(ms(sel[1]))}</span>
            </div>
          </>
        )}
        {done && <p className="aedone">Saved: {done}</p>}
        <div className="pdfoot">
          <button className="btn" onClick={() => setSel([0, 1])} disabled={!wave}>Select all</button>
          <button className="btn" onClick={preview} disabled={!wave}><I d={IC.play} size={14} /> Preview</button>
          <button className="btn pri" onClick={save} disabled={!wave || busy || sel[1] - sel[0] < 0.002}>{busy ? 'Saving…' : 'Save selection as WAV'}</button>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
