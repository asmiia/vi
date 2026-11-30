import type { PlayerState, Provider, Section, Track } from './types'
import { COLORS } from './ui'
import { isTauri, rust } from './native'
import { catalog } from './catalog'
import { cleanTracks, cssSafe, hostAllowed, parsePerms, runSandboxed } from './sandbox'

/**
 * Plugins (Spicetify-style): folders in <app data>/plugins/<name>/ with manifest.json, index.js and an optional style.css.
 * index.js runs once at startup with a global `Vinyl` object, inside a sandboxed iframe (see sandbox.ts) with only the permissions
 * listed in manifest.json. A plugin that sets "trusted": true runs unsandboxed with the app's full privileges.
 */
/** A user-editable option declared in manifest.json under "settings". */
export interface SettingDef { key: string; label: string; type: 'toggle' | 'text' | 'number' | 'select' | 'color'; default: string | number | boolean; description?: string; options?: string[]; min?: number; max?: number }
export interface PluginInfo { permissions?: string[]; trusted?: boolean; settings?: SettingDef[]; id: string; name: string; version: string; description: string; author: string; enabled: boolean; error?: string; sources: string[] }

const OFF = 'vinyl.plugins.off'
const off = (): string[] => { try { return JSON.parse(localStorage.getItem(OFF) ?? '[]') } catch { return [] } }
export function setPluginEnabled(id: string, on: boolean) {
  const l = off().filter((x) => x !== id)
  if (!on) l.push(id)
  try { localStorage.setItem(OFF, JSON.stringify(l)) } catch { /* storage blocked */ }
}

