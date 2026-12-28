// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { getLocale } from './i18n'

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
  category: FileCategory
  children?: FileNode[]
}

export interface DriveInfo {
  name: string          // 'C:'
  label: string
  total: number
  free: number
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
  topFiles: { path: string; name: string; size: number; category: FileCategory; mtime: number }[]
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

export function categorize(ext: string): FileCategory {
  const e = ext.toLowerCase().replace(/^\./, '')
  if (['mp4','mkv','avi','mov','wmv','flv','webm','m4v','ts'].includes(e)) return 'video'
  if (['jpg','jpeg','png','gif','bmp','webp','svg','tif','tiff','heic','raw'].includes(e)) return 'image'
  if (['mp3','wav','flac','aac','ogg','m4a','wma'].includes(e)) return 'audio'
  if (['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','md','rtf','csv','epub','odt'].includes(e)) return 'document'
  if (['zip','rar','7z','tar','gz','bz2','xz','iso','dmg','cab'].includes(e)) return 'archive'
  if (['exe','dll','sys','msi','bin','dat','tmp','log','ini','cfg','reg','db','sqlite'].includes(e)) return 'system'
  if (['js','jsx','ts','tsx','py','java','c','cpp','h','hpp','cs','go','rs','php','rb','sh','bat','ps1','json','yaml','yml','toml','xml','html','css','scss','vue','svelte','sql','gradle','mk'].includes(e)) return 'code'
  return 'other'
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
