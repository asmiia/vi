import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import ColorPicker from './ColorPicker'
import { catalog, type CatalogEntry } from '../lib/catalog'
import { pluginInfo, setPluginEnabled, setPluginSetting, settingValue, type PluginInfo, type SettingDef } from '../lib/plugins'
import { isTauri, rust } from '../lib/native'
import { describePerms } from '../lib/sandbox'
import Select from './Select'
import { I, IC } from './icons'

type Tab = 'all' | 'extensions' | 'themes' | 'installed'
const TABS: [Tab, string][] = [['all', 'All'], ['extensions', 'Extensions'], ['themes', 'Themes'], ['installed', 'Installed']]

const KIND: Record<string, { d: ReactNode; hue: string }> = {
  Theme: { d: IC.palette, hue: '#7a5ea8' },
  Music: { d: IC.radio, hue: '#2f8a80' },
  Tool: { d: IC.terminal, hue: '#52759c' },
}
const kindIcon = (kind: string) => <div className="pico alt"><I d={(KIND[kind] ?? { d: IC.plug }).d} size={22} /></div>

export default function PluginDirectory() {
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [sort, setSort] = useState('Name')
  const [, bump] = useState(0)
  const [restart, setRestart] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [url, setUrl] = useState('')
  const [open, setOpen] = useState('')
  const [view, setViewState] = useState<'grid' | 'list'>(() => { try { return localStorage.getItem('vinyl.plugins.view') === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: 'grid' | 'list') => { setViewState(v); try { localStorage.setItem('vinyl.plugins.view', v) } catch { } }

  const config = (p?: PluginInfo) => (p && open === p.id && p.settings?.length ? createPortal(
    <div className="imask" onMouseDown={() => setOpen('')}>
      <div className="idlg" role="dialog" aria-label={p.name + ' options'} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') setOpen('') }}>
        <h3>{p.name}</h3>
        <Config p={p} onChange={() => { setRestart(false); bump((n) => n + 1) }} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}><button className="btn pri" onClick={() => setOpen('')}>Done</button></div>
      </div>
    </div>, document.body) : null)

  const run = async (id: string, f: () => Promise<void>) => {
    setBusy(id); setErr('')
    try { await f(); setRestart(true) } catch (e) { setErr(typeof e === 'string' ? e : e instanceof Error ? e.message : 'Failed') }
    setBusy(''); bump((n) => n + 1)
  }
  const add = (p: PluginInfo) => { if (!pluginInfo.some((x) => x.id === p.id)) pluginInfo.push(p) }
  const install = (c: CatalogEntry) => run(c.id, async () => {
    await rust('plugin_install', { id: c.id, manifest: JSON.stringify({ name: c.name, version: c.version, author: c.author, description: c.description, permissions: c.permissions, settings: c.settings ?? [] }), js: c.js, css: c.css ?? '' })
    setPluginEnabled(c.id, true)
    add({ id: c.id, name: c.name, version: c.version, description: c.description, author: c.author, enabled: true, sources: [], settings: c.settings ?? [], permissions: c.permissions })
  })
  const remove = (id: string) => run(id, async () => {
    await rust('plugin_remove', { id })
    const i = pluginInfo.findIndex((p) => p.id === id)
    if (i >= 0) pluginInfo.splice(i, 1)
  })
  const toggle = (p: PluginInfo) => { setPluginEnabled(p.id, !p.enabled); p.enabled = !p.enabled; setRestart(true); bump((n) => n + 1) }
  const [pending, setPending] = useState<{ id: string; manifest: string; js: string; css: string; m: { name?: string; version?: string; description?: string; author?: string; trusted?: boolean; permissions?: string[]; settings?: SettingDef[] } } | null>(null)
  const finishInstall = () => run('url', async () => {
    if (!pending) return
    const { id, manifest, js, css, m } = pending
    await rust('plugin_install', { id, manifest, js, css })
    setPluginEnabled(id, !m.trusted)
    add({ id, name: m.name!, version: m.version ?? '', description: m.description ?? '', author: m.author ?? '', enabled: !m.trusted, sources: [], trusted: m.trusted === true, permissions: Array.isArray(m.permissions) ? m.permissions.map(String) : [], settings: Array.isArray(m.settings) ? m.settings : [] })
    setPending(null)
    setUrl('')
  })
  const fromUrl = () => run('url', async () => {
    const base = url.trim().replace(/\/?$/, '/')
    if (!/^https:\/\//.test(base)) throw new Error('Use an https:// folder URL that contains manifest.json and index.js')
    const get = async (f: string, need: boolean) => {
      const r = await rust<{ status: number; text: string }>('plugin_fetch', { req: { url: base + f, allow: [new URL(base).hostname] } })
      if (r.status !== 200) { if (need) throw new Error(`${f} not found at that URL`); return '' }
      return r.text
    }
    const manifest = await get('manifest.json', true)
    const m = JSON.parse(manifest) as { trusted?: boolean; permissions?: string[]; settings?: SettingDef[]; name?: string; version?: string; description?: string; author?: string }
    const id = (m.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (id.length < 2) throw new Error('manifest.json needs a "name"')
    setPending({ id, manifest, js: await get('index.js', true), css: await get('style.css', false), m: m as NonNullable<typeof pending>['m'] })
  })

  const cards = useMemo(() => {
    const s = q.trim().toLowerCase()
    const hit = (...t: string[]) => !s || t.join(' ').toLowerCase().includes(s)
    return {
      cat: catalog.filter((c) => hit(c.name, c.description, c.kind, c.author)),
      mine: pluginInfo.filter((p) => !catalog.some((c) => c.id === p.id) && hit(p.name, p.description, p.author)),
    }
  }, [q, pluginInfo.length])

  const managing = (p: PluginInfo) => (
    <>
      {!!p.settings?.length && <button className={'btn sq' + (open === p.id ? ' pri' : '')} title="Options" aria-label="Options" onClick={() => setOpen(open === p.id ? '' : p.id)}><I d={IC.gear} size={16} /></button>}
      <button className="btn" onClick={() => toggle(p)}>{p.enabled ? 'Disable' : 'Enable'}</button>
      <button className="btn sq" title="Remove" aria-label="Remove" disabled={busy === p.id} onClick={() => remove(p.id)}><I d={IC.x} size={16} /></button>
    </>
  )
  const list: { key: string; name: string; installed: boolean; tab: Tab; el: () => ReactNode }[] = []
  cards.cat.forEach((c) => {
    const info = pluginInfo.find((p) => p.id === c.id)
    list.push({ key: c.id, name: c.name, installed: !!info, tab: c.kind === 'Theme' ? 'themes' : 'extensions', el: () => (
      <PluginCard
        icon={kindIcon(c.kind)} image={`/plugins/${c.id}.png`} hue={KIND[c.kind]?.hue} name={c.name} tag={c.kind} author={c.author} desc={c.description}
        error={info?.error}
        meta={info ? <span className="pinstalled"><I d={IC.check} size={14} /> Installed</span> : <Perms list={c.permissions} compact />}
        actions={info ? managing(info) : <button className="btn pri" disabled={!isTauri || busy === c.id} onClick={() => install(c)}>{busy === c.id ? 'Installing…' : 'Install'}</button>}
        extra={config(info)}
      />) })
  })
  cards.mine.forEach((p) => list.push({ key: p.id, name: p.name, installed: true, tab: 'extensions', el: () => (
    <PluginCard
      icon={<div className="pico alt"><I d={IC.plug} size={22} /></div>} name={p.name} tag="Installed" author={p.author} desc={p.description || p.id}
      error={p.error}
      meta={<Perms list={p.permissions} trusted={p.trusted} compact />}
      actions={managing(p)}
      extra={config(p)}
    />) }))
  const items = list
    .filter((x) => tab === 'all' || (tab === 'installed' ? x.installed : x.tab === tab))
    .sort((a, b) => (sort === 'Installed first' && a.installed !== b.installed ? (a.installed ? -1 : 1) : a.name.localeCompare(b.name)))

  return (
    <div className="pdir">
      <header className="pdh">
        <nav className="ptabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</nav>
        <div className="pdbar">
          <label className="pdsearch"><I d={IC.search} size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plugins" spellCheck={false} /></label>
          <Select label="Sort by" value={sort} options={['Name', 'Installed first']} onChange={setSort} />
          <div className="vtoggle" role="group" aria-label="Layout">
            <button className={view === 'grid' ? 'on' : ''} aria-label="Grid" title="Grid" onClick={() => setView('grid')}><I d={IC.grid} size={18} /></button>
            <button className={view === 'list' ? 'on' : ''} aria-label="List" title="List" onClick={() => setView('list')}><I d={IC.rows} size={18} /></button>
          </div>
          {isTauri && <button className="btn" onClick={() => rust('plugins_open').catch(() => {})}>Open folder</button>}
        </div>
        {restart && <div className="pdnote">Restart needed to apply changes. <button className="btn pri" onClick={() => location.reload()}>Restart now</button></div>}
        {err && <div className="pdnote err">{err}</div>}
      </header>

      <div className={'pgrid ' + view}>
        {items.map((it) => <Fragment key={it.key}>{it.el()}</Fragment>)}
        {!items.length && <p className="pempty">Nothing here yet.</p>}
      </div>

      {isTauri && (
        <div className="pinst">
          {pending && (
            <div className="pdnote warn">
              <div>
                <b>Install “{pending.m.name}”?</b>
                <Perms list={pending.m.permissions} trusted={pending.m.trusted} />
                {pending.m.trusted && <small className="perr">This plugin asks for full access: it can read your Spotify login and everything Vi can do. It will stay switched off until you enable it yourself.</small>}
              </div>
              <span><button className="btn pri" disabled={busy === 'url'} onClick={finishInstall}>Install</button> <button className="btn" onClick={() => setPending(null)}>Cancel</button></span>
            </div>
          )}
          <h3>Install from a link</h3>
          <p>An https folder URL that contains <code>manifest.json</code> and <code>index.js</code> (for example a GitHub raw folder). You see what a plugin can do before it installs: only install ones you trust.</p>
          <div className="pdbar">
            <label className="pdsearch"><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://raw.githubusercontent.com/you/plugin/main/" spellCheck={false} /></label>
            <button className="btn pri" disabled={!url.trim() || busy === 'url'} onClick={fromUrl}>{busy === 'url' ? 'Installing…' : 'Install'}</button>
          </div>
        </div>
      )}
    </div>
  )
}

function Config({ p, onChange }: { p: PluginInfo; onChange: () => void }) {
  const set = (d: SettingDef, v: unknown) => { setPluginSetting(p, d.key, v); onChange(); dispatchEvent(new CustomEvent('vi-plugin-setting', { detail: p.sources })) }
  return (
    <div className="pset">
      {p.settings!.map((d) => {
        const v = settingValue(p, d.key)
        return (
          <label key={d.key} className="pfield">
            <span>{d.label}{d.description && <small>{d.description}</small>}</span>
            {d.type === 'toggle' ? <button type="button" role="switch" aria-checked={!!v} aria-label={d.label} className={'switch' + (v ? ' on' : '')} onClick={() => set(d, !v)}><i /></button>
              : d.type === 'select' ? <Select value={String(v)} options={d.options ?? []} onChange={(x) => set(d, x)} />
              : d.type === 'number' ? <input type="number" min={d.min} max={d.max} value={Number(v)} onChange={(e) => set(d, Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, Number(e.target.value) || 0)))} />
              : d.type === 'color' ? <ColorPicker value={String(v)} label={d.label} onChange={(x) => set(d, x)} />
              : <input type="text" value={String(v ?? '')} onChange={(e) => set(d, e.target.value)} />}
          </label>
        )
      })}
    </div>
  )
}

function Perms({ list, trusted, compact }: { list?: string[]; trusted?: boolean; compact?: boolean }) {
  const lines = describePerms(list ?? [], !!trusted)

  if (compact) return <span className={'psum' + (trusted ? ' bad' : '')} title={lines.join(' · ')}>{trusted ? 'Full access' : lines.length === 1 && !(list ?? []).length ? 'No permissions' : `Sandboxed · ${(list ?? []).length} permission${(list ?? []).length === 1 ? '' : 's'}`}</span>
  return (
    <ul className={'pperm' + (trusted ? ' bad' : '')}>
      {describePerms(list ?? [], !!trusted).map((l) => <li key={l}>{l}</li>)}
    </ul>
  )
}

function PluginCard({ icon, image, hue, name, tag, author, desc, error, meta, actions, extra }: { icon: ReactNode; image?: string; hue?: string; name: string; tag: string; author?: string; desc: string; error?: string; meta: ReactNode; actions: ReactNode; extra?: ReactNode }) {
  return (
    <article className="pc">
      <div className={'pc-prev' + (image ? ' has-img' : '')} style={!image && hue ? { background: `linear-gradient(135deg, ${hue}, color-mix(in srgb, ${hue} 50%, #000))` } : undefined}>{image ? <img src={image} alt="" draggable={false} /> : icon}</div>
      <div className="pc-main">
        <div className="pc-title"><b>{name}</b><span className="ptag">{tag}</span></div>
        {author && <div className="pc-by">{author}</div>}
        <p>{desc}</p>
        {error && <small className="perr">Failed: {error}</small>}
      </div>
      <div className="pc-foot"><span className="pc-meta">{meta}</span><span className="pc-act">{actions}</span></div>
      {extra && <div className="pc-extra">{extra}</div>}
    </article>
  )
}
