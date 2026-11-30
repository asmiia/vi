import { invoke } from '@tauri-apps/api/core'

/** True when running inside the Tauri shell (the Rust backend is reachable). */
export const isTauri = '__TAURI_INTERNALS__' in window

export const rust = <T,>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args)
