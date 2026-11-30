import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Draws only the rows that are on screen (plus a few above and below) inside the scrolling `.main` panel.
 * A 2,000-song playlist costs about as much as a 40-song one. Every row must be exactly `rowH` px tall.
 */
export default function VirtualRows({ count, rowH, render, overscan = 8 }: { count: number; rowH: number; render: (i: number) => ReactNode; overscan?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ from: 0, to: Math.min(count, 40) })

  useEffect(() => {
    const el = box.current!
    const sc = el.closest('.main') as HTMLElement | null
    if (!sc) { setRange({ from: 0, to: count }); return }
    let raf = 0
    const calc = () => {
      raf = 0
      const y = sc.getBoundingClientRect().top - el.getBoundingClientRect().top // how far the list's top is above the panel's top
      const from = Math.max(0, Math.floor(y / rowH) - overscan)
      const to = Math.min(count, Math.ceil((y + sc.clientHeight) / rowH) + overscan)
      setRange((r) => (r.from === from && r.to === to ? r : { from, to }))
    }
    const kick = () => { raf ||= requestAnimationFrame(calc) }
    calc()
    sc.addEventListener('scroll', kick, { passive: true })
    const ro = new ResizeObserver(kick)
    ro.observe(sc)
    return () => { sc.removeEventListener('scroll', kick); ro.disconnect(); cancelAnimationFrame(raf) }
  }, [count, rowH, overscan])

  const from = Math.min(range.from, count), to = Math.min(range.to, count)
  const rows: ReactNode[] = []
  for (let i = from; i < to; i++) rows.push(render(i))
  return <div ref={box} className="vrows" style={{ paddingTop: from * rowH, paddingBottom: Math.max(0, count - to) * rowH }}>{rows}</div>
}
