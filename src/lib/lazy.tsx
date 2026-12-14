import { lazy, Suspense, type ComponentType } from 'react'

export function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  const C = lazy(load)
  const Page = (p: P) => <Suspense fallback={null}><C {...(p as any)} /></Suspense>
  Page.warm = () => { void load() }
  return Page
}

export const whenIdle = (fn: () => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback
  setTimeout(() => (ric ? ric(fn, { timeout: 4000 }) : fn()), 2500)
}
