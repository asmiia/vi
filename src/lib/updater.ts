import { isTauri } from './native'

export async function checkForUpdate(): Promise<string> {
  if (!isTauri) return ''
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const up = await check()
    if (!up) return ''
    const install = async () => {
      await up.downloadAndInstall()
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    }
    dispatchEvent(new CustomEvent('vi-update', { detail: { version: up.version, install } }))
    return up.version
  } catch (e) {
    console.warn('update check failed', e)
    return ''
  }
}
