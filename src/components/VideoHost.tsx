import { useEffect, useRef } from 'react'

export default function VideoHost({ el }: { el: HTMLVideoElement }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const b = box.current!
    b.appendChild(el)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && document.querySelector<HTMLButtonElement>('.vfull .vexp')?.click()
    addEventListener('keydown', k)
    return () => { removeEventListener('keydown', k); if (el.parentNode === b) b.removeChild(el) }
  }, [el])
  return <div className="vhost" ref={box} />
}
