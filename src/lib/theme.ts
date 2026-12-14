import type { Settings } from './settings'

export const FONTS: Record<string, { label: string; css: string; load?: () => Promise<unknown> }> = {
  system: { label: 'System default', css: '' },
  inter: { label: 'Inter', css: '"Inter", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/inter/latin-400.css'), import('@fontsource/inter/latin-700.css')]) },
  poppins: { label: 'Poppins', css: '"Poppins", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/poppins/latin-400.css'), import('@fontsource/poppins/latin-700.css')]) },
  montserrat: { label: 'Montserrat', css: '"Montserrat", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/montserrat/latin-400.css'), import('@fontsource/montserrat/latin-700.css')]) },
  grotesk: { label: 'Space Grotesk', css: '"Space Grotesk", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/space-grotesk/latin-400.css'), import('@fontsource/space-grotesk/latin-700.css')]) },
  dmsans: { label: 'DM Sans', css: '"DM Sans", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/dm-sans/latin-400.css'), import('@fontsource/dm-sans/latin-700.css')]) },
  outfit: { label: 'Outfit', css: '"Outfit", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/outfit/latin-400.css'), import('@fontsource/outfit/latin-700.css')]) },
  nunito: { label: 'Nunito (soft)', css: '"Nunito", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/nunito/latin-400.css'), import('@fontsource/nunito/latin-700.css')]) },
  jetbrains: { label: 'JetBrains Mono', css: '"JetBrains Mono", ui-monospace, monospace', load: () => Promise.all([import('@fontsource/jetbrains-mono/latin-400.css'), import('@fontsource/jetbrains-mono/latin-700.css')]) },
  orbitron: { label: 'Orbitron (sci-fi)', css: '"Orbitron", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/orbitron/latin-400.css'), import('@fontsource/orbitron/latin-700.css')]) },
  silkscreen: { label: 'Silkscreen (pixel)', css: '"Silkscreen", system-ui, sans-serif', load: () => Promise.all([import('@fontsource/silkscreen/latin-400.css'), import('@fontsource/silkscreen/latin-700.css')]) },
  vt323: { label: 'VT323 (terminal)', css: '"VT323", ui-monospace, monospace', load: () => Promise.all([import('@fontsource/vt323/latin-400.css')]) },
  mono: { label: 'Cascadia / Consolas', css: '"Cascadia Code", Consolas, ui-monospace, monospace' },
  custom: { label: 'Other (type its name)', css: '' },
}

function tag(id: string): HTMLStyleElement {
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (!el) { el = document.createElement('style'); el.id = id; document.head.appendChild(el) }
  return el
}

export function applyTheme(s: Pick<Settings, 'themeFont' | 'themeFontCustom' | 'themeOpacity' | 'themeBlur' | 'themeMesh' | 'panelTint' | 'customCss'>) {
  let css = ''
  const name = s.themeFontCustom.replace(/["\\;{}<>]/g, '').trim()
  const font = s.themeFont === 'custom' ? (name ? `"${name}", system-ui, sans-serif` : '') : FONTS[s.themeFont]?.css ?? ''
  if (s.themeFont !== 'custom') FONTS[s.themeFont]?.load?.().catch(() => {})
  if (font) css += `:root { --font: ${font}; --lyfont: ${font}; }\n`
  const op = Math.max(0, Math.min(s.themeMesh ? 62 : 100, s.themeOpacity))
  if (op < 100) {
    css += `:root:root:root { --bg-max: 1; }\n`
    css += `.left > section, .nav, .lib, .right { background: color-mix(in srgb, var(--panel) ${op}%, transparent); }\n`
    css += `.main { background: linear-gradient(180deg, var(--hero-from), transparent 340px), color-mix(in srgb, var(--panel) ${op}%, transparent); background-repeat: no-repeat; }\n`
    css += `.bar { background: color-mix(in srgb, var(--bar-bg) ${op}%, transparent); }\n`
  }
  if (s.themeBlur > 0) css += `.left > section, .nav, .lib, .main, .right, .bar { backdrop-filter: blur(${Math.min(60, s.themeBlur)}px) saturate(1.3); }\n`
  tag('vi-theme').textContent = css
  document.documentElement.classList.toggle('vi-mesh', s.themeMesh)
  document.documentElement.classList.toggle('vi-notint', s.panelTint === false)
  tag('vi-custom').textContent = s.customCss.slice(0, 60000)
}
