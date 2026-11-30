import { useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { I, IC } from './icons'

type Opt = string | { value: string; label: string }

/** A dropdown that looks like the rest of the app (the browser's own list can't be styled). */
export default function Select({ value, options, onChange, label, className = '' }: { value: string; options: Opt[]; onChange: (v: string) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; w: number }>({ left: 0, w: 0 })
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
  const cur = opts.find((o) => o.value === value)

  const show = () => {
    const r = btn.current!.getBoundingClientRect()
    const h = Math.min(opts.length * 38 + 12, 320)
    const up = r.bottom + h > innerHeight - 8 && r.top > h
    setAt({ left: Math.max(8, Math.min(r.left, innerWidth - Math.max(r.width, 200) - 8)), w: r.width, ...(up ? { bottom: innerHeight - r.top + 6 } : { top: r.bottom + 6 }) })
    setOpen(true)
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus())
  }
  const pick = (v: string) => { setOpen(false); btn.current?.focus(); if (v !== value) onChange(v) }
  const key = (e: KeyboardEvent) => {
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, i - 1)]?.focus() }
    else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.current?.focus() }
  }
  return (
    <>
      <button ref={btn} type="button" className={'sel ' + className} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); show() } }}>
        <span>{cur?.label ?? value}</span><I d={IC.chevd} size={16} />
      </button>
      {open && createPortal(
        <div className="pmask" onMouseDown={() => setOpen(false)} onContextMenu={(e) => { e.preventDefault(); setOpen(false) }}>
          <ul ref={list} role="listbox" className="selmenu" style={{ left: at.left, top: at.top, bottom: at.bottom, minWidth: at.w }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={key}>
            {opts.map((o) => (
              <li key={o.value} role="presentation">
                <button type="button" role="option" aria-selected={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => pick(o.value)}>
                  <span>{o.label}</span>{o.value === value && <I d={IC.check} size={16} />}
                </button>
              </li>
            ))}
          </ul>
        </div>,
        document.body
      )}
    </>
  )
}
