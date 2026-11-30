/**
 * Plugin sandbox. Each plugin runs in an <iframe sandbox="allow-scripts"> with an opaque origin and a CSP of
 * `default-src 'none'`: it cannot see the app's page, its saved data (Spotify login...), or Vi's Rust commands, and it
 * cannot make any network request itself. The only way out is a postMessage bridge that checks every request
 * against the permissions listed in the plugin's manifest.json.
 */

export interface Perms { source: boolean; style: boolean; events: boolean; audioAny: boolean; hosts: string[] }

/** manifest "permissions": ["source", "style", "events", "audio:any", "network:api.example.com"] */
export function parsePerms(list: unknown): { perms: Perms; unknown: string[] } {
  const perms: Perms = { source: false, style: false, events: false, audioAny: false, hosts: [] }
  const unknown: string[] = []
  for (const p of Array.isArray(list) ? list : []) {
    const s = String(p)
    if (s === 'source') perms.source = true
    else if (s === 'style') perms.style = true
    else if (s === 'events') perms.events = true
    else if (s === 'audio:any') perms.audioAny = true
    else if (/^network:[a-z0-9.-]+\.[a-z]{2,}$/i.test(s)) perms.hosts.push(s.slice(8).toLowerCase())
    else unknown.push(s)
  }
  return { perms, unknown }
}

/** Plain-language lines for the install prompt and the plugin card. */
export function describePerms(list: unknown, trusted: boolean): string[] {
  if (trusted) return ['FULL ACCESS to Vi and your computer (not sandboxed)']
  const { perms, unknown } = parsePerms(list)
  const out: string[] = []
  if (perms.source) out.push('Add a music source')
  if (perms.hosts.length) out.push('Talk to: ' + perms.hosts.join(', '))
  if (perms.audioAny) out.push('Play audio from any website')
  if (perms.style) out.push('Change how Vi looks (CSS)')
  if (perms.events) out.push('See which song is playing')
  for (const u of unknown) out.push('Unknown permission "' + u.slice(0, 40) + '" (ignored)')
  return out.length ? out : ['No permissions (can only run quietly)']
}

export const hostAllowed = (host: string, hosts: string[]) => hosts.some((h) => host === h || host.endsWith('.' + h))

