import { useEffect, useState } from 'react'
import { isTauri, rust } from './native'

/** Artist profile pictures from YouTube Music, looked up once per name and remembered. A name with no picture stays null. */
const KEY = 'vinyl.artistimg2' // v2: older caches remembered "no picture" before SoundCloud uploaders were looked up
const cache: Record<string, string | null> = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } })()
const hooks = new Set<() => void>()
const queue = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

async function flush() {
  const names = [...queue].slice(0, 40)
  names.forEach((n) => queue.delete(n))
  try {
    const got = await rust<Record<string, string>>('yt_artist_images', { names })
    for (const n of names) cache[n] = got[n] ?? null
    try { localStorage.setItem(KEY, JSON.stringify(cache)) } catch { /* storage blocked */ }
    hooks.forEach((f) => f())
  } catch { /* offline: try again next time the page shows */ }
  if (queue.size) timer = setTimeout(flush, 200)
}

const banners: Record<string, string | null> = (() => { try { return JSON.parse(localStorage.getItem('vinyl.artistbanner') ?? '{}') } catch { return {} } })()
/** A SoundCloud uploader's profile banner, when they have one. */
export function useArtistBanner(name: string): string | null {
  const [, bump] = useState(0)
  useEffect(() => {
    if (!isTauri || !name || name in banners) return
    let alive = true
    rust<string | null>('sc_user_banner', { name }).then((u) => { banners[name] = u ?? null }).catch(() => { banners[name] = null }).finally(() => {
      try { localStorage.setItem('vinyl.artistbanner', JSON.stringify(banners)) } catch { /* storage blocked */ }
      if (alive) bump((n) => n + 1)
    })
    return () => { alive = false }
  }, [name])
  return banners[name] ?? null
}

export function useArtistImages(names: string[]): Record<string, string | null> {
  const [, bump] = useState(0)
  useEffect(() => { const f = () => bump((n) => n + 1); hooks.add(f); return () => { hooks.delete(f) } }, [])
  const need = names.filter((n) => n && !(n in cache) && !queue.has(n))
  useEffect(() => {
    if (!isTauri || !need.length) return
    need.forEach((n) => queue.add(n))
    clearTimeout(timer)
    timer = setTimeout(flush, 250)
  }, [need.join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  return cache
}
