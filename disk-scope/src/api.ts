// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { DriveInfo, ScanResult, Snapshot, DiffEntry, CleanupResult, HashResult, ScheduleConfig } from './types'
import { t } from './i18n'
import { generateHtmlReport, generateCsvReport } from './report'

// Dual mode: Tauri desktop uses IPC invoke; browser dev mode uses HTTP
const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core')
  return tauriInvoke<T>(cmd, args)
}

let localToken: string | null = null

async function ensureLocalToken(): Promise<string | null> {
  if (localToken) return localToken
  try {
    const res = await fetch('/api/health')
    if (!res.ok) return null
    const data = await res.json()
    localToken = typeof data.token === 'string' ? data.token : null
    return localToken
  } catch { return null }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = await ensureLocalToken()
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-DiskScope-Token': token } : {}),
      ...(init?.headers || {}),
    },
  })
  const data = await res.json()
  if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`)
  return data as T
}

export const api = {
  health: () => isTauri()
    ? invoke<{ ok: boolean; version: string; engine: string }>('health')
    : req<{ ok: boolean; version: string; engine: string }>('/api/health'),

  drives: async () => {
    if (isTauri()) return { drives: await invoke<DriveInfo[]>('list_drives') }
    return req<{ drives: DriveInfo[] }>('/api/drives')
  },

  scan: (drive: string, opts?: Record<string, number>) => {
    if (isTauri()) return invoke<ScanResult>('scan_drive', { drive, ...opts })
    return req<ScanResult>('/api/scan', { method: 'POST', body: JSON.stringify({ drive, ...opts }) })
  },

  snapshots: async () => {
    if (isTauri()) return { snapshots: await invoke<Snapshot[]>('list_snapshots') }
    return req<{ snapshots: Snapshot[] }>('/api/snapshots')
  },

  saveSnapshot: async (name: string, result: ScanResult) => {
    if (isTauri()) return { ok: true, id: await invoke<string>('save_snapshot', { name, result }) }
    return req<{ ok: boolean; id: string }>('/api/snapshots', {
      method: 'POST', body: JSON.stringify({ name, result }),
    })
  },

  loadSnapshot: (id: string) => {
    if (isTauri()) return invoke<Snapshot>('load_snapshot', { id })
    return req<Snapshot>('/api/snapshots/load', { method: 'POST', body: JSON.stringify({ id }) })
  },
  deleteSnapshot: async (id: string): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('delete_snapshot', { id })
    const r = await req<{ ok: boolean; deleted: boolean }>('/api/snapshots/delete', {
      method: 'POST', body: JSON.stringify({ id }),
    })
    return r.deleted
  },

  diff: async (a: string, opts?: { current?: ScanResult; b?: string }) => {
    if (isTauri()) {
      if (opts?.b) return { entries: await invoke<DiffEntry[]>('compare_snapshots', { a, b: opts.b }) }
      return { entries: await invoke<DiffEntry[]>('compare_snapshot', { a, current: opts?.current }) }
    }
    return req<{ entries: DiffEntry[] }>('/api/diff', {
      method: 'POST', body: JSON.stringify({ a, result: opts?.current, b: opts?.b }),
    })
  },

  cleanup: async (paths: string[]): Promise<CleanupResult> => {
    if (isTauri()) {
      return invoke<CleanupResult>('cleanup_files', { paths })
    }
    // Browser mode: demo only, no real deletion
    const res = await req<{ ok: boolean; message: string }>('/api/cleanup', {
      method: 'POST', body: JSON.stringify({ paths, bytes: 0 }),
    })
    return {
      ok: true, succeeded: paths.length, failed: 0, freedBytes: 0,
      items: paths.map((p) => ({ path: p, ok: true, message: res.message })),
      toRecycleBin: false,
    }
  },

  openFile: async (path: string): Promise<void> => {
    if (isTauri()) return invoke<void>('open_file', { path })
    throw new Error(t('err.browserOpen'))
  },

  checkRisk: async (path: string): Promise<'safe' | 'protected'> => {
    if (isTauri()) {
      const r = await invoke<string>('check_risk', { path })
      return r === 'protected' ? 'protected' : 'safe'
    }
    // Mirror the Rust safety rules in browser mode
    const lower = path.toLowerCase().replace(/\//g, '\\')
    if (!/^[a-z]:\\/.test(lower)) return 'protected'
    const rest = lower.slice(3)
    const dirs = ['windows', 'program files', 'program files (x86)', 'programdata', 'users',
      'system volume information', '$recycle.bin', 'recovery', 'boot', '$winreagent',
      'windows.old', 'documents and settings', 'msocache', 'perflogs', '$sysreset']
    const rootFiles = ['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp',
      'bootmgr', 'bootmgr.efi', 'bootsect.bak', '$boot']
    const first = rest.split('\\')[0]
    if (dirs.includes(first)) return 'protected'
    if (!rest.includes('\\') && rootFiles.includes(rest)) return 'protected'
    return 'safe'
  },

  isAdmin: async (): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('is_admin')
    return false
  },

  getPendingScan: async (): Promise<string | null> => {
    if (isTauri()) return invoke<string | null>('get_pending_scan')
    return null
  },

  restartAsAdmin: async (drive: string): Promise<void> => {
    if (isTauri()) return invoke<void>('restart_as_admin', { drive })
    throw new Error(t('err.browserElevate'))
  },

  htmlReport: async (result: ScanResult, diff?: DiffEntry[]): Promise<string> =>
    generateHtmlReport(result, diff),

  csvReport: async (result: ScanResult): Promise<string> =>
    generateCsvReport(result),

  hashDuplicates: async (candidates: { hash: string; size: number; files: string[] }[]): Promise<HashResult> => {
    if (isTauri()) return invoke<HashResult>('hash_duplicates', { candidates })
    return req<HashResult>('/api/hash-duplicates', {
      method: 'POST', body: JSON.stringify({ candidates }),
    })
  },

  configureSchedule: async (config: ScheduleConfig): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('configure_schedule', { config })
    return config.enabled // Browser mode simulates scheduling on the frontend only
  },

  scheduleStatus: async (): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('schedule_status')
    return false
  },
}
