
import { rank } from './rank'
import type { Track } from '../types'
const t = (title: string, artist: string, art = 'x'): Track => ({ id: title + artist, provider: 'youtube', title, artist, art, durationMs: 1, uri: '' })
const ok = (c: boolean, m: string) => { if (!c) throw new Error('FAIL ' + m) }

let r = rank([t('cydia song', 'Someone'), t('12 gauge', 'cydia'), t('bolla', 'Cydia'), t('x', 'cydia & y'), t('Other', 'Band')], 'cydia')
ok(r[r.length - 1].artist !== 'cydia' && r.slice(0, 3).every((x) => /cydia/i.test(x.artist)), 'artist query puts the artist first')

r = rank([t('Halo (slowed + reverb)', 'Fan'), t('Halo 10 hours', 'Loop'), t('Halo', 'Beyoncé')], 'halo')
ok(r[0].title === 'Halo' && !r.some((x) => /10 hours/.test(x.title)), 'exact title first, compilations removed')

r = rank([t('Halo', 'Beyoncé'), t('Halo slowed', 'Fan')], 'halo slowed')
ok(r[0].title === 'Halo slowed', 'slowed kept when asked')

ok(rank([t('x', 'B'), t('Beyoncé', 'A')], 'beyonce')[0].title === 'Beyoncé', 'accents folded')
ok(rank([t('x', 'B'), t('Ты тушишь', 'A')], 'ты тушишь')[0].title === 'Ты тушишь', 'cyrillic')
console.log('rank ok')