/** Blocks anything that could load or leak something from outside: @import, remote url(), IE-style script hooks. */
export function cssSafe(css: string): boolean {
  return css.length <= 200_000 && !/@import|@font-face|expression\s*\(|javascript:|behavior\s*:|-moz-binding|url\s*\(\s*(?!['"]?data:)/i.test(css)
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.min(v, 86_400_000) : 0)

export interface CleanTrack { id: string; provider: string; title: string; artist: string; album?: string; art?: string; durationMs: number; uri: string }

/** Whatever the plugin returns is reduced to plain strings and numbers; cover URLs only if the plugin may contact that host. */
export function cleanTracks(raw: unknown, provider: string, urlOk: (u: string) => boolean): CleanTrack[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 100).flatMap((t) => {
    if (!t || typeof t !== 'object') return []
    const o = t as Record<string, unknown>
    const id = str(o.id, 200)
    if (!id) return []
    const art = str(o.art, 2000)
    return [{ id, provider, title: str(o.title, 300) || 'Untitled', artist: str(o.artist, 300) || 'Unknown artist', album: str(o.album, 300) || undefined, art: art.startsWith('https://') && urlOk(art) ? art : undefined, durationMs: num(o.durationMs), uri: str(o.uri, 2000) }]
  })
}

/** The page that runs one plugin. Its only line to the outside is the postMessage bridge below. */
function srcdoc(js: string, init: { store: Record<string, unknown>; settings: Record<string, unknown> }) {
  const safe = (s: string) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
  const initJson = JSON.stringify(init).replace(/</g, '\\u003c')
  const boot = `
const pending = new Map(); let n = 0
const send = (m) => parent.postMessage(m, '*')
const call = (method, ...args) => new Promise((res, rej) => { const id = ++n; pending.set(id, { res, rej }); send({ id, method, args }) })
const init = ${initJson}
let src = null; const store = init.store; const sett = init.settings; const evh = {}; const sch = []
const Vinyl = {
  version: 2,
  registerPlugin(s) {
    if (!s || typeof s.search !== 'function' || typeof s.resolve !== 'function') throw new Error('registerPlugin needs search() and resolve()')
    src = s
    return call('register', { id: s.id, name: s.name, color: s.color, home: typeof s.home === 'function' })
  },
  registerProvider() { throw new Error('registerProvider needs "trusted": true in manifest.json (full access, no sandbox)') },
  addStyle(css) { return call('style', String(css)) },
  on(ev, fn) { (evh[ev] = evh[ev] || []).push(fn); call('subscribe', ev) },
  fetch(url, o) { return call('fetch', String(url), o || {}).then((r) => ({ ok: r.ok, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) })) },
  settings: { get: (k) => sett[k], onChange: (fn) => { sch.push(fn) } },
  storage: { get: (k) => (k in store ? store[k] : null), set: (k, v) => { store[k] = v; send({ store: [k, v] }) } },
}
Vinyl.registerSource = Vinyl.registerPlugin
addEventListener('message', async (e) => {
  const d = e.data || {}
  if (d.t === 'reply') { const p = pending.get(d.id); if (!p) return; pending.delete(d.id); if (d.error) p.rej(new Error(d.error)); else p.res(d.result); return }
  if (d.t === 'invoke') {
    try { send({ t: 'reply', id: d.id, result: await src[d.m](...d.args) }) } catch (err) { send({ t: 'reply', id: d.id, error: String((err && err.message) || err) }) }
    return
  }
  if (d.t === 'event') { (evh[d.ev] || []).forEach((f) => { try { f(...d.args) } catch (_) {} }); return }
  if (d.t === 'setting') { sett[d.key] = d.value; sch.forEach((f) => { try { f(d.key, d.value) } catch (_) {} }) }
})
addEventListener('error', (e) => send({ err: String(e.message || e) }))
addEventListener('unhandledrejection', (e) => send({ err: String((e.reason && e.reason.message) || e.reason) }))
`
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">` +
    `<script>${safe(boot)}</script><script>${safe(js)}</script><script>send({ ready: true })</script>`
}

export interface SandboxHost {
  id: string
  perms: Perms
  js: string
  settings: Record<string, unknown>
  /** Called when the plugin registers a source; returns an error message to refuse. */
  onRegister(def: { id: string; name: string; color?: string; home: boolean }, invoke: (m: 'search' | 'resolve' | 'home', args: unknown[]) => Promise<unknown>): string | void
  onStyle(css: string): void
  subscribe(ev: 'track' | 'state', send: (...a: unknown[]) => void): void
  fetch(url: string, o: { method?: string; headers?: Record<string, string>; body?: string }, hosts: string[]): Promise<{ ok: boolean; status: number; text: string }>
  storage: { all(): Record<string, unknown>; set(k: string, v: unknown): void }
  onError(msg: string): void
}

/** Starts the plugin; resolves when it has finished running (or after 3 s), so its sources exist before the UI is built. */
export function runSandboxed(h: SandboxHost): Promise<{ frame: HTMLIFrameElement; setting: (k: string, v: unknown) => void }> {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts') // no allow-same-origin: opaque origin, no storage, no parent access
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
  frame.dataset.plugin = h.id
  const calls = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>()
  let n = 0
  const post = (m: unknown) => frame.contentWindow?.postMessage(m, '*')
  const invoke = (m: 'search' | 'resolve' | 'home', args: unknown[]) => new Promise<unknown>((res, rej) => {
    const id = ++n
    const timer = setTimeout(() => { calls.delete(id); rej(new Error('plugin did not answer in time')) }, 20_000)
    calls.set(id, { res: (v) => { clearTimeout(timer); res(v) }, rej: (e) => { clearTimeout(timer); rej(e) } })
    post({ t: 'invoke', id, m, args })
  })
  let storeBytes = JSON.stringify(h.storage.all()).length

  return new Promise((resolve) => {
    const done = () => resolve({ frame, setting: (k, v) => post({ t: 'setting', key: k, value: v }) })
    const timer = setTimeout(done, 3000)
    const onMsg = async (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return // only this plugin's frame
      const d = (e.data ?? {}) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
      if (d.ready) { clearTimeout(timer); done(); return }
      if (typeof d.err === 'string') { h.onError(d.err.slice(0, 300)); return }
      if (d.store) {
        const [k, v] = d.store as [string, unknown]
        const size = JSON.stringify(v ?? null).length
        if (typeof k === 'string' && k.length < 100 && storeBytes + size < 64_000) { storeBytes += size; h.storage.set(k, v) } else h.onError('storage limit reached (64 kB)')
        return
      }
      if (d.t === 'reply') {
        const c = calls.get(d.id)
        if (!c) return
        calls.delete(d.id)
        if (d.error) c.rej(new Error(String(d.error))); else c.res(d.result)
        return
      }
      if (typeof d.id !== 'number' || typeof d.method !== 'string') return
      const reply = (result?: unknown, error?: string) => post({ t: 'reply', id: d.id, result, error })
      try {
        const a = (d.args ?? []) as any[] // eslint-disable-line @typescript-eslint/no-explicit-any
        switch (d.method) {
          case 'register': {
            if (!h.perms.source) return reply(undefined, 'needs the "source" permission in manifest.json')
            const def = { id: str(a[0]?.id, 40), name: str(a[0]?.name, 60) || str(a[0]?.id, 40), color: str(a[0]?.color, 9) || undefined, home: !!a[0]?.home }
            const bad = h.onRegister(def, invoke)
            return bad ? reply(undefined, bad) : reply(true)
          }
          case 'style': {
            if (!h.perms.style) return reply(undefined, 'needs the "style" permission in manifest.json')
            const css = String(a[0] ?? '')
            if (!cssSafe(css)) return reply(undefined, 'CSS rejected: @import, @font-face and remote url() are not allowed')
            h.onStyle(css)
            return reply(true)
          }
          case 'subscribe': {
            if (!h.perms.events) return reply(undefined, 'needs the "events" permission in manifest.json')
            if (a[0] === 'track' || a[0] === 'state') h.subscribe(a[0], (...args) => post({ t: 'event', ev: a[0], args }))
            return reply(true)
          }
          case 'fetch': {
            if (!h.perms.hosts.length) return reply(undefined, 'needs a "network:<host>" permission in manifest.json')
            const o = (a[1] ?? {}) as Record<string, unknown>
            const headers = o.headers && typeof o.headers === 'object' ? Object.fromEntries(Object.entries(o.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : undefined
            return reply(await h.fetch(String(a[0]), { method: typeof o.method === 'string' ? o.method : undefined, headers, body: typeof o.body === 'string' ? o.body : undefined }, h.perms.hosts))
          }
          default: return reply(undefined, 'unknown call')
        }
      } catch (err) { reply(undefined, err instanceof Error ? err.message : String(err)) }
    }
    window.addEventListener('message', onMsg)
    frame.srcdoc = srcdoc(h.js, { store: h.storage.all(), settings: h.settings })
    document.body.appendChild(frame)
  })
}
