import type { ProviderId, Section, Track } from './types'

// Dev-only preview data (open /?demo). Covers are generated SVGs so nothing needs the network.
const cover = (h1: number, h2: number, shape: number) =>
  'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${h1} 70% 55%)"/><stop offset="1" stop-color="hsl(${h2} 65% 30%)"/></linearGradient></defs>` +
    `<rect width="300" height="300" fill="url(#g)"/><circle cx="${100 + shape * 20}" cy="${190 - shape * 10}" r="${70 + shape * 6}" fill="hsl(${h2} 80% 70% / .45)"/></svg>`)

const rows: [string, string, string, number, ProviderId, number, number][] = [
  ['Sunflower', 'Post Malone, Swae Lee', 'Spider-Man: Into the Spider-Verse', 158000, 'spotify', 25, 160],
  ['The Breeze', 'Kenny Sharp', 'The Breeze', 156000, 'spotify', 200, 260],
  ['Wait a While', 'Leif Vollebekk', 'New Ways', 199000, 'apple', 350, 20],
  ['How Do I Tell You', 'Lily Moore', 'Moore Moore Mixtape', 71000, 'spotify', 280, 330],
  ['Carry Me Along', 'Ron Artis II', 'Soul Stated', 298000, 'local', 10, 40],
  ['Walk on', 'Braddigan', 'The Captive', 157000, 'apple', 170, 210],
  ['A Change Is Gonna Come', 'Coast, Gary Clark Jr.', 'A Change Is Gonna Come', 204000, 'spotify', 45, 15],
  ['All Yours', 'APRE', 'Mahogany Sessions', 168000, 'local', 120, 180],
]

export const demoTracks: Track[] = rows.map(([title, artist, album, durationMs, provider, h1, h2], i) => ({
  id: `demo${i}`, provider, title, artist, album, durationMs, uri: '', art: cover(h1, h2, i),
}))

export const demoSections: Section[] = [
  { title: 'Made for you', provider: 'spotify', tracks: demoTracks.filter((t) => t.provider === 'spotify') },
  { title: 'Recently played on Apple Music', provider: 'apple', tracks: demoTracks.filter((t) => t.provider === 'apple') },
  { title: 'Your local files', provider: 'local', tracks: demoTracks.filter((t) => t.provider === 'local') },
]
