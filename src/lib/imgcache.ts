import { isTauri, rust } from './native'

const g = globalThis as { __viImgBase?: string; __viImgRetry?: boolean }
let base = g.__viImgBase ?? ''
export const initImg = () => (isTauri ? rust<string>('img_base').then((b) => { base = g.__viImgBase = b; if (!g.__viImgRetry) { g.__viImgRetry = true; retryAll() } }).catch(() => {}) : Promise.resolve())

const retryAll = () => {

  document.addEventListener('load', (e) => { if (e.target instanceof HTMLImageElement && e.target.style.visibility === 'hidden') { e.target.style.visibility = ''; delete e.target.dataset.r } }, true)
  document.addEventListener('error', (e) => {
  const el = e.target
  if (!(el instanceof HTMLImageElement) || el.dataset.own !== undefined) return
  const n = Number(el.dataset.r ?? 0)

  if (!base || !el.src.startsWith(base) || n >= 8) { el.style.visibility = 'hidden'; return }
  el.dataset.r = String(n + 1)
  el.style.visibility = 'hidden'
  setTimeout(() => { if (!el.isConnected) return; const u = new URL(el.src); u.searchParams.set('r', String(n + 1)); el.style.visibility = ''; el.src = u.toString() }, Math.min(1000 * 2 ** n, 20000))
}, true)
}
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const ok = /^https:\/\/([^/]+\.)?(googleusercontent\.com|ggpht\.com|ytimg\.com|sndcdn\.com|scdn\.co|mzstatic\.com|dzcdn\.net|wikimedia\.org|wikipedia\.org)\//
export const img = <T extends string | undefined | null>(u: T): T | string => (base && u && ok.test(u) ? `${base}?u=${b64(u)}` : u)
