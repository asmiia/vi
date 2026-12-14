import { useEffect, useRef, useState } from 'react'
import { useClosing } from './ui'

export interface CtxItem { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; line?: boolean }

export default function ContextMenu({ x, y, items, onClose: onGone }: { x: number; y: number; items: CtxItem[]; onClose: () => void }) {
  const [closing, onClose] = useClosing(onGone, 110)
  const box = useRef<HTMLUListElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useEffect(() => {
    const r = box.current!.getBoundingClientRect()
    setPos({ left: Math.max(8, Math.min(x, innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, innerHeight - r.height - 8)) })
    box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const k = (e: KeyboardEvent) => {
      const bs = [...(box.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
      const i = bs.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowDown') { e.preventDefault(); bs[(i + 1) % bs.length]?.focus() }
      else if (e.key === 'ArrowUp') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length]?.focus() }
    }
    addEventListener('keydown', k)
    addEventListener('blur', onClose)
    return () => { removeEventListener('keydown', k); removeEventListener('blur', onClose) }
  }, [x, y])
  return (
    <div className={'pmask' + (closing ? ' closing' : '')} onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose() }}>
      <ul ref={box} className="ctxmenu" role="menu" style={pos} onMouseDown={(e) => e.stopPropagation()}>
        {items.map((it, i) => (
          <li key={i} role="none" className={it.line ? 'line' : ''}>
            {!it.line && <button role="menuitem" disabled={it.disabled} className={it.danger ? 'danger' : ''} onClick={() => { onClose(); it.onClick() }}>{it.label}</button>}
          </li>
        ))}
      </ul>
    </div>
  )
}
