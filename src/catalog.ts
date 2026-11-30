import type { SettingDef } from './plugins'

/** Plugins that ship inside Vi and can be installed from the directory with one click. */
export interface CatalogEntry { id: string; name: string; version: string; author: string; description: string; kind: 'Music' | 'Theme' | 'Tool'; settings?: SettingDef[]; permissions: string[]; js: string; css?: string }

export const catalog: CatalogEntry[] = [
  {
    id: 'internet-radio', name: 'Internet Radio', version: '1.0.0', author: 'Vi', kind: 'Music',
    description: 'Search and play live radio stations from around the world (radio-browser.info).',
    permissions: ['source', 'network:de1.api.radio-browser.info', 'audio:any'],
    settings: [{ key: 'limit', label: 'Stations per search', type: 'number', default: 30, min: 5, max: 100 }],
    js: `Vinyl.registerPlugin({
  id: 'radio', name: 'Internet Radio', color: '#ffb020',
  async search(q) {
    const r = await Vinyl.fetch('https://de1.api.radio-browser.info/json/stations/search?hidebroken=true&limit=' + (Vinyl.settings.get('limit') || 30) + '&order=clickcount&reverse=true&name=' + encodeURIComponent(q))
    return (await r.json()).map((s) => ({
      id: s.stationuuid, title: s.name.trim(), artist: [s.country, s.tags.split(',')[0]].filter(Boolean).join(' · ') || 'Live radio',
      art: s.favicon.startsWith('https://') ? s.favicon : undefined, durationMs: 0, uri: s.url_resolved,
    }))
  },
  async resolve(t) { return t.uri },
})`,
  },
  {
    id: 'neon-lyrics', name: 'Neon lyrics', version: '1.0.0', author: 'Vi', kind: 'Theme',
    description: 'A hot-pink glow on the line that is being sung.',
    permissions: ['style'],
    settings: [
      { key: 'color', label: 'Glow color', type: 'color', default: '#ff3ea5' },
      { key: 'glow', label: 'Glow size', type: 'number', default: 24, min: 0, max: 80, description: 'In pixels' },
    ],
    js: '', css: `.lylines.synced p.on { text-shadow: 0 0 calc(var(--pl-neon-lyrics-glow) * 1px) var(--pl-neon-lyrics-color), 0 0 calc(var(--pl-neon-lyrics-glow) * 2.5px) var(--pl-neon-lyrics-color); }`,
  },
  {
    id: 'now-playing-log', name: 'Now playing log', version: '1.0.0', author: 'Vi', kind: 'Tool',
    description: 'Example plugin: writes every song you play to the developer console. Read it to learn the API.',
    permissions: ['events'],
    js: `Vinyl.on('track', (t) => { if (t) console.log('now playing:', t.title, '-', t.artist) })`,
  },
]
