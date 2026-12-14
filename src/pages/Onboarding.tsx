import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { Provider } from '../types'
import type { Settings } from '../lib/settings'
import Brand from '../components/Brand'

const SEEN = 'vi.onboarded'

export const needsOnboarding = () => { try { return !localStorage.getItem(SEEN) } catch { return false } }

const STEPS = 6
const Switch = ({ on, set }: { on: boolean; set: (v: boolean) => void }) => <button role="switch" aria-checked={on} className={'switch' + (on ? ' on' : '')} onClick={() => set(!on)}><i /></button>
const Row = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => <div className="onb-row"><div><b>{title}</b>{hint && <small>{hint}</small>}</div>{children}</div>

const ACCENTS = ['', '#1ed760', '#ff2d8a', '#7b5cff', '#00b8ff', '#ff8a00', '#ffd400']
const TIPS: [string, string][] = [
  ['Ctrl K  or  /', 'Search from anywhere'],
  ['Space · ← → · M · L · Q', 'Play, skip, mute, like, queue: single keys'],
  ['Right-click', 'Songs, library items and your picture have menus'],
  ['Your picture', 'Right-click it for a private session'],
]

interface Props {
  settings: Settings
  set: (p: Partial<Settings>) => void
  providers: Provider[]
  onConnect: (p: Provider) => void | Promise<void>
  onImport: () => void
  onClose: () => void
}

