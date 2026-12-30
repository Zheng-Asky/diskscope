// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { FileNode, FileCategory, ScanResult } from './types'
import { CATEGORY_COLOR_INDEX } from './types'
import type { MessageKey } from './i18n'

// Temp / cache file rule set (extendable through Settings -> tempExtensions)
const TEMP_EXTS = new Set(['tmp', 'temp', 'log', 'cache', 'bak', 'old', 'swp', 'swo', 'dmp', 'etl', 'gid', 'part', 'crdownload'])
const TEMP_NAMES = [/^~\$/, /^thumbs\.db$/i, /^desktop\.ini$/i, /^\.DS_Store$/i, /^npm-debug\.log$/i]
const TEMP_PATH_PARTS = ['\\temp\\', '\\tmp\\', '\\cache\\', '\\appdata\\local\\temp\\', '\\recycle.bin\\', '\\.cache\\', '\\node_modules\\.cache\\']

export interface TempRules {
  extensions?: string[]
}

export interface TempFile {
  node: FileNode
  reason: MessageKey
  ext?: string
}

function isTemp(n: FileNode, extra: Set<string>): { reason: MessageKey; ext?: string } | null {
  if (n.type !== 'file') return null
  const name = n.name.toLowerCase()
  const path = n.path.toLowerCase()
  const ext = name.includes('.') ? name.split('.').pop()! : ''
  if (extra.has(ext)) return { reason: 'temp.ext', ext }
  if (TEMP_EXTS.has(ext)) return { reason: 'temp.ext', ext }
  if (TEMP_NAMES.some((r) => r.test(n.name))) return { reason: 'temp.name' }
  if (TEMP_PATH_PARTS.some((p) => path.includes(p))) return { reason: 'temp.dir' }
  return null
}

// Walk the entire tree to collect temp files
export function collectTempFiles(root: FileNode, rules?: TempRules): TempFile[] {
  const extra = new Set((rules?.extensions || []).map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean))
  const out: TempFile[] = []
  const visit = (n: FileNode) => {
    const hit = isTemp(n, extra)
    if (hit) out.push({ node: n, ...hit })
    if (n.children) n.children.forEach(visit)
  }
  visit(root)
  return out.sort((a, b) => b.node.total - a.node.total)
}

/** Collect files not accessed for at least `days` days (atime, falling back to mtime on legacy data). */
export function collectAgingFiles(root: FileNode, days: number, minBytes = 1024 * 1024, now = Date.now()): FileNode[] {
  const cutoff = now - Math.max(1, days) * 86400000
  const out: FileNode[] = []
  const visit = (n: FileNode) => {
    if (n.type === 'file' && n.total >= minBytes) {
      const ts = n.atime || n.mtime
      if (ts > 0 && ts < cutoff) out.push(n)
    }
    if (n.children) n.children.forEach(visit)
  }
  visit(root)
  return out.sort((a, b) => b.total - a.total)
}

// Largest files list (top N, from scan statistics, locatable)
export interface BigFile {
  path: string
  name: string
  size: number
  category: FileCategory
  mtime: number
  colorIndex: number
}

export function collectBigFiles(result: ScanResult, minBytes = 10 * 1024 * 1024): BigFile[] {
  return result.topFiles
    .filter((f) => f.size >= minBytes)
    .map((f) => ({ ...f, colorIndex: CATEGORY_COLOR_INDEX[f.category] }))
    .sort((a, b) => b.size - a.size)
}

// Duplicate file groups: select a keeper per group and return the paths to clean up
export function duplicateCleanupPaths(
  groups: { hash: string; size: number; files: string[] }[],
  keep: Record<string, string>, // group hash -> path of the file to keep
): { paths: string[]; bytes: number } {
  const paths: string[] = []
  let bytes = 0
  for (const g of groups) {
    const keeper = keep[g.hash]
    // Without an explicit keeper, skip the whole group rather than deleting every copy.
    if (!keeper) continue
    const lowerKeeper = keeper.toLowerCase()
    // Windows paths are case-insensitive: compare normalized so a keeper differing only
    // in letter casing is never queued for deletion alongside its duplicates.
    for (const f of g.files) {
      if (f.toLowerCase() !== lowerKeeper) { paths.push(f); bytes += g.size }
    }
  }
  return { paths, bytes }
}
