import { useState } from 'react'
import type { Provider, ProviderId, Track } from '../types'
import { importFromUrl, resolveTracks } from '../lib/migrate'
import { loadSettings } from '../lib/settings'
import Brand from './Brand'
import Select from './Select'
import { useClosing } from './ui'

export default function ImportDialog({ providers, onImport, onClose: onGone, onError }: {
  providers: Provider[]
  onImport: (name: string, tracks: Track[], art?: string) => void
  onClose: () => void
  onError: (m: string) => void
}) {
  const [closing, onClose] = useClosing(onGone, 160)
  const [url, setUrl] = useState('')
  const [target, setTarget] = useState<ProviderId>(providers.find((p) => p.id === 'youtube')?.id ?? providers[0]?.id ?? 'youtube')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const run = async () => {
    if (!url.trim()) return
    setBusy(true)
    setStatus('Fetching…')
    try {
      const imported = await importFromUrl(url.trim(), loadSettings())
      setStatus(`${imported.tracks.length} tracks found. Resolving to ${providers.find((p) => p.id === target)?.name ?? target}…`)
      const resolved = await resolveTracks(imported.tracks, String(target), providers.map((p) => ({ id: p.id, search: p.search.bind(p) })))
      onImport(imported.name, resolved, imported.art)
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  return (
    <div className={'imask' + (closing ? ' closing' : '')} onMouseDown={() => !busy && onClose()}>
      <div className="idlg" role="dialog" aria-label="Import a playlist" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose() }}>
        <h3>Import a playlist</h3>
        <p>Paste a public playlist or album link and Vi finds every song on the service you pick.</p>
        <div className="isrc">
          {(['spotify', 'youtube', 'soundcloud', 'apple'] as const).map((id) => <span key={id} title={id}><Brand id={id} size={30} /></span>)}
          <small>Spotify, YouTube / YouTube Music, SoundCloud, Apple Music, Deezer</small>
        </div>
        <label className="ifield">
          <span>Playlist link</span>
          <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} placeholder="https://…" spellCheck={false} disabled={busy} />
        </label>
        <div className="ifield">
          <span>Find the songs on</span>
          <Select label="Find the songs on" value={String(target)} options={providers.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => setTarget(v as ProviderId)} />
        </div>
        {status && <div className="istatus"><i className="ispin" />{status}</div>}
        <div className="ifoot">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn pri" onClick={run} disabled={busy || !url.trim()}>{busy ? 'Importing…' : 'Import'}</button>
        </div>
      </div>
    </div>
  )
}
