import { useEffect } from 'react'
import { levels } from './eq'
import { isTauri, rust } from './native'

export type RgbMode = 'album' | 'pulse' | 'static'

let cx: CanvasRenderingContext2D | null = null
export function toRgb(css: string): [number, number, number] {
  cx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!cx) return [255, 255, 255]
  cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1)
  const d = cx.getImageData(0, 0, 1, 1).data
  return [d[0], d[1], d[2]]
}

interface Opts { on: boolean; mode: RgbMode; color: string; wled: string; openrgb: string }

export function useRgb(tint: string | null, playing: boolean, o: Opts) {
  useEffect(() => {
    if (!isTauri || !o.on) return
    const base = toRgb(o.mode === 'static' ? o.color : tint || '#8a8fa0')
    let last = ''
    let chromaWait = 0
    const id = window.setInterval(() => {
      const lv = playing && o.mode !== 'static' ? levels() : null
      const k = o.mode === 'pulse' ? 0.25 + 0.75 * Math.min(1, (lv?.beat ?? 0) + (lv?.b ?? 0) * 0.5) : o.mode === 'album' ? 0.55 + 0.45 * (lv?.b ?? 0) : 1
      const [r, g, b] = base.map((v) => Math.round(v * k))
      const key = r + ',' + g + ',' + b
      if (key === last) return
      last = key
      rust('rgb_set', { r, g, b }).catch(() => {})
      if (Date.now() > chromaWait) rust('rgb_chroma', { r, g, b }).catch(() => { chromaWait = Date.now() + 5000 })
      rust('rgb_openrgb', { host: o.openrgb, r, g, b }).catch(() => {})
      if (o.wled.trim()) rust('rgb_wled', { host: o.wled, r, g, b }).catch(() => {})
    }, 66)
    return () => { clearInterval(id); rust('rgb_release').catch(() => {}); rust('rgb_chroma_release').catch(() => {}); rust('rgb_openrgb_release').catch(() => {}) }
  }, [o.on, o.mode, o.color, o.wled, o.openrgb, tint, playing])
}
