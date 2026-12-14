import { useEffect, useState } from 'react'
import ColorPicker from '../components/ColorPicker'
import type { CSSProperties, ReactNode } from 'react'
import type { Provider, ProviderId } from '../types'
import type { Settings as S } from '../lib/settings'
import { isTauri, rust } from '../lib/native'
import { startLogin, finishLogin } from '../lib/lastfm'
import { checkForUpdate } from '../lib/updater'
import EqPanel from '../components/EqPanel'
import Select from '../components/Select'
import YouTubeSignIn from '../components/YouTubeSignIn'
import { FX_PRESETS } from '../lib/eq'
import { FONTS } from '../lib/theme'
import { AI_PRESETS, aiIntro, say, ttsDefaults, voices } from '../lib/dj'
import { listen } from '@tauri-apps/api/event'
import { exportBackup, importBackup } from '../lib/backup'
import { I, IC } from '../components/icons'
import { pluginInfo, setPluginEnabled } from '../lib/plugins'
import { Danger } from '../components/ui'

interface Props {
  s: S
  set: (p: Partial<S>) => void
  providers: Provider[]
  colors: Record<string, string>
  historyCount: number
  onConnect: (p: Provider) => void
  onDisconnect: (p: Provider) => void
  onClearHistory: () => void
  onReset: () => void
}

const Row = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <div className="srow">
    <div><b>{title}</b>{hint && <span>{hint}</span>}</div>
    {children}
  </div>
)

const Switch = ({ on, set }: { on: boolean; set: (v: boolean) => void }) => (
  <button role="switch" aria-checked={on} className={'switch' + (on ? ' on' : '')} onClick={() => set(!on)}><i /></button>
)

function Seg<T extends string>({ value, options, set }: { value: T; options: readonly (readonly [T, string])[]; set: (v: T) => void }) {
  return (
    <div className="seg2">
      {options.map(([v, label]) => <button key={v} className={value === v ? 'on' : ''} onClick={() => set(v)}>{label}</button>)}
    </div>
  )
}

