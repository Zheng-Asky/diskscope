// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { getLocale } from './i18n'
import policy from '../shared/policy.json'

// DiskScope shared data model — the contract between frontend and scan engines
// Swapping the Rust engine requires no UI changes as long as this structure stays unchanged

export type FileCategory =
  | 'video' | 'image' | 'document' | 'archive' | 'code' | 'system' | 'audio' | 'other'

export const CATEGORY_LABEL: Record<FileCategory, string> = {
  video: 'Video', image: 'Image', document: 'Document', archive: 'Archive',
  code: 'Code', system: 'System', audio: 'Audio', other: 'Other',
}

export const CATEGORY_COLOR_INDEX: Record<FileCategory, number> = {
  video: 1, image: 2, document: 3, archive: 4,
  code: 5, system: 6, audio: 7, other: 8,
}

export interface FileNode {
  id: string
  name: string
  path: string
  type: 'dir' | 'file' | 'virtual'
  size: number          // own size (file); 0 for directories
  total: number         // total size including subtree
  fileCount: number
  mtime: number
  atime?: number       // last access time (Unix ms); absent in legacy snapshots
  owner?: string       // resolved on demand for owner: queries (DOMAIN\Account or SID)
  category: FileCategory
  children?: FileNode[]
}

export interface DriveInfo {
  name: string          // 'C:', '\\server\share', or a cloud-sync folder path
  label: string
  total: number
  free: number
  kind?: 'local' | 'unc' | 'cloud'
}

export interface DiskHealth {
  drive: string
  vendor: string
  model: string
  firmware: string
  bus: string
  removable: boolean
  smartSupported: boolean
  smartFailing: boolean
  temperatureC?: number | null
  status: 'ok' | 'warning' | 'unknown' | 'unsupported' | string
}

export interface ScanMeta {
  drive: string
  scannedAt: number
  durationMs: number
  fileCount: number
  dirCount: number
  totalBytes: number
  truncated: boolean
  skipped: string[]
  engine?: string
}

export interface ScanResult {
  meta: ScanMeta
  root: FileNode
  typeStats: { category: FileCategory; bytes: number; count: number }[]
  topFiles: { path: string; name: string; size: number; category: FileCategory; mtime: number; atime?: number }[]
  duplicateGroups: { hash: string; size: number; files: string[] }[]
}

export interface Snapshot {
  id: string
  name: string
  createdAt: number
  drive?: string
  result: ScanResult
}

export interface DiffEntry {
  path: string
  name: string
  kind: 'added' | 'grown' | 'shrunk' | 'removed'
  delta: number
  before: number
  after: number
}

export interface CleanupItemResult {
  path: string
  ok: boolean
  message: string
}

export interface CleanupResult {
  ok: boolean
  succeeded: number
  failed: number
  freedBytes: number
  items: CleanupItemResult[]
  toRecycleBin: boolean
}

export interface CleanupLogEntry {
  id: string
  at: number
  action: 'cleanup' | 'undo'
  succeeded: number
  failed: number
  freedBytes: number
  toRecycleBin: boolean
  items: CleanupItemResult[]
}

export interface HashResult {
  groups: { hash: string; size: number; files: string[] }[]
  hashed: number
  failed: number
}

export const API = {
  drives: '/api/drives',
  scan: '/api/scan',
  health: '/api/health',
} as const

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0 B'
  const sign = n < 0 ? '-' : ''
  const a = Math.abs(n)
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(a) / Math.log(1024)), units.length - 1)
  const v = a / Math.pow(1024, i)
  return `${sign}${v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : 1)} ${units[i]}`
}

export function formatDate(ts: number): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString(getLocale(), {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

const EXT_TO_CATEGORY: Record<string, FileCategory> = {}
for (const [category, exts] of Object.entries(policy.categoryExtensions)) {
  for (const ext of exts) EXT_TO_CATEGORY[ext.toLowerCase()] = category as FileCategory
}

export function categorize(ext: string): FileCategory {
  return EXT_TO_CATEGORY[ext.toLowerCase().replace(/^\./, '')] || 'other'
}

export interface ScheduleConfig {
  enabled: boolean
  drive: string
  interval: string
  hour: number
  minute: number
  weekday?: number
  dayOfMonth?: number
}

export interface InstalledApp {
  id: string
  name: string
  version: string
  publisher: string
  installDate: string
  installLocation: string
  estimatedSize: number
  source: string
  hasUninstaller: boolean
}
