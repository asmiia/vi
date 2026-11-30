import { isTauri, rust } from './native'

/** Pictures from the web go through Vi's local cache: downloaded once (with retries), then served from disk. */
let base = ''
export const initImg = () => (isTauri ? rust<string>('img_base').then((b) => { base = b }).catch(() => {}) : Promise.resolve())
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const ok = /^https:\/\/([^/]+\.)?(googleusercontent\.com|ggpht\.com|ytimg\.com|sndcdn\.com|scdn\.co|mzstatic\.com|dzcdn\.net|wikimedia\.org|wikipedia\.org)\//
export const img = <T extends string | undefined | null>(u: T): T | string => (base && u && ok.test(u) ? `${base}?u=${b64(u)}` : u)
