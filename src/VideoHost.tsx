import { useEffect, useRef } from 'react'

/** Shows a provider's <video> element here (the same element keeps playing when it moves between the panel and full window). */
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