const sKey = (id: string) => `vinyl.plugin.${id}.settings`
const stored = (id: string): Record<string, unknown> => { try { return JSON.parse(localStorage.getItem(sKey(id)) ?? '{}') } catch { return {} } }
export const settingValue = (p: { id: string; settings?: SettingDef[] }, key: string) => {
  const v = stored(p.id)[key]
  return v !== undefined ? v : p.settings?.find((d) => d.key === key)?.default
}
const changed = new Map<string, Set<(k: string, v: unknown) => void>>()
/** Plugin CSS can use these: --pl-<plugin id>-<key> (toggles are 1/0). */
const cssVar = (p: { id: string }, key: string, v: unknown) => document.documentElement.style.setProperty(`--pl-${p.id}-${key}`, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
export function setPluginSetting(p: PluginInfo, key: string, v: unknown) {
  try { localStorage.setItem(sKey(p.id), JSON.stringify({ ...stored(p.id), [key]: v })) } catch { /* storage blocked */ }
  cssVar(p, key, v)
  boxes.get(p.id)?.setting(key, v)
  changed.get(p.id)?.forEach((h) => { try { h(key, v) } catch (e) { console.warn('[vinyl plugin]', e) } })
}

const boxes = new Map<string, { setting: (k: string, v: unknown) => void }>()
export const pluginInfo: PluginInfo[] = []
export const pluginSources: Provider[] = []

type Handler = (...a: any[]) => void // eslint-disable-line @typescript-eslint/no-explicit-any
const handlers = new Map<string, Set<Handler>>()
/** App calls this: 'track' (Track|null) and 'state' ({playing}). Plugin handler errors never reach the app. */
export function emit(ev: string, ...a: unknown[]) {
  handlers.get(ev)?.forEach((h) => { try { h(...a) } catch (e) { console.warn('[vinyl plugin]', e) } })
}

/** What a plugin gets to build a source: it only has to say how to search and how to find the audio URL. */
interface SimpleSource {
  id: string; name: string; color?: string
  search(q: string): Promise<Track[]>
  /** Return a direct audio URL (mp3/aac/ogg/stream) for the track. */
  resolve(t: Track): Promise<string>
  home?(): Promise<Section[]>
}

function audioSource(s: SimpleSource): Provider {
  const audio = new Audio()
  let cb: (st: PlayerState) => void = () => {}
  let seq = 0
  let cur: Track | undefined
  const emitState = () => cb({ playing: !audio.paused, positionMs: audio.currentTime * 1000, durationMs: (isFinite(audio.duration) ? audio.duration * 1000 : 0) || cur?.durationMs || 0 })
  ;['play', 'pause', 'timeupdate', 'loadedmetadata'].forEach((e) => audio.addEventListener(e, emitState))
  return {
    id: s.id, name: s.name,
    connected: () => true,
    connect: async () => {}, disconnect: async () => { audio.pause() },
    search: (q) => s.search(q).then((r) => r.map((t) => ({ ...t, provider: s.id }))),
    home: async () => (await s.home?.().catch(() => [])) ?? [],
    setVolume: (v) => { audio.volume = v },
    play: async (t, ok = () => true) => {
      const my = ++seq
      cur = t
      audio.pause()
      const url = await s.resolve(t)
      if (my !== seq || !ok()) return
      audio.src = url
      await audio.play().catch((e) => { if (e?.name !== 'AbortError') throw e })
    },
    pause: async () => { seq++; audio.pause() },
    resume: async () => { await audio.play() },
    seek: async (ms) => { audio.currentTime = ms / 1000 },
    onState: (f) => { cb = f },
  }
}

function api(id: string, info: PluginInfo) {
  const key = (k: string) => `vinyl.plugin.${id}.${k}`
  const V = {
    version: 1,
    /** Add a fully custom source (must implement the Provider interface: see docs/PLUGINS.md). */
    registerPlugin(s: SimpleSource) { add(audioSource(s), s.color) },
    registerProvider(p: Provider & { color?: string }) { add(p, p.color) },
    /** Add a source from just `search` and `resolve` (audio URL); Vi does playback, seeking and state. */
    registerSource(s: SimpleSource) { add(audioSource(s), s.color) },
    addStyle(css: string) { const el = document.createElement('style'); el.dataset.plugin = id; el.textContent = css; document.head.appendChild(el) },
    on(ev: 'track' | 'state', fn: Handler) { (handlers.get(ev) ?? handlers.set(ev, new Set()).get(ev)!).add(fn) },
    /** CORS-free HTTP through the Rust backend. */
    async fetch(url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
      const r = await rust<{ status: number; text: string }>('plugin_fetch', { req: { url, ...o, allow: ['*'] } }) // trusted plugins: any public host (never private addresses)
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) }
    },
    /** Values of the options declared in manifest.json "settings" (the user edits them on the Plugins page). */
    settings: {
      get: (k: string) => settingValue(info, k),
      onChange: (fn: (key: string, value: unknown) => void) => { (changed.get(id) ?? changed.set(id, new Set()).get(id)!).add(fn) },
    },
    /** Per-plugin persistent key/value storage. */
    storage: {
      get: (k: string) => { try { return JSON.parse(localStorage.getItem(key(k)) ?? 'null') } catch { return null } },
      set: (k: string, v: unknown) => { try { localStorage.setItem(key(k), JSON.stringify(v)) } catch { /* storage blocked */ } },
    },
  }
  function add(p: Provider, color?: string) {
    if (!/^[a-z0-9_-]{2,32}$/.test(p.id)) throw new Error(`source id "${p.id}" must be 2-32 chars of a-z 0-9 _ -`)
    if (pluginSources.some((x) => x.id === p.id) || p.id in COLORS) throw new Error(`source id "${p.id}" is already taken`)
    // plugins may leave out the optional parts
    const q = p as Partial<Provider> & Provider
    pluginSources.push({ ...q, connected: q.connected ?? (() => true), connect: q.connect ?? (async () => {}), disconnect: q.disconnect ?? (async () => {}), home: q.home ?? (async () => []), onState: q.onState ?? (() => {}) })
    COLORS[p.id] = color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : '#8aa0ff'
    info.sources.push(p.id)
  }
  return V
}

