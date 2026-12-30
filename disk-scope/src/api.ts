// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { DriveInfo, DiskHealth, ScanResult, Snapshot, DiffEntry, CleanupResult, CleanupLogEntry, HashResult, ScheduleConfig, InstalledApp } from './types'
import { t } from './i18n'
import { generateHtmlReport, generateCsvReport } from './report'
import policy from '../shared/policy.json'

export interface AppSettings {
  exclude: string[]
  snapshotRetention: number
  auditLogEnabled: boolean
  theme: 'dark' | 'light' | 'system'
  agingDays: number
  minNodeSize: number
  tempExtensions: string[]
  uncRoots: string[]
  cloudRoots: string[]
  doubleClickAction: 'open' | 'explore' | 'drill'
}

export const DEFAULT_SETTINGS: AppSettings = {
  exclude: [], snapshotRetention: 50, auditLogEnabled: true,
  theme: 'dark', agingDays: 180, minNodeSize: 0, tempExtensions: [],
  uncRoots: [], cloudRoots: [], doubleClickAction: 'open',
}

/** Parse user-entered UNC roots: only well-formed `\\server\share` entries survive. */
export function parseUncRoots(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(/[\r\n,]+/)) {
    const s = raw.trim().replace(/\//g, '\\').replace(/\\+$/, '')
    if (!/^\\\\[^\\]+\\[^\\]+$/.test(s)) continue
    if (/[<>:"|?*]/.test(s)) continue
    const key = s.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
  }
  return out
}

/** Parse user-entered cloud-sync folders: local absolute subdirectories only. */
export function parseCloudRoots(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(/[\r\n,]+/)) {
    const s = raw.trim().replace(/\//g, '\\').replace(/\\+$/, '')
    if (!/^[A-Za-z]:\\.+/.test(s) || s.includes('..') || /[<>:"|?*]/.test(s.slice(3))) continue
    const key = s.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
  }
  return out
}

// Dual mode: Tauri desktop uses IPC invoke; browser dev mode uses HTTP
const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core')
  return tauriInvoke<T>(cmd, args)
}

// Injected by the Vite dev server from a user-local token file; never fetched over HTTP.
declare const __DISKSCOPE_LOCAL_TOKEN__: string | undefined

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = typeof __DISKSCOPE_LOCAL_TOKEN__ === 'string' ? __DISKSCOPE_LOCAL_TOKEN__ : ''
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

function localCloudRoots(): string[] {
  try {
    const s = JSON.parse(localStorage.getItem('diskscope.settings') || '{}')
    return Array.isArray(s.cloudRoots) ? s.cloudRoots : []
  } catch { return [] }
}

function checkRiskLocal(path: string): 'safe' | 'protected' {
  const s = path.trim().replace(/\//g, '\\')
  if (!/^[A-Za-z]:\\/.test(s)) return 'protected'
  const stack: string[] = [s.slice(0, 2)]
  for (const part of s.slice(3).split('\\')) {
    if (part === '' || part === '.') continue
    if (part === '..') { if (stack.length > 1) stack.pop(); continue }
    stack.push(part)
  }
  const lower = stack.join('\\').toLowerCase()
  if (!/^[a-z]:\\/.test(lower) || lower.length <= 3) return 'protected'
  for (const r of localCloudRoots()) {
    const norm = String(r).trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    if (norm.length > 3 && (lower === norm || lower.startsWith(`${norm}\\`))) return 'protected'
  }
  const parts = lower.slice(3).split('\\').filter(Boolean)
  const first = parts[0]
  if (first && (policy.protectedTrees as string[]).includes(first)) return 'protected'
  if (first && (policy.protectedSelfDirs as string[]).includes(first) && parts.length <= 2) return 'protected'
  const last = parts[parts.length - 1]
  if (last && (policy.protectedFileNames as string[]).includes(last)) return 'protected'
  return 'safe'
}

export const api = {
  health: () => isTauri()
    ? invoke<{ ok: boolean; version: string; engine: string }>('health')
    : req<{ ok: boolean; version: string; engine: string }>('/api/health'),

  logUi: (msg: string): Promise<void> => isTauri()
    ? invoke<void>('log_ui', { msg })
    : Promise.resolve(),

  drives: async () => {
    if (isTauri()) return { drives: await invoke<DriveInfo[]>('list_drives') }
    return req<{ drives: DriveInfo[] }>('/api/drives')
  },

  resolveOwners: async (paths: string[]): Promise<Record<string, string>> => {
    if (isTauri()) return invoke<Record<string, string>>('resolve_owners', { paths })
    return {} // Browser preview has no local ACL access
  },

  diskHealth: async (drive: string): Promise<DiskHealth> => {
    if (isTauri()) return invoke<DiskHealth>('disk_health', { drive })
    return {
      drive, vendor: '', model: '', firmware: '', bus: '', removable: false,
      smartSupported: false, smartFailing: false, temperatureC: null, status: 'unsupported',
    }
  },

  scan: (drive: string, opts?: { maxDepth?: number; maxFiles?: number; maxChildren?: number }) => {
    // Tauri binds Rust parameters by their snake_case names; the Node service uses camelCase.
    const args = isTauri()
      ? {
        drive,
        ...(opts?.maxDepth !== undefined ? { max_depth: opts.maxDepth } : {}),
        ...(opts?.maxFiles !== undefined ? { max_files: opts.maxFiles } : {}),
        ...(opts?.maxChildren !== undefined ? { max_children: opts.maxChildren } : {}),
      }
      : { drive, ...opts }
    if (isTauri()) return invoke<ScanResult>('scan_drive', args)
    return req<ScanResult>('/api/scan', { method: 'POST', body: JSON.stringify(args) })
  },

  scanAsync: async (
    drive: string,
    onProgress?: (p: { drive: string; phase: string; files: number; bytes: number; elapsedMs: number; paused?: boolean }) => void,
    onCancelled?: () => void,
  ): Promise<ScanResult> => {
    if (!isTauri()) return api.scan(drive)
    const trace = (m: string) => { void api.logUi(`scanAsync ${m} drive=${drive}`) }
    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(`timeout ${label}`)), ms)
        p.then((v) => { window.clearTimeout(timer); resolve(v) },
          (e) => { window.clearTimeout(timer); reject(e) })
      })
    trace('start')
    const unsubs: (() => void)[] = []
    let settled = false
    let listenersReady = false
    try {
      const { listen } = await withTimeout(import('@tauri-apps/api/event'), 3000, 'event module')
      trace('event module loaded')
      // Subscribe to all four events in parallel so a stalled event channel falls back
      // within 3s instead of up to 4 * 3s; late-arriving subscriptions are released too.
      const subscribe = <T,>(event: string, handler: (e: { payload: T }) => void, label: string): Promise<() => void> => {
        const p = listen<T>(event, handler)
        void p.then((u) => { if (settled) u(); else unsubs.push(u) }, () => {})
        return withTimeout(p, 3000, label)
      }
      const waitListeners = new Promise<ScanResult>((resolve, reject) => {
        void (async () => {
          await Promise.all([
            subscribe<{ drive: string; phase: string; files: number; bytes: number; elapsedMs: number }>(
              'scan-progress', (e) => onProgress?.(e.payload), 'listen progress'),
            subscribe<void>('scan-cancelled', () => reject(new Error('SCAN_CANCELLED')), 'listen cancel'),
            subscribe<{ message: string }>('scan-failed', (e) => reject(new Error(e.payload.message)), 'listen failed'),
            subscribe<ScanResult>('scan-complete', (e) => resolve(e.payload), 'listen complete'),
          ])
          listenersReady = true
          trace('listeners ready; invoking scan_drive_async')
          await invoke('scan_drive_async', { drive })
          trace('scan_drive_async returned')
        })().catch((e) => { trace(`error ${String(e)}`); reject(e) })
      })
      return await waitListeners
    } catch (e) {
      if (!listenersReady) {
        // Event subscription failed or timed out: still complete the scan via direct IPC.
        trace('event channel unavailable; fallback to scan_drive')
        return invoke<ScanResult>('scan_drive', { drive })
      }
      if ((e as Error).message === 'SCAN_CANCELLED') onCancelled?.()
      throw e
    } finally {
      settled = true
      for (const u of unsubs) u()
    }
  },

  cancelScan: async (): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('cancel_scan')
    return false
  },

  pauseScan: async (paused: boolean): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('pause_scan', { paused })
    return false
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

  cleanupLog: async (): Promise<CleanupLogEntry[]> => {
    if (isTauri()) return invoke<CleanupLogEntry[]>('get_cleanup_log')
    return [] // Browser demo mode performs no real deletion
  },

  undoCount: async (): Promise<number> => {
    if (isTauri()) return invoke<number>('can_undo_cleanup')
    return 0
  },

  undoCleanup: async (): Promise<CleanupLogEntry> => {
    if (isTauri()) return invoke<CleanupLogEntry>('undo_cleanup')
    throw new Error(t('err.browserUndo'))
  },

  openFile: async (path: string): Promise<void> => {
    if (isTauri()) return invoke<void>('open_file', { path })
    throw new Error(t('err.browserOpen'))
  },

  revealInExplorer: async (path: string): Promise<void> => {
    if (isTauri()) return invoke<void>('reveal_in_explorer', { path })
    throw new Error(t('err.browserOpen'))
  },

  checkRisk: async (path: string): Promise<'safe' | 'protected'> =>
    (await api.checkRiskBatch([path]))[0] || 'protected',

  checkRiskBatch: async (paths: string[]): Promise<('safe' | 'protected')[]> => {
    if (isTauri()) {
      const r = await invoke<string[]>('check_risk_batch', { paths })
      return r.map((v) => v === 'protected' ? 'protected' : 'safe')
    }
    // Mirror the Rust safety rules in browser mode, including lexical `..` resolution.
    return paths.map(checkRiskLocal)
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

  getSettings: async (): Promise<AppSettings> => {
    if (isTauri()) return invoke('get_settings')
    try {
      const raw = localStorage.getItem('diskscope.settings')
      return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS }
    } catch { return { ...DEFAULT_SETTINGS } }
  },

  saveSettings: async (settings: AppSettings): Promise<AppSettings> => {
    if (isTauri()) return invoke('save_settings', { settings })
    return settings
  },

  scheduleConfig: async (): Promise<ScheduleConfig | null> => {
    if (isTauri()) return invoke<ScheduleConfig | null>('get_schedule_config')
    try {
      const raw = localStorage.getItem('diskscope.schedule')
      return raw ? JSON.parse(raw) as ScheduleConfig : null
    } catch { return null }
  },

  scheduleStatus: async (): Promise<boolean> => {
    if (isTauri()) return invoke<boolean>('schedule_status')
    return false
  },

  installedApps: async (): Promise<InstalledApp[]> => {
    if (isTauri()) return invoke<InstalledApp[]>('list_installed_apps')
    try { return (await req<{ apps: InstalledApp[] }>('/api/installed-apps')).apps }
    catch { return [] }
  },

  openUninstallSettings: async (): Promise<void> => {
    if (isTauri()) return invoke<void>('open_uninstall_settings')
    throw new Error(t('apps.desktopOnly'))
  },
}
