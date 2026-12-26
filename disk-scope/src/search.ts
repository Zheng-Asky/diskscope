// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { FileNode, FileCategory } from './types'
import {
  compileEverythingQuery, makeIndexEntry,
  type CompiledQuery, type IndexEntry,
} from './everything-query'
import { t, type MessageKey } from './i18n'
export { compileEverythingQuery, QueryParseError, makeIndexEntry } from './everything-query'
export type { IndexEntry } from './everything-query'

/** Translate query-engine error codes into the active UI language */
export function localizeQueryError(code: string): string {
  if (code.startsWith('invalid_regex:')) {
    return t('queryErr.invalidRegex', { msg: code.slice('invalid_regex:'.length) })
  }
  const map: Record<string, MessageKey> = {
    unmatched_paren: 'queryErr.unmatchedParen',
    missing_term: 'queryErr.missingTerm',
    missing_gt: 'queryErr.missingGt',
    unexpected_op: 'queryErr.unexpectedOp',
  }
  return t(map[code] || 'queryErr.prefix', { msg: code })
}

export interface SearchCriteria {
  text: string
  mode: 'contains' | 'wildcard' | 'regex'
  category: FileCategory | null
  minSize: number   // bytes; 0 = no limit
  maxSize: number
  modifiedAfter: number  // timestamp in ms; 0 = no limit
  modifiedBefore: number
  dirsOnly: boolean
  filesOnly: boolean
  searchPath: boolean  // include full path in text matching (default: filename only)
}

export const EMPTY_CRITERIA: SearchCriteria = {
  text: '', mode: 'contains', category: null,
  minSize: 0, maxSize: 0, modifiedAfter: 0, modifiedBefore: 0,
  dirsOnly: false, filesOnly: false, searchPath: false,
}

export interface SearchHit {
  node: FileNode
  path: string
}

export interface SearchOutcome {
  hits: SearchHit[]
  totalMatches: number
  truncated: boolean
  error: string | null
  elapsed: number
}

// ===== Prebuilt index: flatten once after scanning, zero recursion and zero repeated string allocation during search =====
export interface SearchIndex {
  entries: IndexEntry[]
  builtAt: number
}

/** Flatten the entire tree into an index once (called after each completed scan)
 *  Sorted by total descending so results naturally appear largest-first */
export function buildIndex(root: FileNode): SearchIndex {
  const entries: IndexEntry[] = []
  // Iterative DFS to avoid stack overflow on deep directories; excludes the root itself (prevents drive-letter false hits)
  const stack: FileNode[] = root.children ? [...root.children] : []
  while (stack.length) {
    const n = stack.pop()!
    entries.push({ node: n, lowerName: n.name.toLowerCase(), lowerPath: n.path.toLowerCase() })
    if (n.children) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i])
  }
  entries.sort((a, b) => b.node.total - a.node.total)
  return { entries, builtAt: Date.now() }
}

export function hasCriteria(c: SearchCriteria): boolean {
  return !!(c.text.trim() || c.category || c.minSize || c.maxSize ||
    c.modifiedAfter || c.modifiedBefore || c.dirsOnly || c.filesOnly)
}

/** Validate Everything query syntax for live UI feedback; returns null when valid */
export function checkQuerySyntax(input: string): string | null {
  try { compileEverythingQuery(input); return null }
  catch (e) { return localizeQueryError((e as Error).message) }
}

/** Compile form filters + query text into a single predicate shared by SearchPanel / TreeList / list */
export function compileCriteria(c: SearchCriteria): {
  test: (e: IndexEntry) => boolean
  limit?: number
  error: string | null
} {
  const q = c.text.trim()
  let compiled: CompiledQuery | null = null
  let error: string | null = null
  if (q) {
    try { compiled = compileEverythingQuery(q) }
    catch (e) { error = localizeQueryError((e as Error).message) }
  }
  return {
    limit: compiled?.limit,
    error,
    test: (e) => {
      const n = e.node
      if (c.filesOnly && n.type === 'dir') return false
      if (c.dirsOnly && n.type === 'file') return false
      if (c.category && n.category !== c.category) return false
      if (c.minSize && n.total < c.minSize) return false
      if (c.maxSize && n.total > c.maxSize) return false
      if (c.modifiedAfter && n.mtime < c.modifiedAfter) return false
      if (c.modifiedBefore && n.mtime > c.modifiedBefore) return false
      if (error) return false
      if (compiled) return compiled.test(e)
      if (q) {
        const fallback = q.toLowerCase()
        return e.lowerName.includes(fallback) || (c.searchPath && e.lowerPath.includes(fallback))
      }
      return true
    },
  }
}

/** Search the index: return top limit hits sorted by size descending, plus exact match count and syntax error */
export function searchIndexDetailed(index: SearchIndex, c: SearchCriteria, limit = 500): SearchOutcome {
  if (!hasCriteria(c)) return { hits: [], totalMatches: 0, truncated: false, error: null, elapsed: 0 }
  const t0 = performance.now()
  const { test, limit: queryLimit, error } = compileCriteria(c)
  const max = Math.max(1, Math.min(queryLimit || limit, 5000))
  const hits: SearchHit[] = []
  let totalMatches = 0
  if (!error) {
    for (const e of index.entries) {
      if (!test(e)) continue
      totalMatches++
      if (hits.length < max) hits.push({ node: e.node, path: e.node.path })
    }
  }
  return {
    hits,
    totalMatches,
    truncated: totalMatches > hits.length,
    error,
    elapsed: performance.now() - t0,
  }
}

/** Search the index and return top limit hits sorted by size descending */
export function searchIndex(index: SearchIndex, c: SearchCriteria, limit = 500): SearchHit[] {
  return searchIndexDetailed(index, c, limit).hits
}

/** Backward-compatible helper: search directly from a tree (builds a temporary index internally) */
export function searchTree(root: FileNode, c: SearchCriteria, limit = 500): SearchHit[] {
  return searchIndex(buildIndex(root), c, limit)
}

/** Test a single node against criteria (shares identical semantics with the search panel) */
export function matchNode(node: FileNode, c: SearchCriteria): boolean {
  if (!hasCriteria(c)) return true
  return compileCriteria(c).test(makeIndexEntry(node))
}

// Parse human-readable size input such as "100MB" "1.5G" "500k" (1024-based, same as Everything)
export function parseSize(input: string): number {
  const m = input.trim().toLowerCase().match(/^([\d.]+)\s*(b|k|kb|m|mb|g|gb|t|tb)?$/)
  if (!m) return 0
  const num = parseFloat(m[1])
  if (!Number.isFinite(num)) return 0
  const unit = m[2] || 'b'
  const mult = unit.startsWith('t') ? 1024 ** 4 : unit.startsWith('g') ? 1024 ** 3 :
    unit.startsWith('m') ? 1024 ** 2 : unit.startsWith('k') ? 1024 : 1
  return Math.round(num * mult)
}

/** Parse a date input into local start-of-day / end-of-day to avoid UTC offset shifting the date by one day */
export function localDayStart(value: string): number {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0).getTime() : 0
}
export function localDayEnd(value: string): number {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999).getTime() : 0
}
export function timestampToLocalDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
