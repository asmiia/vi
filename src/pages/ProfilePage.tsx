import { useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { I, IC } from '../components/icons'

interface Props {
  name: string
  img: string
  onName: (n: string) => void
  onImg: (dataUrl: string) => void
  banner: string
  onBanner: (dataUrl: string) => void
  line: string
  children?: ReactNode
}

function wide(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const im = new Image()
    im.onload = () => {
      const k = Math.min(1, 1600 / im.width)
      const c = Object.assign(document.createElement('canvas'), { width: Math.round(im.width * k), height: Math.round(im.height * k) })
      c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.86))
    }
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')) }
    im.src = url
  })
}

function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const im = new Image()
    im.onload = () => {
      const s = Math.min(im.width, im.height)
      const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 })
      c.getContext('2d')!.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 256, 256)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/png'))
    }
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')) }
    im.src = url
  })
}

export default function ProfilePage({ name, img, onName, onImg, banner, onBanner, line, children }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const bfile = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(name)
  const commit = () => { const n = draft.trim() || 'You'; setDraft(n); onName(n) }
  return (
    <>
      <section className={'ahero prof' + (banner ? ' hasbanner' : '')} style={{ '--hero-art': banner ? `url("${banner}")` : img ? `url("${img}")` : 'none' } as CSSProperties}>
        <div className="prof-bbtns">
          <button className="btn" onClick={() => bfile.current?.click()}>{banner ? 'Change banner' : 'Add banner'}</button>
          {banner && <button className="btn" onClick={() => onBanner('')}>Remove</button>}
          <input ref={bfile} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) wide(f).then(onBanner).catch(() => {}) }} />
        </div>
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