export default function Onboarding({ settings: s, set, providers, onConnect, onImport, onClose }: Props) {
  const [i, setI] = useState(0)
  const [leaving, setLeaving] = useState(false)
  const [busy, setBusy] = useState('')
  const last = STEPS - 1
  const done = (then?: () => void) => { try { localStorage.setItem(SEEN, '1') } catch { } setLeaving(true); window.setTimeout(() => { onClose(); then?.() }, 260) }
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return; if (e.key === 'ArrowRight' || e.key === 'Enter') setI((x) => Math.min(last, x + 1)); else if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1)) }
    addEventListener('keydown', k); return () => removeEventListener('keydown', k)
  }, [last])

  const steps: { title: string; sub: string; body: ReactNode }[] = [
    {
      title: 'Welcome to Vi', sub: 'Free, open source and private: no ads, no tracking, no account with us.',
      body: <>
        <div className="onb-chips">{['Free', 'No ads', 'No tracking', 'Open source', 'Works offline'].map((t) => <span key={t}>{t}</span>)}</div>
        <label className="onb-field"><span>What should we call you?</span><input autoFocus value={s.profileName === 'You' ? '' : s.profileName} placeholder="Your name" maxLength={24} onChange={(e) => set({ profileName: e.target.value || 'You' })} onKeyDown={(e) => { if (e.key === 'Enter') setI(1) }} /></label>
        <p className="onb-note">It shows on your profile and on the “Made for you” lists Vi puts together from what you play.</p>
      </>,
    },
    {
      title: 'Choose your look', sub: 'Light, dark or follow your system, with the colour you like. You can change all of this any time.',
      body: <>
        <div className="onb-themes">{([['auto', 'Auto'], ['dark', 'Dark'], ['light', 'Light']] as const).map(([v, l]) => <button key={v} className={'onb-theme ' + v + (s.theme === v ? ' on' : '')} onClick={() => set({ theme: v })}><i /><span>{l}</span></button>)}</div>
        <Row title="Accent colour" hint="Follow the playing cover or use one colour everywhere">
          <div className="onb-sw-row">{ACCENTS.map((a) => <button key={a || 'cover'} className={'onb-dot' + (s.accent === a ? ' on' : '')} aria-label={a || 'Follow the cover'} title={a || 'Follow the cover'} style={a ? { background: a } : undefined} onClick={() => set({ accent: a })}>{!a && 'A'}</button>)}</div>
        </Row>
      </>,
    },
    {
      title: 'Connect your music', sub: 'YouTube and SoundCloud work right away. Connect the rest if you want them in the same library.',
      body: <div className="onb-src">
        {providers.map((p) => {
          const on = p.connected(), open = p.id === 'youtube' || p.id === 'soundcloud'
          return (
            <div key={p.id} className="onb-srow">
              <Brand id={p.id} size={36} />
              <div><b>{p.name}</b><small>{open ? 'Ready, nothing to sign in to' : p.id === 'local' ? 'Songs saved on this computer' : on ? 'Connected' : 'Sign in to use your library'}</small></div>
              {open || on ? <span className="onb-ok">✓ {open ? 'Ready' : 'Connected'}</span>
                : <button className="btn" disabled={busy === p.id} onClick={() => { setBusy(p.id); void Promise.resolve(onConnect(p)).finally(() => setBusy('')) }}>{p.id === 'local' ? 'Add a folder' : 'Connect'}</button>}
            </div>
          )
        })}
      </div>,
    },
    {
      title: 'Make it yours', sub: 'The things people usually turn on first. Each one lives in Settings if you change your mind.',
      body: <>
        <Row title="Show on Discord" hint="What you’re playing, as Rich Presence"><Switch on={s.discord} set={(discord) => set({ discord })} /></Row>
        <Row title="Synced lyrics" hint="A preview in the side panel, full screen when you want it"><Switch on={s.lyrics} set={(lyrics) => set({ lyrics })} /></Row>
        <Row title="Music videos" hint="Show the official video instead of the cover (YouTube)"><Switch on={s.video} set={(video) => set({ video })} /></Row>
        <Row title="Keep playing" hint="Start the next song when one ends"><Switch on={s.autoplay} set={(autoplay) => set({ autoplay })} /></Row>
        <Row title="Crossfade" hint="Blend one song into the next">
          <div className="seg2">{[0, 3, 6, 10].map((n) => <button key={n} className={s.crossfade === n ? 'on' : ''} onClick={() => set({ crossfade: n })}>{n ? n + ' s' : 'Off'}</button>)}</div>
        </Row>
      </>,
    },
    {
      title: 'Bring your playlists', sub: 'Paste a link to a playlist or album from Spotify, YouTube, SoundCloud, Apple Music or Deezer. Vi finds every song.',
      body: <>
        <div className="onb-brands">{(['spotify', 'youtube', 'soundcloud', 'apple'] as const).map((id) => <Brand key={id} id={id} size={52} />)}</div>
        <button className="btn pri" onClick={() => done(onImport)}>Import a playlist now</button>
        <p className="onb-note">Or skip this: it’s always under Import in the sidebar.</p>
      </>,
    },
    {
      title: 'You’re all set', sub: 'A few things worth knowing, then it’s all yours.',
      body: <>
        <div className="onb-tips">{TIPS.map(([k, t]) => <div key={k}><kbd>{k}</kbd><span>{t}</span></div>)}</div>
        <button className="btn pri onb-big" onClick={() => done()}>Start listening</button>
      </>,
    },
  ]
  const st = steps[i]

  return (
    <div className={'onb' + (leaving ? ' leaving' : '')} role="dialog" aria-label="Welcome to Vi">
      <div className="onb-win">
        <header className="onb-bar"><span>Welcome to Vi · Setup</span><button className="onb-skip" onClick={() => done()}>Skip</button></header>
        <div className="onb-scroll" key={i}>
          {i === 0 ? <div className="onb-hero"><img src="/logo.png" alt="" draggable={false} /><h1>Welcome to Vi</h1><p>One player for YouTube, SoundCloud, Spotify, Apple Music and your own files. Free, open source and private.</p></div>
            : <><h2>{st.title}</h2><p className="onb-sub">{st.sub}</p></>}
          <div className="onb-body">{st.body}</div>
        </div>
        <footer className="onb-foot">
          <div className="onb-dots">{Array.from({ length: STEPS }, (_, k) => <i key={k} className={k === i ? 'on' : k < i ? 'past' : ''} onClick={() => setI(k)} />)}</div>
          <div className="onb-nav">
            {i > 0 && <button className="btn" onClick={() => setI(i - 1)}>Back</button>}
            {i < last && <button className="btn pri" onClick={() => setI(i + 1)}>{i === 0 ? 'Get started' : 'Continue'}</button>}
          </div>
        </footer>
      </div>
    </div>
  )
}