export default function Settings({ s, set, providers, colors, historyCount, onConnect, onDisconnect, onClearHistory, onReset }: Props) {
  const redirect = isTauri ? 'http://127.0.0.1:8888/callback' : location.origin + '/'
  const [aiTest, setAiTest] = useState('')
  const [ver, setVer] = useState('')
  const [lfTok, setLfTok] = useState('')
  const [fontList, setFontList] = useState<string[]>([])
  useEffect(() => {
    if (s.themeFont !== 'custom' || fontList.length) return
    ;(async () => {
      let l: string[] = []
      try { l = isTauri ? await rust<string[]>('list_fonts') : [] } catch { }
      if (!l.length) { try { l = [...new Set(((await (window as any).queryLocalFonts?.()) ?? []).map((f: { family: string }) => f.family))] as string[] } catch { } }
      setFontList(l)
    })()
  }, [s.themeFont])
  useEffect(() => { if (isTauri) import('@tauri-apps/api/app').then((m) => m.getVersion()).then(setVer).catch(() => {}) }, [])
  const [dlDir, setDlDir] = useState('')
  useEffect(() => { if (isTauri) rust<string>('downloads_dir', { dir: s.downloadDir || null }).then(setDlDir).catch(() => {}) }, [s.downloadDir])
  const [tts, setTts] = useState<{ supported: boolean; engine: boolean; voices: { id: string; label: string; installed: boolean }[] } | null>(null)
  const [ttsBusy, setTtsBusy] = useState('')
  const [ttsErr, setTtsErr] = useState('')
  const refreshTts = () => rust<NonNullable<typeof tts>>('tts_status').then(setTts).catch(() => {})
  const [kok, setKok] = useState<{ supported: boolean; engine: boolean; model: boolean; hq: boolean; voices: { id: string; label: string }[] } | null>(null)
  const refreshKok = () => rust<NonNullable<typeof kok>>('kokoro_status').then(setKok).catch(() => {})
  useEffect(() => {
    if (!isTauri || !s.dj || (s.djEngine !== 'natural' && s.djEngine !== 'kokoro')) return
    void (s.djEngine === 'kokoro' ? refreshKok() : refreshTts())
    const un = listen<{ what: string; pct: number }>('tts-progress', (e) => setTtsBusy(e.payload.what === 'done' ? '' : `${e.payload.what} ${e.payload.pct}%`))
    return () => { un.then((f) => f()) }
  }, [s.dj, s.djEngine])
  return (
    <div className="settings">
      <section>
        <h3>Appearance</h3>
        <Row title="Theme" hint="Follow your system or pick one">
          <Seg value={s.theme} set={(theme) => set({ theme })} options={[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]} />
        </Row>
        <Row title="Accent color" hint="Follow the playing cover, or use one color everywhere">
          <Seg value={s.accent ? 'fixed' : 'cover'} set={(v) => set({ accent: v === 'cover' ? '' : s.accent || '#1ed760' })} options={[['cover', 'Cover'], ['fixed', 'Fixed']]} />
          {s.accent && <ColorPicker value={s.accent} label="Accent color" onChange={(accent) => set({ accent })} />}
        </Row>
        <Row title="Interface size" hint="Zoom everything. Ctrl +, Ctrl -, Ctrl 0 work anywhere">
          <ScaleSlider value={s.scale} set={(scale) => set({ scale })} />
          <button className="btn" onClick={() => set({ scale: 100 })} disabled={s.scale === 100}>Reset</button>
        </Row>
        <Row title="Background cover" hint="A frosted cover behind the app. It only shows through when you lower the panel opacity below (both themes start with solid panels)">
          <input className="slider" type="range" min={0} max={100} value={s.bg} style={{ '--p': s.bg + '%' } as CSSProperties}
            onChange={(e) => set({ bg: Number(e.target.value) })} />
        </Row>
        <Row title="Compact lists" hint="Tighter rows, more songs on screen"><Switch on={s.compact} set={(compact) => set({ compact })} /></Row>
        <Row title="Reduce motion" hint="Turn off animations and transitions"><Switch on={s.reduceMotion} set={(reduceMotion) => set({ reduceMotion })} /></Row>
        <Row title="Font" hint="Any font installed on your computer works under Other">
          <Select label="Font" value={s.themeFont} options={Object.entries(FONTS).map(([value, f]) => ({ value, label: f.label, font: f.css || undefined }))} onOpen={() => Object.values(FONTS).forEach((f) => f.load?.().catch(() => {}))} onChange={(themeFont) => set({ themeFont })} />
          {s.themeFont === 'custom' && <><input className="mini" list="vi-fonts" spellCheck={false} placeholder="Start typing a font" value={s.themeFontCustom} onChange={(e) => set({ themeFontCustom: e.target.value })} /><datalist id="vi-fonts">{fontList.map((f) => <option key={f} value={f} />)}</datalist></>}
        </Row>
        <Row title="Panel opacity" hint="Lower it to let the background show through the panels">
          <output>{s.themeOpacity}%</output>
          <input className="slider" type="range" min={0} max={100} value={s.themeOpacity} style={{ '--p': s.themeOpacity + '%' } as CSSProperties} onChange={(e) => set({ themeOpacity: Number(e.target.value) })} />
        </Row>
        <Row title="Frosted glass" hint="Blur what is behind the panels (0 = the theme's own)">
          <output>{s.themeBlur}px</output>
          <input className="slider" type="range" min={0} max={60} value={s.themeBlur} style={{ '--p': (s.themeBlur / 60) * 100 + '%' } as CSSProperties} onChange={(e) => set({ themeBlur: Number(e.target.value) })} />
        </Row>
        <Row title="Color wash on the main panel" hint="The cover-colored glow at the top of the main panel"><Switch on={s.panelTint !== false} set={(panelTint) => set({ panelTint })} /></Row>
        <Row title="Animated mesh background" hint="A slow gradient built from the cover colors behind the app. Works best with a lower panel opacity."><Switch on={s.themeMesh} set={(themeMesh) => set({ themeMesh })} /></Row>
        <div className="field csse">
          <label htmlFor="csse">Custom CSS</label>
          <textarea id="csse" spellCheck={false} rows={12} placeholder={'/* Your CSS, applied live. For example: */\n.hcover { border-radius: 24px; }\n:root { --accent: #ff7a45; }'} value={s.customCss} onChange={(e) => set({ customCss: e.target.value })} />
          <div className="csse-bar">
            <small>{s.customCss.length.toLocaleString()} characters. Handy variables: <code>--tint</code> <code>--accent</code> <code>--ink</code> <code>--panel</code> <code>--surface</code> <code>--font</code></small>
            <span>
              {[['Square corners', '*, *::before, *::after { border-radius: 0 !important; }'], ['Bigger lyrics', ':root { --ly: clamp(34px, 4vw, 56px); } .lyx { --ly: clamp(34px, 4vw, 56px); }'], ['Hide scrollbars', '* { scrollbar-width: none; } ::-webkit-scrollbar { display: none; }']].map(([l, c]) => (
                <button key={l} className="btn" onClick={() => set({ customCss: (s.customCss.trim() ? s.customCss.trimEnd() + '\n\n' : '') + '/* ' + l + ' */\n' + c + '\n' })}>{l}</button>
              ))}
              <button className="btn" disabled={!s.customCss} onClick={() => set({ customCss: '' })}>Clear</button>
            </span>
          </div>
        </div>
      </section>

      <section>
        <h3>Audio</h3>
        <EqPanel inline eq={s.eq} set={(eq) => set({ eq })} />
        <Row title="Effects" hint="Speed, pitch and reverb for YouTube and SoundCloud songs (and Spotify songs with the switch below)">
          <Select label="Effect preset" value={Object.entries(FX_PRESETS).find(([, f]) => f.speed === s.fx.speed && f.keepPitch === s.fx.keepPitch && f.reverb === s.fx.reverb && (f.pitch ?? 0) === (s.fx.pitch ?? 0) && (f.drive ?? 0) === (s.fx.drive ?? 0))?.[0] ?? 'Custom'} options={[...(Object.entries(FX_PRESETS).some(([, f]) => f.speed === s.fx.speed && f.keepPitch === s.fx.keepPitch && f.reverb === s.fx.reverb && (f.pitch ?? 0) === (s.fx.pitch ?? 0) && (f.drive ?? 0) === (s.fx.drive ?? 0)) ? [] : ['Custom']), ...Object.keys(FX_PRESETS)]} onChange={(v) => FX_PRESETS[v] && set({ fx: FX_PRESETS[v] })} />
        </Row>
        <Row title="Speed" hint={s.fx.keepPitch ? 'Faster or slower, same pitch' : 'Faster = higher pitch, slower = lower (like nightcore / slowed)'}>
          <output>{s.fx.speed.toFixed(2)}×</output>
          <input className="slider" type="range" min={0.5} max={2} step={0.05} value={s.fx.speed} style={{ '--p': ((s.fx.speed - 0.5) / 1.5) * 100 + '%' } as CSSProperties} onChange={(e) => set({ fx: { ...s.fx, speed: Number(e.target.value) } })} />
        </Row>
        <Row title="Pitch" hint="Higher or lower in semitones, on top of the speed and without changing it (12 = one octave)">
          <output>{(s.fx.pitch ?? 0) > 0 ? '+' : ''}{s.fx.pitch ?? 0}</output>
          <input className="slider" type="range" min={-12} max={12} step={1} value={s.fx.pitch ?? 0} style={{ '--p': (((s.fx.pitch ?? 0) + 12) / 24) * 100 + '%' } as CSSProperties} onChange={(e) => set({ fx: { ...s.fx, pitch: Number(e.target.value) } })} />
        </Row>
        <Row title="Distortion" hint="Overdrive: adds grit and loudness">
          <output>{Math.round((s.fx.drive ?? 0) * 100)}%</output>
          <input className="slider" type="range" min={0} max={1} step={0.05} value={s.fx.drive ?? 0} style={{ '--p': (s.fx.drive ?? 0) * 100 + '%' } as CSSProperties} onChange={(e) => set({ fx: { ...s.fx, drive: Number(e.target.value) } })} />
        </Row>
        <Row title="Keep pitch" hint="Change the speed without changing how high the voice sounds"><Switch on={s.fx.keepPitch} set={(keepPitch) => set({ fx: { ...s.fx, keepPitch } })} /></Row>
        <Row title="Reverb" hint="Adds room echo">
          <output>{Math.round(s.fx.reverb * 100)}%</output>
          <input className="slider" type="range" min={0} max={1} step={0.05} value={s.fx.reverb} style={{ '--p': s.fx.reverb * 100 + '%' } as CSSProperties} onChange={(e) => set({ fx: { ...s.fx, reverb: Number(e.target.value) } })} />
        </Row>
        <Row title="Effects on Spotify songs" hint="Plays Spotify songs from their exact YouTube copy so the equalizer, speed and reverb work. Spotify plays the song silently behind it, so it still counts as a listen. Needs Spotify Premium; songs with no exact copy play as usual."><Switch on={s.spotifyFx} set={(spotifyFx) => set({ spotifyFx })} /></Row>
        <Row title="Preferred source" hint="When the same song is found on several sources, Vi keeps this one in search results">
          <Select label="Preferred source" value={s.preferSource} options={[{ value: '', label: 'Automatic' }, { value: 'youtube', label: 'YouTube' }, { value: 'soundcloud', label: 'SoundCloud' }, { value: 'spotify', label: 'Spotify' }, { value: 'apple', label: 'Apple Music' }, { value: 'local', label: 'My files' }]} onChange={(preferSource) => set({ preferSource })} />
        </Row>
        <Row title="Gapless" hint="Starts the next song a moment early so there is no silence between songs (when Fade between songs is off)"><Switch on={s.gapless} set={(gapless) => set({ gapless })} /></Row>
        <Row title="Fade between songs" hint={s.crossfade ? `The next song starts ${s.crossfade}s before this one ends and they overlap (a real crossfade, for songs that play one after another from the same source). Skipping fades the start only.` : 'Off'}>
          <output>{s.crossfade ? s.crossfade + 's' : 'Off'}</output>
          <input className="slider" type="range" min={0} max={12} step={1} value={s.crossfade} style={{ '--p': (s.crossfade / 12) * 100 + '%' } as CSSProperties} onChange={(e) => set({ crossfade: Number(e.target.value) })} />
        </Row>
        {isTauri && <CacheRow />}
      </section>

      <section>
        <h3>Playback</h3>
        <Row title="Autoplay" hint="Start the next song when one ends"><Switch on={s.autoplay} set={(autoplay) => set({ autoplay })} /></Row>
        <Row title="Music videos" hint="Play the official video instead of the cover for YouTube songs (when one is found)"><Switch on={s.video} set={(video) => set({ video })} /></Row>
        {s.video && <Row title="Video quality" hint="360p is saved after you watch it, so replays start at once. 720p and 1080p stream live (not saved) and take a few seconds longer to start."><Seg value={String(s.videoHeight)} set={(v) => set({ videoHeight: Number(v) as 360 | 720 | 1080 })} options={[['360', '360p'], ['720', '720p'], ['1080', '1080p']]} /></Row>}
        <Row title="DJ" hint="Adds a DJ to your library, the home page and the player bar. Start it, and it picks songs from what you listen to and talks between them. Its button in the player bar switches to a different artist and vibe."><Switch on={s.dj} set={(dj) => set({ dj, autoplay: dj ? true : s.autoplay })} /></Row>
        {s.dj && <>
          <Row title="DJ voice" hint="System voices come with your computer and differ between Windows, Mac and Linux. Piper and Kokoro are offline downloads that sound the same everywhere (Kokoro sounds best). API voices come from a speech service with your key."><Seg value={s.djEngine} set={(djEngine) => set({ djEngine })} options={[['system', 'System'], ['natural', 'Piper'], ['kokoro', 'Kokoro'], ['api', 'API']]} /></Row>
          {s.djEngine === 'system' && (
            <Row title="System voice">
              <Select label="System voice" value={s.djVoice} options={[{ value: '', label: 'Default' }, ...voices().map((v) => ({ value: v.name, label: v.name.replace(/^Microsoft /, '') }))]} onChange={(djVoice) => set({ djVoice })} />
              <button className="btn" onClick={() => void say('This is your DJ. Let me pick something good.', s)}>Test</button>
            </Row>
          )}
          {s.djEngine === 'natural' && (
            <Row title="Natural voice" hint={!tts ? 'Checking…' : !tts.supported ? 'Natural voices are not available for this computer yet. The system voice is used instead.' : tts.voices.find((v) => v.id === s.djNatural)?.installed ? 'Installed. Works offline.' : 'Needs a one-time download (about 20 MB for the engine, about 60 MB for the voice).'}>
              <Select label="Natural voice" value={s.djNatural} options={(tts?.voices ?? [{ id: 'lessac', label: 'Lessac (US, female)', installed: false }]).map((v) => ({ value: v.id, label: v.label + (v.installed ? '' : ' · not downloaded') }))} onChange={(djNatural) => set({ djNatural })} />
              {tts?.supported && !tts.voices.find((v) => v.id === s.djNatural)?.installed && (
                <button className="btn pri" disabled={!!ttsBusy} onClick={() => { setTtsBusy('Starting…'); setTtsErr(''); rust('tts_install', { voiceId: s.djNatural }).then(refreshTts).catch((e) => setTtsErr(typeof e === 'string' ? e : String(e))).finally(() => setTtsBusy('')) }}>{ttsBusy ? ttsBusy : 'Download'}</button>
              )}
              {tts?.voices.find((v) => v.id === s.djNatural)?.installed && <button className="btn" onClick={() => void say('This is your DJ. Let me pick something good.', s)}>Test</button>}
              {tts?.engine && <button className="btn" title="Delete the engine and all voices" onClick={() => rust('tts_remove').then(refreshTts)}>Remove</button>}
            </Row>
          )}
          {s.djEngine === 'kokoro' && (
            <Row title="Kokoro voice" hint={!kok ? 'Checking…' : !kok.supported ? 'Kokoro is not available for this computer yet. The system voice is used instead.' : kok.engine && kok.model ? 'Installed. Works offline, runs on the processor.' : 'Needs a one-time download (about 150 MB). It then works offline.'}>
              <Select label="Kokoro voice" value={s.djKokoro} options={(kok?.voices ?? [{ id: 'heart', label: 'Heart (US, female)' }]).map((v) => ({ value: v.id, label: v.label }))} onChange={(djKokoro) => set({ djKokoro })} />
              {kok?.supported && !(kok.engine && kok.model) && (
                <button className="btn pri" disabled={!!ttsBusy} onClick={() => { setTtsBusy('Starting…'); setTtsErr(''); rust('kokoro_install').then(refreshKok).catch((e) => setTtsErr(typeof e === 'string' ? e : String(e))).finally(() => setTtsBusy('')) }}>{ttsBusy ? ttsBusy : 'Download'}</button>
              )}
              {kok?.engine && kok.model && <button className="btn" onClick={() => void say('This is your DJ. Let me pick something good.', s)}>Test</button>}
              {(kok?.engine || kok?.model) && <button className="btn" title="Delete the engine and the voice" onClick={() => rust('kokoro_remove').then(refreshKok)}>Remove</button>}
            </Row>
          )}
          {(s.djEngine === 'natural' || s.djEngine === 'kokoro') && (
            <Row title="Voice clarity" hint="The offline voices sound a little dull. This lifts the treble (0 = as it comes out of the model).">
              <output>{s.djClarity > 0 ? '+' : ''}{s.djClarity} dB</output>
              <input className="slider" type="range" min={0} max={10} step={1} value={s.djClarity} style={{ '--p': s.djClarity * 10 + '%' } as CSSProperties} onChange={(e) => set({ djClarity: Number(e.target.value) })} />
              <button className="btn" onClick={() => void say('This is your DJ. Let me pick something good.', s)}>Test</button>
            </Row>
          )}
          {s.djEngine === 'api' && (
            <div className="field">
              <Seg value={s.djTtsService} set={(djTtsService) => set({ djTtsService })} options={[['openai', 'OpenAI-style'], ['elevenlabs', 'ElevenLabs']]} />
              <small>{s.djTtsService === 'elevenlabs' ? 'ElevenLabs voices: paste your key, and a voice ID from your ElevenLabs voice library (default: Sarah). Only the line to be spoken is sent.' : "A speech service reads each line (OpenAI's voices, for example). It uses the service and key chosen below, and sends only the line to be spoken. Anthropic has no voices; Groq offers some."}</small>
              {s.djTtsService === 'elevenlabs' && <input type="password" spellCheck={false} autoComplete="off" placeholder="ElevenLabs API key" value={s.djElevenKey} onChange={(e) => set({ djElevenKey: e.target.value })} />}
              <input spellCheck={false} placeholder={'Voice model (default ' + ttsDefaults(s.djAiPreset).model + ')'} value={s.djTtsModel} onChange={(e) => set({ djTtsModel: e.target.value })} />
              <input spellCheck={false} placeholder={'Voice (default ' + ttsDefaults(s.djAiPreset).voice + ')'} value={s.djTtsVoice} onChange={(e) => set({ djTtsVoice: e.target.value })} />
              <div><button className="btn" onClick={() => void say('This is your DJ. Let me pick something good.', s)}>Test</button></div>
            </div>
          )}
          {ttsErr && <p className="perr">{ttsErr}</p>}
          <Row title="Lines written by an AI (optional)" hint="Instead of fixed lines, a chat model writes each one. Only the song title, artist, your top artists and the time of day are sent, to the service you choose, with your own key."><Switch on={s.djAi} set={(djAi) => set({ djAi })} /></Row>
          {(s.djAi || (s.djEngine === 'api' && s.djTtsService === 'openai')) && <div className="field">
            <label htmlFor="djp">Service</label>
            <Select label="Service" value={s.djAiPreset} options={Object.entries(AI_PRESETS).map(([value, p]) => ({ value, label: p.label }))} onChange={(djAiPreset) => set({ djAiPreset })} />
            <small>{AI_PRESETS[s.djAiPreset]?.note}</small>
            {s.djAiPreset === 'custom' && <input id="dju" spellCheck={false} placeholder="https://your-server/v1" value={s.djAiUrl} onChange={(e) => set({ djAiUrl: e.target.value })} />}
            {s.djAiPreset !== 'ollama' && <input id="djk" type="password" spellCheck={false} autoComplete="off" placeholder="API key" value={s.djAiKey} onChange={(e) => set({ djAiKey: e.target.value })} />}
            <input id="djm" spellCheck={false} placeholder={'Model (default ' + (AI_PRESETS[s.djAiPreset]?.model || 'your model name') + ')'} value={s.djAiModel} onChange={(e) => set({ djAiModel: e.target.value })} />
            <div><button className="btn" onClick={() => { setAiTest('Asking…'); aiIntro({ id: 't', provider: 'youtube', title: 'Midnight City', artist: 'M83', durationMs: 0, uri: '' }, { history: [], top: ['M83'], followed: [], cur: null, hour: new Date().getHours(), count: 0 }, s).then((l) => { setAiTest('✓ ' + l); void say(l, s) }).catch((e) => setAiTest('✗ ' + (typeof e === 'string' ? e : e instanceof Error ? e.message : 'failed'))) }}>Test it</button></div>
            {aiTest && <small>{aiTest}</small>}
          </div>}
          <Row title="How often it talks"><Seg value={String(s.djEvery)} set={(v) => set({ djEvery: Number(v) as 1 | 2 | 3 })} options={[['1', 'Every song'], ['2', 'Every 2nd'], ['3', 'Every 3rd']]} /></Row>
        </>}
        <Row title="Preload next song" hint="Look up the next stream ahead of time so it starts instantly"><Switch on={s.prefetch} set={(prefetch) => set({ prefetch })} /></Row>
      </section>

      <section>
        <h3>Downloads</h3>
        <Row title="Download folder" hint={(dlDir || 'Your Music folder, in a folder called Vi') + '. Right-click a YouTube or SoundCloud song and choose Download: it is saved as a real audio file with its title, artist and cover art.'}>
          {isTauri && <button className="btn" onClick={() => rust<string | null>('choose_folder').then((d) => d && set({ downloadDir: d })).catch(() => {})}>Choose…</button>}
          {isTauri && <button className="btn" onClick={() => rust('show_in_folder', { path: dlDir }).catch(() => {})} disabled={!dlDir}>Open</button>}
          {s.downloadDir && <button className="btn" onClick={() => set({ downloadDir: '' })}>Default</button>}
        </Row>
      </section>

      <section>
        <h3>Discord</h3>
        <Row title="Rich Presence" hint="Show the song you're playing on your Discord profile, like Spotify does"><Switch on={s.discord} set={(discord) => set({ discord })} /></Row>
      </section>

      <section>
        <h3>RGB lighting</h3>
        <Row title="Light up my devices" hint="Keyboard, mouse and other lights follow the song. Uses Windows Dynamic Lighting, so turn Vi on in Windows Settings, Personalization, Dynamic Lighting, and make sure Vi is allowed to control lighting in the background."><Switch on={s.rgb} set={(rgb) => set({ rgb })} /></Row>
        {s.rgb && <>
          <Row title="Style"><Seg value={s.rgbMode} set={(rgbMode) => set({ rgbMode })} options={[['album', 'Album color'], ['pulse', 'Beat'], ['static', 'One color']]} /></Row>
          {s.rgbMode === 'static' && <Row title="Color"><ColorPicker value={s.rgbColor} label="Lighting color" onChange={(rgbColor) => set({ rgbColor })} /></Row>}
          <div className="field">
            <label htmlFor="orgb">OpenRGB server (optional)</label>
            <input id="orgb" spellCheck={false} placeholder="empty = localhost:6742" value={s.rgbOpenrgb} onChange={(e) => set({ rgbOpenrgb: e.target.value })} />
            <small>Install OpenRGB, open it, and start Settings, SDK Server. Covers most brands, Razer included. Vi shows a note when it connects.</small>
          </div>
          <div className="field">
            <label htmlFor="wl">WLED address (optional)</label>
            <input id="wl" spellCheck={false} placeholder="for example 192.168.1.50" value={s.rgbWled} onChange={(e) => set({ rgbWled: e.target.value })} />
          </div>
        </>}
      </section>

      <section>
        <h3>Lyrics</h3>
        <Row title="Lyrics preview" hint="Show current lines in the now-playing panel (from LRCLIB)"><Switch on={s.lyrics} set={(lyrics) => set({ lyrics })} /></Row>
        <Row title="Translate lyrics to" hint="The Aあ button in the lyrics view translates every line into this language (a free web translation service gets the lyric text)">
          <Select label="Translate lyrics to" value={s.lyricsLang} options={[['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh-CN', 'Chinese (simplified)'], ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['nl', 'Dutch'], ['pl', 'Polish']].map(([value, label]) => ({ value, label }))} onChange={(lyricsLang) => set({ lyricsLang })} />
        </Row>
        <Row title="Lyrics size">
          <Seg value={s.lyricsSize} set={(lyricsSize) => set({ lyricsSize })} options={[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]} />
        </Row>
      </section>

      <section>
        <h3>Your data</h3>
        <Row title="Listening history" hint={`${historyCount} ${historyCount === 1 ? 'song' : 'songs'}, kept on this device only`}>
          <Danger label="Clear" armed="Click again to clear" onDo={onClearHistory} />
        </Row>
        <Row title="Backup" hint="Save your library, playlists, history, recap data and settings to a file, or restore them from one">
          <button className="btn" onClick={() => { const n = exportBackup(); alert(`Saved ${n} items to your Downloads folder.`) }}>Back up</button>
          <label className="btn" style={{ cursor: 'pointer' }}>Restore
            <input type="file" accept="application/json,.json" hidden onChange={async (e) => {
              const f = e.target.files?.[0]; e.target.value = ''
              if (!f) return
              try { const n = await importBackup(f); alert(`Restored ${n} items. Vi will reload.`); location.reload() } catch (err) { alert(err instanceof Error ? err.message : 'Could not restore that file.') }
            }} />
          </label>
        </Row>
        <Row title="Reset settings" hint="Put every setting back to its default (playlists and likes are kept)">
          <Danger label="Reset" armed="Click again to reset" onDo={onReset} />
        </Row>
      </section>

      <section>
        <h3>About</h3>
        <p className="about-t">Vi{ver ? ' ' + ver : ''} · YouTube, SoundCloud, Spotify, Apple Music and local files in one player. Lyrics by LRCLIB.</p>
        {isTauri && <Row title="Updates" hint="Vi checks on start and asks before updating"><button className="btn" onClick={async () => { dispatchEvent(new CustomEvent('vi-note', { detail: 'Checking for updates…' })); if (!(await checkForUpdate())) dispatchEvent(new CustomEvent('vi-note', { detail: 'You are on the latest version' })) }}>Check now</button></Row>}
        <Row title="Welcome tour" hint="The first-run steps: name, look, sources, options"><button className="btn" onClick={() => window.dispatchEvent(new Event('vi-onboard'))}>Show again</button></Row>
      </section>

      <section>
        <Advanced title="Advanced: connections, plugin files, sign-ins and keys">
        <div className="advgrp">
          <h4>Music sources</h4>
        {providers.map((p) => (
          <Row key={p.id} title={p.name} hint={p.connected() ? 'Connected' : 'Not connected'}>
            <span className="sdot" style={{ background: p.connected() ? colors[p.id] : undefined }} />
            {p.id === 'youtube' || p.id === 'soundcloud' ? <span className="hint">Always on</span> : p.connected()
              ? <button className="btn" onClick={() => onDisconnect(p)}>{p.id === 'local' ? 'Clear library' : 'Disconnect'}</button>
              : <button className="btn pri" onClick={() => onConnect(p)}>{p.id === 'local' ? 'Add files' : 'Connect'}</button>}
          </Row>
        ))}
        </div>
        <div className="advgrp">
          <h4>YouTube</h4>
        <div className="field">
          <label htmlFor="yc">YouTube sign-in</label>
          <YouTubeSignIn />
          <small>Or pick the browser to copy your YouTube login from yourself:</small>
          <Select label="YouTube sign-in" value={s.ytCookies} options={[{ value: '', label: 'None' }, { value: 'firefox', label: 'Firefox' }, { value: 'edge', label: 'Edge' }, { value: 'chrome', label: 'Chrome' }, { value: 'brave', label: 'Brave' }]} onChange={(v) => set({ ytCookies: v as S['ytCookies'] })} />
          <small>If YouTube says "confirm you're not a bot", pick the browser you're signed in to YouTube with. yt-dlp then reads that browser's cookies for YouTube. SoundCloud never needs this.</small>
        </div>
        <div className="field">
          <label htmlFor="yd">yt-dlp path (optional)</label>
          <input id="yd" spellCheck={false} placeholder="empty = Vi downloads, verifies and updates its own copy" value={s.ytdlpPath} onChange={(e) => set({ ytdlpPath: e.target.value })} />
        </div>
        </div>
        <div className="advgrp">
          <h4>Last.fm</h4>
        <div className="field">
          <label htmlFor="lk">API key</label>
          <input id="lk" spellCheck={false} placeholder="from last.fm/api/account/create" value={s.lastfmKey} onChange={(e) => set({ lastfmKey: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="ls">Shared secret</label>
          <input id="ls" type="password" spellCheck={false} value={s.lastfmSecret} onChange={(e) => set({ lastfmSecret: e.target.value })} />
        </div>
        {s.lastfmSession ? (
          <Row title={`Scrobbling as ${s.lastfmUser}`} hint="Songs you hear are sent to your Last.fm profile"><button className="btn" onClick={() => set({ lastfmSession: '', lastfmUser: '' })}>Sign out</button></Row>
        ) : (
          <Row title="Sign in" hint={lfTok ? 'Approve Vi in your browser, then come back and press Done' : 'Fill in both fields above first'}>
            {lfTok ? <button className="btn pri" onClick={async () => { try { const r = await finishLogin(lfTok); set({ lastfmSession: r.key, lastfmUser: r.name }); setLfTok('') } catch { dispatchEvent(new CustomEvent('vi-note', { detail: 'Last.fm did not accept it, try again' })) } }}>Done</button>
              : <button className="btn" disabled={!s.lastfmKey.trim() || !s.lastfmSecret.trim()} onClick={async () => { try { setLfTok(await startLogin()) } catch { dispatchEvent(new CustomEvent('vi-note', { detail: 'Could not reach Last.fm, check the key and secret' })) } }}>Sign in</button>}
          </Row>
        )}
        </div>
        <div className="advgrp">
          <h4>Spotify and Apple Music</h4>
        <div className="field">
          <label htmlFor="sp">Spotify client ID</label>
          <input id="sp" spellCheck={false} placeholder="from developer.spotify.com/dashboard" value={s.spotifyId} onChange={(e) => set({ spotifyId: e.target.value })} />
          <small>Add this redirect URI to your Spotify app: <code>{redirect}</code></small>
        </div>
        <div className="field">
          <label htmlFor="ap">Apple Music developer token</label>
          <textarea id="ap" spellCheck={false} rows={3} placeholder="JWT signed with your MusicKit key" value={s.appleToken} onChange={(e) => set({ appleToken: e.target.value })} />
          <small>Restart Vi after changing this one.</small>
        </div>
        </div>
        <div className="advgrp">
          <h4>Discord</h4>
        <div className="field">
          <label htmlFor="dc">Discord application ID</label>
          <input id="dc" spellCheck={false} placeholder="from discord.com/developers/applications" value={s.discordId} onChange={(e) => set({ discordId: e.target.value.trim() })} />
          <small>Create an application there (its name is what shows after "Listening to"), copy its Application ID. Needs the Discord desktop app running. Desktop app only.</small>
        </div>
        </div>
        <div className="advgrp">
          <h4>Plugin files</h4>
          <PluginList />
        </div>
        </Advanced>
      </section>
    </div>
  )
}

function ScaleSlider({ value, set }: { value: number; set: (v: number) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = () => { if (draft !== value) set(draft) }
  return (
    <>
      <output>{draft}%</output>
      <input className="slider" type="range" min={70} max={160} step={5} value={draft}
        style={{ '--p': ((draft - 70) / 90) * 100 + '%' } as CSSProperties}
        onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
    </>
  )
}

function PluginList() {
  const [, bump] = useState(0)
  const [changed, setChanged] = useState(false)
  return (
    <>
      {pluginInfo.map((p) => (
        <Row key={p.id} title={p.name + (p.version ? ' ' + p.version : '')} hint={p.error ? 'Failed: ' + p.error : [p.description, p.author && 'by ' + p.author, p.sources.length && 'adds: ' + p.sources.join(', ')].filter(Boolean).join(' · ') || p.id}>
          <Switch on={p.enabled} set={(on) => { setPluginEnabled(p.id, on); p.enabled = on; setChanged(true); bump((n) => n + 1) }} />
        </Row>
      ))}
      {changed && <p className="hint">Restart Vi to apply.</p>}
      {isTauri && <div className="field"><button className="btn" onClick={() => rust('plugins_open').catch(() => {})}>Open plugins folder</button><small>Plugins run in a sandbox with only the permissions they list, and each one shows them before you install. Only install ones you trust. Guide: docs/PLUGINS.md on GitHub.</small></div>}
    </>
  )
}

function CacheRow() {
  const [bytes, setBytes] = useState<number | null>(null)
  const [done, setDone] = useState(false)
  useEffect(() => { rust<number>('cache_size').then(setBytes).catch(() => {}) }, [done])
  const mb = bytes == null ? '' : bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
  return (
    <Row title="Cache" hint={`Covers and the songs you played (kept so they start instantly, no size limit)${mb ? ' · ' + mb : ''}. Local-file covers come back when you re-add the files.`}>
      <button className="btn" disabled={bytes === 0 && !done} onClick={async () => { await rust('cache_clear').catch(() => {}); try { localStorage.removeItem('vinyl.home') } catch { } setDone((d) => !d) }}>Clear cache</button>
    </Row>
  )
}

function Advanced({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="adv">
      <button className="advh" aria-expanded={open} onClick={() => setOpen(!open)}><span className={open ? 'open' : ''}><I d={IC.chevd} size={18} /></span>{title}</button>
      {open && <div className="advb">{children}</div>}
    </div>
  )
}
