// A music plugin in ~15 lines: say how to search and how to get an audio URL, Vinyl does the rest.
Vinyl.registerPlugin({
  id: 'radio',
  name: 'Internet Radio',
  color: '#ffb020',
  async search(q) {
    const r = await Vinyl.fetch('https://de1.api.radio-browser.info/json/stations/search?hidebroken=true&limit=30&order=clickcount&reverse=true&name=' + encodeURIComponent(q))
    return (await r.json()).map((s) => ({
      id: s.stationuuid, title: s.name.trim(), artist: [s.country, s.tags.split(',')[0]].filter(Boolean).join(' · ') || 'Live radio',
      art: s.favicon.startsWith('https://') ? s.favicon : undefined, durationMs: 0, uri: s.url_resolved,
    }))
  },
  async resolve(t) { return t.uri },
})
