import { useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { I, IC } from './icons'

interface Props {
  name: string
  img: string
  onName: (n: string) => void
  onImg: (dataUrl: string) => void
  line: string // e.g. "6 songs · 17 min listened"
  children?: ReactNode // everything under the header, laid out like an artist page
}

/** Your picture, shrunk to 256 px and kept as a small data URL in the settings (no files to manage). */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const im = new Image()
    im.onload = () => {
      const s = Math.min(im.width, im.height)
      const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 })
      c.getContext('2d')!.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 256, 256)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.85))
    }
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')) }
    im.src = url
  })
}

/** The same header as an artist page (picture, "Profile", big name, one info line), with a name you can edit and a picture you can change. */
export default function ProfilePage({ name, img, onName, onImg, line, children }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(name)
  const commit = () => { const n = draft.trim() || 'You'; setDraft(n); onName(n) }
  return (
    <>
      <section className="ahero prof" style={{ '--hero-art': img ? `url("${img}")` : 'none' } as CSSProperties}>
        <div className="aav">
          <button className="prof-pic" title="Choose a photo" aria-label="Choose a photo" onClick={() => file.current?.click()}>
            {img ? <img src={img} alt="" /> : <I d={IC.user} size={96} />}
            <em>Choose a photo</em>
          </button>
          {img && <button className="prof-x" title="Remove photo" aria-label="Remove photo" onClick={() => onImg('')}><I d={IC.x} size={14} /></button>}
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) shrink(f).then(onImg).catch(() => {}) }} />
        </div>
        <div className="ainfo">
          <span className="eyebrow">Profile</span>
          <h1><input className="prof-name" value={draft} maxLength={40} spellCheck={false} aria-label="Your name" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></h1>
          <p>{line}</p>
        </div>
      </section>
      {children}
    </>
  )
}
