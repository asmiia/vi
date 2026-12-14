import type { SettingDef } from './plugins'

export interface CatalogEntry { id: string; name: string; version: string; author: string; description: string; kind: 'Music' | 'Theme' | 'Tool'; settings?: SettingDef[]; permissions: string[]; js: string; css?: string }

export const catalog: CatalogEntry[] = [
  {
    id: 'internet-radio', name: 'Internet Radio', version: '1.3.0', author: 'Vi', kind: 'Music',
    description: 'Search and play live radio stations from around the world (radio-browser.info).',
    permissions: ['source', 'network:de1.api.radio-browser.info', 'audio:any'],
    settings: [
      { key: 'limit', label: 'Stations per search', type: 'number', default: 30, min: 5, max: 100 },
      { key: 'country', label: 'Country', type: 'text', default: '', description: 'Two-letter code (US, GB, DE...) for the stations on Home. Empty: your computer region. "ALL": the whole world.' },
    ],
    js: `Vinyl.registerPlugin({
  id: 'radio', name: 'Internet Radio', color: '#ffb020',
  async search(q) {
    const r = await Vinyl.fetch('https://de1.api.radio-browser.info/json/stations/search?hidebroken=true&limit=' + (Vinyl.settings.get('limit') || 30) + '&order=clickcount&reverse=true&name=' + encodeURIComponent(q))
    return (await r.json()).map((s) => ({
      id: s.stationuuid, title: s.name.trim(), artist: [s.country, s.tags.split(',')[0]].filter(Boolean).join(' · ') || 'Live radio',
      art: s.favicon.startsWith('https://') ? s.favicon : undefined, durationMs: 0, uri: s.url_resolved,
    })).sort((a, b) => Number(!!b.art) - Number(!!a.art))
  },
  async home() {
    const set = String(Vinyl.settings.get('country') || '').trim().toUpperCase()
    const cc = set === 'ALL' ? '' : /^[A-Z]{2}$/.test(set) ? set : ((navigator.language || '').split('-')[1] || '').toUpperCase()
    const get = async (tag) => {
      const r = await Vinyl.fetch('https://de1.api.radio-browser.info/json/stations/search?hidebroken=true&limit=20&order=clickcount&reverse=true' + (tag ? '&tag=' + tag : '') + (cc ? '&countrycode=' + cc : ''))
      return (await r.json()).map((s) => ({
        id: s.stationuuid, title: s.name.trim(), artist: [s.country, s.tags.split(',')[0]].filter(Boolean).join(' · ') || 'Live radio',
        art: s.favicon.startsWith('https://') ? s.favicon : undefined, durationMs: 0, uri: s.url_resolved,
      })).sort((a, b) => Number(!!b.art) - Number(!!a.art))
    }
    const rows = [['Popular stations', ''], ['Lo-fi', 'lofi'], ['Jazz', 'jazz'], ['Electronic', 'electronic'], ['Hip hop', 'hiphop'], ['Rock', 'rock']]
    return Promise.all(rows.map(async ([title, tag]) => ({ title, tracks: await get(tag).catch(() => []) })))
  },
  async resolve(t) { return t.uri },
})`,
  },
  {
    id: 'neon-lyrics', name: 'Neon lyrics', version: '1.3.0', author: 'Vi', kind: 'Theme',
    description: 'A neon-sign glow on the line that is being sung.',
    permissions: ['style'],
    settings: [
      { key: 'accent', label: 'Follow the accent color', type: 'toggle', default: false, description: 'Use the cover color (or your fixed accent) instead of the color below' },
      { key: 'color', label: 'Neon color', type: 'color', default: '#ff2bd6' },
      { key: 'glow', label: 'Glow size', type: 'number', default: 22, min: 0, max: 80, description: 'In pixels' },
      { key: 'strength', label: 'Brightness', type: 'number', default: 100, min: 20, max: 200, description: 'How strong the glow is, in percent' },
      { key: 'tube', label: 'Tube look', type: 'toggle', default: true, description: 'A bright, almost white core like a real neon tube' },
      { key: 'flicker', label: 'Flicker', type: 'toggle', default: false, description: 'Now and then the sign flickers' },
    ],
    js: '', css: `html .lyl[data-state='on'], html .nfly .lyl[data-state='on'], html .lylines.synced p.on {
  --nc: color-mix(in srgb, var(--accent) calc(var(--pl-neon-lyrics-accent) * 100%), var(--pl-neon-lyrics-color)); --ng: calc(var(--pl-neon-lyrics-glow) * 1px); --ns: calc(var(--pl-neon-lyrics-strength) / 100);
  color: color-mix(in srgb, var(--nc), #fff calc(var(--pl-neon-lyrics-tube) * 70%)) !important;
  filter: drop-shadow(0 0 calc(var(--ng) * .12) color-mix(in srgb, var(--nc) calc(var(--ns) * 100%), transparent)) drop-shadow(0 0 calc(var(--ng) * .45) color-mix(in srgb, var(--nc) calc(var(--ns) * 90%), transparent)) drop-shadow(0 0 var(--ng) color-mix(in srgb, var(--nc) calc(var(--ns) * 70%), transparent)) !important;
  animation: pl-neon-flicker 5s steps(1) infinite !important;
}
@keyframes pl-neon-flicker { 0%, 100% { opacity: 1; } 91% { opacity: calc(1 - var(--pl-neon-lyrics-flicker) * .45); } 92% { opacity: 1; } 95% { opacity: calc(1 - var(--pl-neon-lyrics-flicker) * .3); } 96% { opacity: 1; } }`,
  },
  {
    id: 'now-playing-log', name: 'Now playing log', version: '1.0.0', author: 'Vi', kind: 'Tool',
    description: 'Example plugin: writes every song you play to the developer console. Read it to learn the API.',
    permissions: ['events'],
    js: `Vinyl.on('track', (t) => { if (t) console.log('now playing:', t.title, '-', t.artist) })`,
  },
]