/** Runs one plugin inside the sandbox: the app builds the sources, styles and subscriptions on its behalf, after checking permissions. */
async function runBox(p: { id: string; js: string; css: string }, info: PluginInfo, m: Record<string, unknown>) {
  const { perms } = parsePerms(m.permissions)
  const boxKey = `vinyl.plugin.${p.id}.box`
  const all = (): Record<string, unknown> => { try { return JSON.parse(localStorage.getItem(boxKey) ?? '{}') } catch { return {} } }
  const urlOk = (u: string) => { try { return perms.audioAny || hostAllowed(new URL(u).hostname.toLowerCase(), perms.hosts) } catch { return false } }
  const applyStyle = (css: string) => { const el = document.createElement('style'); el.dataset.plugin = p.id; el.textContent = css; document.head.appendChild(el) }
  if (p.css) {
    if (!perms.style) info.error = 'style.css needs the "style" permission in manifest.json'
    else if (!cssSafe(p.css)) info.error = 'style.css rejected: @import, @font-face and remote url() are not allowed'
    else applyStyle(p.css)
  }
  const box = await runSandboxed({
    id: p.id, perms, js: p.js,
    settings: Object.fromEntries((info.settings ?? []).map((d) => [d.key, settingValue(info, d.key)])),
    onRegister: (def, invoke) => {
      if (!/^[a-z0-9_-]{2,32}$/.test(def.id)) return `source id "${def.id}" must be 2-32 chars of a-z 0-9 _ -`
      if (pluginSources.some((x) => x.id === def.id) || def.id in COLORS) return `source id "${def.id}" is already taken`
      const prov = audioSource({
        id: def.id, name: def.name, color: def.color,
        search: async (q) => cleanTracks(await invoke('search', [String(q).slice(0, 300)]), def.id, urlOk) as Track[],
        resolve: async (t) => {
          const u = String(await invoke('resolve', [{ id: t.id, title: t.title, artist: t.artist, album: t.album, uri: t.uri, durationMs: t.durationMs }]))
          if (!/^https?:\/\//.test(u) || !urlOk(u)) throw new Error('blocked: this plugin may not play audio from that address (declare network:<host> or audio:any)')
          return u
        },
        home: def.home ? async () => {
          const r = await invoke('home', [])
          return (Array.isArray(r) ? r.slice(0, 6) : []).map((s: { title?: unknown; tracks?: unknown }) => ({ title: String(s?.title ?? '').slice(0, 80) || def.name, provider: def.id, tracks: cleanTracks(s?.tracks, def.id, urlOk) as Track[] })).filter((s) => s.tracks.length)
        } : undefined,
      })
      pluginSources.push(prov)
      COLORS[def.id] = def.color && /^#[0-9a-f]{3,8}$/i.test(def.color) ? def.color : '#8aa0ff'
      info.sources.push(def.id)
    },
    onStyle: applyStyle,
    subscribe: (ev, send) => {
      const slim = (t: Track | null) => (t ? { id: t.id, provider: t.provider, title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs } : null)
      ;(handlers.get(ev) ?? handlers.set(ev, new Set()).get(ev)!).add((...a: unknown[]) => send(...(ev === 'track' ? [slim(a[0] as Track | null)] : [{ playing: !!(a[0] as { playing?: boolean })?.playing }])))
    },
    fetch: async (url, o, hosts) => {
      const r = await rust<{ status: number; text: string }>('plugin_fetch', { req: { url, ...o, allow: hosts } })
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: r.text }
    },
    storage: { all, set: (k, v) => { try { localStorage.setItem(boxKey, JSON.stringify({ ...all(), [k]: v })) } catch { /* storage blocked */ } } },
    onError: (msg) => { info.error ??= msg },
  })
  boxes.set(p.id, box)
}

/** Runs every enabled plugin. Called once before the UI renders; a broken plugin only marks itself as failed. */
export async function loadPlugins() {
  if (!isTauri) return
  let list: { id: string; manifest: Record<string, string>; js: string; css: string }[] = []
  try { list = await rust('plugins_list') } catch { return }
  const disabled = off()
  for (const p of list) {
    const m = p.manifest
    const trusted = (m as unknown as { trusted?: unknown }).trusted === true
    // a bundled plugin installed before permissions existed, with its code unchanged: grant what the bundled version declares
    const bundled = catalog.find((c) => c.id === p.id && c.js === p.js)
    if (bundled && !Array.isArray((m as unknown as { permissions?: unknown }).permissions)) (m as unknown as { permissions: string[] }).permissions = bundled.permissions
    const info: PluginInfo = { id: p.id, name: m.name || p.id, version: m.version || '', description: m.description || '', author: m.author || '', enabled: !disabled.includes(p.id), sources: [], trusted, permissions: Array.isArray((m as unknown as { permissions?: unknown }).permissions) ? ((m as unknown as { permissions: unknown[] }).permissions.map(String)) : [] }
    info.settings = Array.isArray((m as unknown as { settings?: unknown }).settings) ? ((m as unknown as { settings: SettingDef[] }).settings) : []
    pluginInfo.push(info)
    if (!info.enabled) continue
    info.settings.forEach((d) => cssVar(info, d.key, settingValue(info, d.key)))
    try {
      if (trusted) {
        const V = api(p.id, info)
        if (p.css) V.addStyle(p.css)
        if (p.js) new Function('Vinyl', p.js)(V)
      } else await runBox(p, info, m as unknown as Record<string, unknown>)
    } catch (e) { info.error = e instanceof Error ? e.message : String(e) }
  }
  ;(window as unknown as { Vinyl: unknown }).Vinyl = { plugins: pluginInfo }
}
