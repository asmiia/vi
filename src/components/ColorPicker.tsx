import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const PRESETS = ['#ff2bd6', '#ff3e5f', '#ff7a1a', '#ffd21f', '#a3f03a', '#1ed760', '#14d9c4', '#22b8ff', '#4f6bff', '#8b5cff', '#c084fc', '#ffffff']

const toHsl = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255)
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  const h = d === 0 ? 0 : mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [Math.round((h * 60 + 360) % 360), Math.round(s * 100), Math.round(l * 100)]
}
const toHex = (h: number, s: number, l: number) => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const f = (k: number) => { const n = (k + h / 30) % 12; return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(n - 3, 9 - n, 1)))).toString(16).padStart(2, '0') }
  return '#' + f(0) + f(8) + f(4)
}

export default function ColorPicker({ value, onChange, label }: { value: string; onChange: (hex: string) => void; label?: string }) {
  const [open, setOpen] = useState(false)
  const [hex, setHex] = useState(value)
  const btn = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => setHex(value), [value])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!card.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('mousedown', close, true); addEventListener('keydown', esc)
    return () => { removeEventListener('mousedown', close, true); removeEventListener('keydown', esc) }
  }, [open])
  const ok = /^#[0-9a-f]{6}$/i.test(value)
  const [h, s, l] = toHsl(ok ? value : '#ff2bd6')
  const r = btn.current?.getBoundingClientRect()
  const top = r ? Math.min(r.bottom + 8, innerHeight - 290) : 0
  const left = r ? Math.max(8, Math.min(r.right - 240, innerWidth - 248)) : 0
  const slider = (name: string, v: number, max: number, bg: string, set: (x: number) => void) => (
    <label className="cpk-sl"><span>{name}</span><input type="range" min={0} max={max} value={v} style={{ background: bg }} onChange={(e) => set(Number(e.target.value))} /></label>
  )
  return (
    <>
      <button ref={btn} type="button" className="cpk-sw" aria-label={label ?? 'Pick a color'} style={{ background: value }} onClick={() => setOpen(!open)} />
      {open && createPortal(
        <div ref={card} className="cpk" style={{ top, left }} onMouseDown={(e) => e.stopPropagation()}>
          <div className="cpk-grid">{PRESETS.map((c) => <button key={c} type="button" className={c === value.toLowerCase() ? 'on' : ''} style={{ background: c }} aria-label={c} onClick={() => onChange(c)} />)}</div>
          {slider('Hue', h, 359, 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)', (x) => onChange(toHex(x, s, l)))}
          {slider('Saturation', s, 100, `linear-gradient(90deg, ${toHex(h, 0, l)}, ${toHex(h, 100, l)})`, (x) => onChange(toHex(h, x, l)))}
          {slider('Lightness', l, 100, `linear-gradient(90deg, #000, ${toHex(h, s, 50)}, #fff)`, (x) => onChange(toHex(h, s, x)))}
          <div className="cpk-hex"><i style={{ background: value }} /><input value={hex} spellCheck={false} aria-label="Hex color" onChange={(e) => { setHex(e.target.value); if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toLowerCase()) }} /></div>
        </div>, document.body)}
    </>
  )
}
