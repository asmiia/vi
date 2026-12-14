
const mine = (k: string) => k.startsWith('vinyl.') || k.startsWith('vi.')

export function exportBackup() {
  const data: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (mine(k)) data[k] = localStorage.getItem(k) ?? '' }
  const blob = new Blob([JSON.stringify({ app: 'vi', version: 1, at: Date.now(), data })], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `vi-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  return Object.keys(data).length
}

export async function importBackup(file: File) {
  let j: { app?: string; data?: Record<string, string> }
  try { j = JSON.parse(await file.text()) } catch { throw new Error('That file is not a Vi backup.') }
  if (j.app !== 'vi' || !j.data || typeof j.data !== 'object') throw new Error('That file is not a Vi backup.')
  const keys = Object.keys(j.data).filter((k) => mine(k) && typeof j.data![k] === 'string')
  for (const k of keys) localStorage.setItem(k, j.data[k])
  return keys.length
}
