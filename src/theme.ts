import type { Settings } from './settings'

/** Theme editor + custom CSS: two <style> tags the settings drive, so a change shows at once. */
export const FONTS: Record<string, { label: string; css: string }> = {
  system: { label: 'System default', css: '' },
  serif: { label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  mono: { label: 'Monospace', css: '"Cascadia Code", Consolas, ui-monospace, monospace' },
  rounded: { label: 'Rounded', css: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif' },
  humanist: { label: 'Humanist', css: '"Gill Sans", Calibri, "Segoe UI", sans-serif' },
  custom: { label: 'Other (type its name)', css: '' },
}

function tag(id: string): HTMLStyleElement {
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (!el) { el = document.createElement('style'); el.id = id; document.head.appendChild(el) }
  return el
}

export function applyTheme(s: Pick<Settings, 'themeFont' | 'themeFontCustom' | 'themeOpacity' | 'themeBlur' | 'themeMesh' | 'customCss'>) {
  let css = ''
  const name = s.themeFontCustom.replace(/["\\;{}<>]/g, '').trim()
  const font = s.themeFont === 'custom' ? (name ? `"${name}", system-ui, sans-serif` : '') : FONTS[s.themeFont]?.css ?? ''
  if (font) css += `:root { --font: ${font}; }\n`
  const op = Math.max(20, Math.min(100, s.themeOpacity))
  if (op < 100) {
    css += `.left > section, .nav, .lib, .right { background: color-mix(in srgb, var(--panel) ${op}%, transparent); }\n`
    css += `.main { background: linear-gradient(180deg, var(--hero-from), transparent 340px), color-mix(in srgb, var(--panel) ${op}%, transparent); background-repeat: no-repeat; }\n`
    css += `.bar { background: color-mix(in srgb, var(--bar-bg) ${op}%, transparent); }\n`
  }
  if (s.themeBlur > 0) css += `.left > section, .nav, .lib, .main, .right, .bar { backdrop-filter: blur(${Math.min(60, s.themeBlur)}px) saturate(1.3); }\n`
  tag('vi-theme').textContent = css
  document.documentElement.classList.toggle('vi-mesh', s.themeMesh)
  tag('vi-custom').textContent = s.customCss.slice(0, 60000) // your own CSS goes last, so it wins
}
