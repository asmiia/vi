import { useEffect, useState } from 'react'

export interface ArtistInfo { name: string; bio: string; image?: string; url?: string }

const MUSICIAN = /rapper|singer|musician|band|producer|\bdj\b|songwriter|vocalist|duo|group|artist|composer/i
const cache = new Map<string, Promise<ArtistInfo | null>>()

/** Short bio + photo from Wikipedia (free, no key). Only accepted when the page is about a musician, so a common name doesn't show the wrong person. */
export function getArtistInfo(name: string): Promise<ArtistInfo | null> {
  let p = cache.get(name)
  if (!p) {
    p = (async () => {
      for (const title of [name, `${name} (rapper)`, `${name} (singer)`, `${name} (musician)`, `${name} (band)`]) {
        try {
          const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}?redirect=true`)
          if (!r.ok) continue
          const j = await r.json()
          if (j.type === 'disambiguation' || !j.extract || !MUSICIAN.test(`${j.description ?? ''} ${j.extract.slice(0, 200)}`)) continue
          return { name: j.title as string, bio: j.extract as string, image: j.thumbnail?.source as string | undefined, url: j.content_urls?.desktop?.page as string | undefined }
        } catch { /* offline: no card details */ }
      }
      return null
    })()
    cache.set(name, p)
  }
  return p
}

export function useArtistInfo(name: string) {
  const [info, setInfo] = useState<ArtistInfo | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    setInfo(undefined)
    getArtistInfo(name).then((i) => alive && setInfo(i))
    return () => { alive = false }
  }, [name])
  return info
}
