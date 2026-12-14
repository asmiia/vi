import { useState } from 'react'
import type { Track } from '../types'
import { I, IC } from './icons'
import { trackKey, type Playlist } from '../lib/store'
import { useClosing } from './ui'

interface Props {
  track: Track
  x: number
  y: number
  playlists: Playlist[]
  liked: boolean
  onLike: () => void
  onToggle: (id: string) => void
  onCreate: (name: string) => void
  onClose: () => void
}

export default function PlaylistMenu({ track, x, y, playlists, liked, onLike, onToggle, onCreate, onClose: onGone }: Props) {
  const [closing, onClose] = useClosing(onGone, 110)
  const [name, setName] = useState('')
  const left = Math.max(8, Math.min(x, window.innerWidth - 260))
  const top = Math.max(8, Math.min(y, window.innerHeight - 340))
  const make = () => { if (name.trim()) { onCreate(name.trim()); setName('') } }
  return (
    <div className={'pmask' + (closing ? ' closing' : '')} onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose() }}>
      <div className="pmenu" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()}>
        <p>Add to</p>
        <button onClick={onLike}><span className="pl liked"><I d={IC.heart} size={14} /></span>Liked Songs{liked && <I d={IC.check} size={16} />}</button>
        <div className="plist">
          {playlists.map((p) => (
            <button key={p.id} onClick={() => onToggle(p.id)}>
              <span className="pl"><I d={IC.note} size={14} /></span>{p.name}{p.remote && <small className="spt">Spotify</small>}
              {p.tracks.some((t) => trackKey(t) === trackKey(track)) && <I d={IC.check} size={16} />}
            </button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); make() }}>
          <input placeholder="New playlist" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" disabled={!name.trim()}>Create</button>
        </form>
      </div>
    </div>
  )
}
