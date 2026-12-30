// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { FileCategory, FileNode } from './types'

/** Everything-style query engine (aligned with voidtools Everything 1.4/1.5 official syntax)
 *  Operators: space=AND  |=OR  !=NOT  < > grouping  " " exact phrase
 *  Wildcards: * 0+ chars, ? 1 char; wildcards match whole filename by default (wfn: force / nowfn: disable)
 *  Modifiers: path: nopath: file: folder: case: nocase: wfn: nowfn: ww: noww: wildcards: nowildcards: regex: noregex:
 *  Functions: size: ext: dm: dc: da: owner: type: startwith: endwith: parent: infolder: nosubfolders: len: empty: root: depth: childcount: count:
 *  Macros: audio: zip: doc: exe: pic: video: code: and !. for no extension
 */

export interface IndexEntry {
  node: FileNode
  lowerName: string
  lowerPath: string
  /** Path depth below the volume root (drive root = 0, direct children = 1) */
  depth?: number
}

/** Path depth: "c:" = 0, "c:\Windows" = 1, "c:\Windows\notepad.exe" = 2 */
export function pathDepth(lowerPath: string): number {
  const root = lowerPath.indexOf('\\')
  if (root < 0) return 0
  let depth = 1
  for (let i = root + 1; i < lowerPath.length; i++) if (lowerPath[i] === '\\') depth++
  return depth
}

/** Build an index entry directly from a node (reuses the same matching rules for small collections such as lists) */
export function makeIndexEntry(node: FileNode): IndexEntry {
  const lowerPath = node.path.toLowerCase()
  return { node, lowerName: node.name.toLowerCase(), lowerPath, depth: pathDepth(lowerPath) }
}

export class QueryParseError extends Error {
  constructor(msg: string) { super(msg); this.name = 'QueryParseError' }
}

type TokType = 'word' | 'or' | 'not' | 'lparen' | 'rparen'
interface Tok { type: TokType; value: string; quoted: boolean }

/** A query node compiled into a plain closure: no AST dispatch per index entry */
interface CompiledExpr {
  test: (e: IndexEntry) => boolean
  cost: number
  /** Result limit contributed by count: nodes along the current AND chain */
  count?: number
}

/** Relative evaluation cost for AND short-circuit reordering (lower runs first) */
const COST = { literal: 0, cheap: 1, date: 2, prefix: 3, wildcard: 5, regex: 8 }
function pred(test: (e: IndexEntry) => boolean, cost: number, count?: number): CompiledExpr {
  return { test, cost, count }
}
function combine(items: CompiledExpr[], mode: 'and' | 'or'): CompiledExpr {
  const tests = items.map((i) => i.test)
  let cost = Infinity
  for (const i of items) if (i.cost < cost) cost = i.cost
  // count: only constrains an AND chain; nested OR branches must not leak their limit outward
  let count: number | undefined
  if (mode === 'and') {
    for (const i of items) if (i.count !== undefined) count = Math.min(count ?? Infinity, i.count)
  }
  const test = tests.length === 1 ? tests[0]
    : mode === 'and'
      ? (e: IndexEntry) => {
        for (let i = 0; i < tests.length; i++) if (!tests[i](e)) return false
        return true
      }
      : (e: IndexEntry) => {
        for (let i = 0; i < tests.length; i++) if (tests[i](e)) return true
        return false
      }
  return { test, cost, count }
}

// ===== Lexer =====
const FUNC_PREFIX_SET = new Set([
  'size', 'ext', 'dm', 'datemodified', 'dc', 'datecreated', 'da', 'dateaccessed', 'owner', 'type',
  'startwith', 'endwith', 'parent', 'infolder', 'nosubfolders', 'len', 'empty', 'root', 'depth', 'childcount', 'count',
])
function isFuncPrefix(buf: string): boolean {
  const m = buf.match(/^([a-z_]+):$/i)
  return !!(m && FUNC_PREFIX_SET.has(m[1].toLowerCase()))
}
function tokenize(s: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue }
    if (ch === '|') { out.push({ type: 'or', value: '|', quoted: false }); i++; continue }
    // Everything: !. means "no extension", not NOT .
    if (ch === '!' && s[i + 1] === '.') {
      out.push({ type: 'word', value: '!.', quoted: false }); i += 2; continue
    }
    if (ch === '!') { out.push({ type: 'not', value: '!', quoted: false }); i++; continue }
    if (ch === '<') { out.push({ type: 'lparen', value: '<', quoted: false }); i++; continue }
    if (ch === '>') { out.push({ type: 'rparen', value: '>', quoted: false }); i++; continue }
    if (ch === '"') {
      let buf = ''; i++
      while (i < s.length && s[i] !== '"') buf += s[i++]
      if (i < s.length) i++ // consume the closing quote
      // Quoted function value: parent:"c:\program files" -> merge into a single token
      const prev = out[out.length - 1]
      if (prev && prev.type === 'word' && !prev.quoted && prev.value.endsWith(':')) {
        prev.value += buf
      } else {
        out.push({ type: 'word', value: buf, quoted: true })
      }
      continue
    }
    let buf = ''
    while (i < s.length) {
      const c = s[i]
      if (' \t\r\n|"'.includes(c)) break
      // Allow < > inside function values as comparison operators (e.g. size:>10kb, dm:<2025-01-01); otherwise grouping
      if ((c === '<' || c === '>') && !isFuncPrefix(buf)) break
      if (c === '!' && buf === '' && s[i + 1] !== '=') break
      buf += s[i++]
    }
    if (buf) out.push({ type: 'word', value: buf, quoted: false })
  }
  return out
}

// ===== Wildcard -> RegExp =====
// Everything semantics: * matches 0+ chars (can cross \ in path mode); ? matches 1 char without crossing \;
// segmentMode is used for trailing-\ folder-name scoping, where * does not cross \.
// Bounds pattern size and collapses consecutive wildcards to avoid catastrophic backtracking on the UI thread.
const MAX_WILDCARD_LEN = 512
const MAX_WILDCARDS = 32
const MAX_REGEX_LEN = 512

function wildcardRegex(p: string, whole: boolean, caseSensitive: boolean, pathMode = false, segmentMode = false): RegExp {
  if (p.length > MAX_WILDCARD_LEN) throw new QueryParseError('pattern_too_complex')
  let out = whole ? '^' : ''
  let wildcards = 0
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]
    if (ch === '*' || ch === '?') {
      wildcards++
      if (wildcards > MAX_WILDCARDS) throw new QueryParseError('pattern_too_complex')
    }
    if (ch === '*') {
      while (p[i + 1] === '*') i++
      out += segmentMode ? '[^\\\\]*' : '.*'
    } else if (ch === '?') {
      out += (pathMode || segmentMode) ? '[^\\\\]' : '.'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  if (whole) out += '$'
  return new RegExp(out, caseSensitive ? '' : 'i')
}

function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k)
}

// ===== Size parsing =====
const SIZE_UNITS: Record<string, number> = {
  b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2,
  g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4,
}
// Aligned with official size constants: tiny 0KB<size<=10KB; gigantic >128MB
const SIZE_CONST: Record<string, [number, number]> = {
  empty: [0, 0],
  tiny: [1, 10 * 1024],
  small: [10 * 1024 + 1, 100 * 1024],
  medium: [100 * 1024 + 1, 1024 ** 2],
  large: [1024 ** 2 + 1, 16 * 1024 ** 2],
  huge: [16 * 1024 ** 2 + 1, 128 * 1024 ** 2],
  gigantic: [128 * 1024 ** 2 + 1, Number.MAX_SAFE_INTEGER],
}
function parseSizeVal(v: string): number {
  const m = v.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb|t|tb)?$/)
  if (!m) return NaN
  return Math.round(parseFloat(m[1]) * (SIZE_UNITS[m[2] || 'b'] || 1))
}
function sizePredicate(val: string): (e: IndexEntry) => boolean {
  const v = val.trim().toLowerCase()
  if (hasOwn(SIZE_CONST, v)) {
    const [lo, hi] = SIZE_CONST[v]
    return (e) => e.node.total >= lo && e.node.total <= hi
  }
  // Open-ended ranges: 10mb.. (at least), ..10mb (at most)
  if (v.endsWith('..')) {
    const lo = parseSizeVal(v.slice(0, -2))
    if (!Number.isNaN(lo)) return (e) => e.node.total >= lo
  }
  if (v.startsWith('..')) {
    const hi = parseSizeVal(v.slice(2))
    if (!Number.isNaN(hi)) return (e) => e.node.total <= hi
  }
  // Closed range: start..end or start-end
  const range = v.match(/^([\d.]+[a-z]*)\s*(?:\.\.|-)\s*([\d.]+[a-z]*)$/)
  if (range) {
    const lo = parseSizeVal(range[1]), hi = parseSizeVal(range[2])
    if (!Number.isNaN(lo) && !Number.isNaN(hi)) return (e) => e.node.total >= lo && e.node.total <= hi
  }
  const m = v.match(/^(<=|>=|!=|==|=|<|>)\s*(.+)$/)
  // Official: function:value matches an exact setting; without a comparison operator it means exact equality
  const op = m ? m[1] : '='
  const num = parseSizeVal(m ? m[2] : v)
  if (Number.isNaN(num)) return () => false
  switch (op) {
    case '<': return (e) => e.node.total < num
    case '<=': return (e) => e.node.total <= num
    case '>': return (e) => e.node.total > num
    case '>=': return (e) => e.node.total >= num
    case '=': case '==': return (e) => e.node.total === num
    case '!=': return (e) => e.node.total !== num
    default: return () => false
  }
}

// ===== Date parsing =====
const MONTHS: Record<string, number> = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
  jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
}
const DAY_MS = 86400000
function parseDateVal(v: string): number {
  const s = v.trim().toLowerCase()
  const now = new Date(); now.setHours(0, 0, 0, 0)
  if (s === 'today') return now.getTime()
  if (s === 'yesterday') return now.getTime() - DAY_MS
  // Relative calendar period start: thisweek/thismonth/thisyear = current period start,
  // last* = previous period start, next*/coming* = next period start
  const period = s.match(/^(this|last|past|prev|current|coming|next)(week|month|year)$/)
  if (period) {
    const delta = ['last', 'past', 'prev'].includes(period[1]) ? -1
      : ['coming', 'next'].includes(period[1]) ? 1 : 0
    const d = new Date(now)
    if (period[2] === 'week') {
      const dow = (d.getDay() + 6) % 7 // Monday = 0
      d.setDate(d.getDate() - dow + delta * 7)
    } else if (period[2] === 'month') {
      d.setDate(1); d.setMonth(d.getMonth() + delta)
    } else {
      d.setMonth(0, 1); d.setFullYear(d.getFullYear() + delta)
    }
    return d.getTime()
  }
  if (hasOwn(MONTHS, s)) return new Date(now.getFullYear(), MONTHS[s], 1).getTime()
  const rel = s.match(/^(\d+)\s*(day|week|month|year)s?$/)
  if (rel) {
    const n = parseInt(rel[1])
    const d = new Date(now)
    if (rel[2] === 'day') d.setDate(d.getDate() - n)
    else if (rel[2] === 'week') d.setDate(d.getDate() - n * 7)
    else if (rel[2] === 'month') d.setMonth(d.getMonth() - n)
    else d.setFullYear(d.getFullYear() - n)
    return d.getTime()
  }
  const iso = s.match(/^(\d{4})(?:-?(\d{2})(?:-?(\d{2}))?)?$/)
  if (iso) return new Date(+iso[1], (+(iso[2] || 1)) - 1, +(iso[3] || 1)).getTime()
  return NaN
}
/** Relative duration: 2hours / 7days / 3weeks / 1year etc. -> milliseconds; NaN if not a relative duration */
function parseRelativeDuration(v: string): number {
  const m = v.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)$/)
  if (!m) return NaN
  const n = parseFloat(m[1])
  const u = m[2]
  if (u.startsWith('second') || u.startsWith('sec')) return n * 1000
  if (u.startsWith('minute') || u.startsWith('min')) return n * 60000
  if (u.startsWith('hour') || u.startsWith('hr')) return n * 3600000
  if (u.startsWith('day')) return n * DAY_MS
  if (u.startsWith('week')) return n * 7 * DAY_MS
  if (u.startsWith('month')) return n * 30 * DAY_MS
  return n * 365 * DAY_MS
}
function datePredicate(val: string, field: 'mtime' | 'atime'): (e: IndexEntry) => boolean {
  // Legacy snapshots have no atime; fall back to mtime so queries remain meaningful.
  const tsOf = (e: IndexEntry) => e.node[field] || e.node.mtime
  const v = val.trim()
  // Date range: dm:2025-07-01..2026-06-30 or relative range dm:2days..7days
  const range = v.match(/^(.+?)\.\.(.+)$/)
  if (range) {
    const a = range[1].trim(), b = range[2].trim()
    // Relative durations take precedence over absolute date parsing (parseDateVal also accepts "2days")
    const da = parseRelativeDuration(a), db = parseRelativeDuration(b)
    if (!Number.isNaN(da) && !Number.isNaN(db)) {
      const newestAgo = Math.min(da, db), oldestAgo = Math.max(da, db)
      // Evaluate relative to the current clock on every match so short windows stay live.
      return (e) => {
        const now = Date.now()
        return tsOf(e) >= now - oldestAgo && tsOf(e) <= now - newestAgo
      }
    }
    const lo = parseDateVal(a), hi = parseDateVal(b)
    if (!Number.isNaN(lo) && !Number.isNaN(hi)) return (e) => tsOf(e) >= lo && tsOf(e) <= hi + DAY_MS - 1
  }
  const m = v.match(/^(<=|>=|<|>|=)\s*(.+)$/)
  const op = m ? m[1] : '='
  const raw = (m ? m[2] : v).trim()

  // Everything relative durations: dm:2hours / dm:7days = modified within the last N time units;
  // With a comparison operator: dm:>1year = older than 1 year, dm:<7days = modified within the last 7 days
  const dur = parseRelativeDuration(raw)
  if (!Number.isNaN(dur)) {
    if (!m) return (e) => tsOf(e) >= Date.now() - dur
    switch (op) {
      case '>': case '>=': return (e) => tsOf(e) <= Date.now() - dur
      case '<': case '<=': return (e) => tsOf(e) >= Date.now() - dur
      case '=': return (e) => Math.abs(tsOf(e) - (Date.now() - dur)) <= 3600000
      default: return () => false
    }
  }
  // thisweek / lastweek / thismonth etc. act as a start point; without a comparison operator they mean from that point to now
  const period = raw.toLowerCase().match(/^(this|last|past|prev|current|coming|next)(week|month|year)$/)
  if (period) {
    const from = parseDateVal(raw)
    if (!Number.isNaN(from) && !m) return (e) => tsOf(e) >= from
  }
  const ts = parseDateVal(raw)
  if (Number.isNaN(ts)) return () => false
  const end = ts + DAY_MS - 1
  switch (op) {
    case '=': return (e) => tsOf(e) >= ts && tsOf(e) <= end
    case '<': return (e) => tsOf(e) < ts
    case '<=': return (e) => tsOf(e) <= end
    case '>': return (e) => tsOf(e) > end
    case '>=': return (e) => tsOf(e) >= ts
    default: return () => false
  }
}

/** Everything-style owner filter: substring (case-insensitive), exact SID, or * for any resolved owner. */
function ownerPredicate(val: string): (e: IndexEntry) => boolean {
  const v = val.trim().toLowerCase()
  if (v === '*') return (e) => !!e.node.owner
  if (v.startsWith('s-1-')) return (e) => (e.node.owner || '').toLowerCase() === v
  if (!v) return () => false
  return (e) => (e.node.owner || '').toLowerCase().includes(v)
}

// ===== Type macro mapping =====
const TYPE_MACROS: Record<string, FileCategory[]> = {
  audio: ['audio'],
  zip: ['archive'], compressed: ['archive'],
  doc: ['document'], document: ['document'],
  exe: ['system'], executable: ['system'],
  pic: ['image'], picture: ['image'], image: ['image'],
  video: ['video'],
  code: ['code'],
}
function numPredicate(val: string, get: (e: IndexEntry) => number): (e: IndexEntry) => boolean {
  const m = val.trim().match(/^(<=|>=|!=|==|<|>|=)\s*(\d+)$/)
  const op = m ? m[1] : '='
  const n = m ? parseInt(m[2]) : parseInt(val.trim())
  if (Number.isNaN(n)) return () => false
  switch (op) {
    case '<': return (e) => get(e) < n
    case '<=': return (e) => get(e) <= n
    case '>': return (e) => get(e) > n
    case '>=': return (e) => get(e) >= n
    case '!=': return (e) => get(e) !== n
    default: return (e) => get(e) === n
  }
}

// ===== Modifier / function sets =====
const MODIFIERS = new Set(['path', 'nopath', 'file', 'files', 'nofileonly', 'folder', 'folders', 'nofolderonly',
  'case', 'nocase', 'wfn', 'wholefilename', 'nowfn', 'nowholefilename', 'ww', 'wholeword', 'noww', 'nowholeword',
  'wildcards', 'nowildcards', 'regex', 'noregex'])
const FUNCTIONS = new Set(['size', 'ext', 'dm', 'datemodified', 'dc', 'datecreated', 'da', 'dateaccessed', 'owner', 'type',
  'startwith', 'endwith', 'parent', 'infolder', 'nosubfolders', 'len', 'empty', 'root', 'depth', 'childcount', 'count'])

interface TermOpts {
  path: boolean; caseSensitive: boolean; wholeFile: boolean; nowfn: boolean;
  wholeWord: boolean; wildcards: boolean; regex: boolean;
  filesOnly: boolean; foldersOnly: boolean; quoted: boolean
}
const defaultOpts = (quoted: boolean, defaultPathMode = false): TermOpts => ({
  path: defaultPathMode, caseSensitive: false, wholeFile: false, nowfn: false,
  wholeWord: false, wildcards: true, regex: false,
  filesOnly: false, foldersOnly: false, quoted,
})

function fileExt(name: string): string {
  const idx = name.lastIndexOf('.')
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : ''
}

function compileTerm(word: string, quoted: boolean, defaultPathMode = false): CompiledExpr | null {
  let rest = word
  const opts = defaultOpts(quoted, defaultPathMode)
  // Strip the modifier chain (in Everything, prefix modifiers apply to the following search term)
  let guard = 0
  while (!quoted && guard++ < 8) {
    const m = rest.match(/^([a-z_]+):(.*)$/i)
    if (!m || !MODIFIERS.has(m[1].toLowerCase())) break
    const k = m[1].toLowerCase(), v = m[2]
    rest = v
    switch (k) {
      case 'path': opts.path = true; break
      case 'nopath': opts.path = false; break
      case 'file': case 'files': opts.filesOnly = true; break
      case 'nofileonly': opts.filesOnly = false; break
      case 'folder': case 'folders': opts.foldersOnly = true; break
      case 'nofolderonly': opts.foldersOnly = false; break
      case 'case': opts.caseSensitive = true; break
      case 'nocase': opts.caseSensitive = false; break
      case 'wfn': case 'wholefilename': opts.wholeFile = true; break
      case 'nowfn': case 'nowholefilename': opts.wholeFile = false; opts.nowfn = true; break
      case 'ww': case 'wholeword': opts.wholeWord = true; break
      case 'noww': case 'nowholeword': opts.wholeWord = false; break
      case 'wildcards': opts.wildcards = true; break
      case 'nowildcards': opts.wildcards = false; break
      case 'regex': opts.regex = true; break
      case 'noregex': opts.regex = false; break
    }
  }
  if (!rest) {
    // Standalone file: / folder: act as filters; other bare modifiers are ignored as toggles
    if (opts.filesOnly) return pred((e) => e.node.type === 'file', COST.cheap)
    if (opts.foldersOnly) return pred((e) => e.node.type === 'dir', COST.cheap)
    return null
  }

  // No extension: !. (official Everything syntax)
  if (rest === '!.' && !quoted) {
    return pred((e) => {
      if (opts.filesOnly && e.node.type === 'dir') return false
      if (opts.foldersOnly && e.node.type === 'file') return false
      return e.node.name.lastIndexOf('.') <= 0
    }, COST.cheap)
  }

  // Functions
  if (!quoted) {
    const m = rest.match(/^([a-z_]+):(.*)$/i)
    if (m && FUNCTIONS.has(m[1].toLowerCase())) {
      const fn = m[1].toLowerCase(), v = m[2]
      let test: ((e: IndexEntry) => boolean) | null = null
      let count: number | undefined
      let cost = COST.cheap
      switch (fn) {
        case 'size': test = sizePredicate(v); break
        case 'ext': {
          // Include and exclusion lists: ext:png;!jpg matches png files except .jpg ones
          const parts = v.split(';').map((x) => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
          const include = new Set(parts.filter((x) => !x.startsWith('!')))
          const exclude = new Set(parts.filter((x) => x.startsWith('!')).map((x) => x.slice(1)))
          test = (e) => {
            if (e.node.type !== 'file') return false
            const ext = fileExt(e.node.name)
            if (exclude.has(ext)) return false
            return include.size === 0 || include.has(ext)
          }
          break
        }
        case 'dm': case 'datemodified': test = datePredicate(v, 'mtime'); cost = COST.date; break
        case 'dc': case 'datecreated': test = datePredicate(v, 'mtime'); cost = COST.date; break // No creation time in the engine; use mtime
        case 'da': case 'dateaccessed': test = datePredicate(v, 'atime'); cost = COST.date; break
        case 'owner': test = ownerPredicate(v); cost = COST.date; break
        case 'type': {
          const key = v.toLowerCase()
          const cats = hasOwn(TYPE_MACROS, key) ? TYPE_MACROS[key] : undefined
          test = cats ? (e) => cats.includes(e.node.category) : () => false
          break
        }
        case 'startwith': case 'endwith': {
          const raw = v.replace(/\//g, '\\')
          if (!opts.wildcards || !/[*?]/.test(raw)) {
            // Literal prefix/suffix uses the pre-lowercased index fields: zero allocation per entry
            const lit = opts.caseSensitive ? raw : raw.toLowerCase()
            const get = opts.caseSensitive
              ? (e: IndexEntry) => opts.path ? e.node.path : e.node.name
              : (e: IndexEntry) => opts.path ? e.lowerPath : e.lowerName
            test = fn === 'startwith' ? (e) => get(e).startsWith(lit) : (e) => get(e).endsWith(lit)
          } else {
            // Compile once to avoid constructing a new RegExp for every index entry
            const flags = opts.caseSensitive ? '' : 'i'
            const src = wildcardRegex(raw, false, opts.caseSensitive, opts.path).source
            const re = new RegExp(fn === 'startwith' ? '^' + src : src + '$', flags)
            const get = (e: IndexEntry) => opts.path ? e.node.path : e.node.name
            test = (e) => re.test(get(e))
          }
          cost = COST.prefix
          break
        }
        case 'parent': {
          // Everything: parent:c:\windows = direct children only (excluding nested subdirectories)
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
          test = (e) => {
            const idx = e.lowerPath.lastIndexOf('\\')
            return idx >= 0 && e.lowerPath.slice(0, idx) === p
          }
          cost = COST.prefix
          break
        }
        case 'infolder': {
          // infolder: this folder and all descendants
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\'
          test = (e) => e.lowerPath.startsWith(p) || e.lowerPath === p.slice(0, -1)
          cost = COST.prefix
          break
        }
        case 'nosubfolders': {
          // nosubfolders: direct children only, excluding the folder itself
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\'
          test = (e) => e.lowerPath.startsWith(p) && e.lowerPath.slice(p.length).indexOf('\\') < 0
          cost = COST.prefix
          break
        }
        case 'len': test = numPredicate(v, (e) => e.node.name.length); break
        case 'empty': {
          // Official empty: = empty folders; empty:files = zero-byte files
          if (v.toLowerCase() === 'files') test = (e) => e.node.type === 'file' && e.node.size === 0
          else test = (e) => e.node.type === 'dir' && e.node.fileCount === 0
          break
        }
        case 'root': test = (e) => !e.lowerPath.slice(3).includes('\\'); break
        case 'depth': test = numPredicate(v, (e) => e.depth ?? pathDepth(e.lowerPath)); break
        case 'childcount': test = numPredicate(v, (e) => e.node.children?.length ?? 0); break
        case 'count': count = parseInt(v, 10); break
      }
      if (test) return pred(test, cost)
      if (count !== undefined && Number.isFinite(count) && count > 0) return pred(() => true, COST.cheap, count)
      return null
    }
    // Macros: audio: zip: doc: exe: etc. (Everything's exe: matches only executable files)
    if (m && !m[2]) {
      const k = m[1].toLowerCase()
      if (k === 'exe' || k === 'executable') {
        return pred((e) => e.node.type === 'file' && fileExt(e.node.name) === 'exe', COST.cheap)
      }
      const macroCats = hasOwn(TYPE_MACROS, k) ? TYPE_MACROS[k] : undefined
      if (macroCats) return pred((e) => macroCats.includes(e.node.category), COST.cheap)
    }
  }

  // Drive scope: d: / c:|e: / !e:
  const drive = rest.match(/^([a-z]):$/i)
  if (drive && !quoted) {
    const prefix = drive[1].toLowerCase() + ':\\'
    return pred((e) => e.lowerPath.startsWith(prefix), COST.prefix)
  }

  // Plain text term
  const norm = opts.regex ? rest : rest.replace(/\//g, '\\')
  const usePath = opts.path || norm.includes('\\')
  const flags = opts.caseSensitive ? '' : 'i'
  // Everything: trailing \ scopes to a folder and its descendants (matched at prefix segment boundaries)
  const trailingDir = usePath && norm.endsWith('\\') && !opts.regex && !opts.wholeFile
  const src = (e: IndexEntry) => usePath ? e.node.path : e.node.name
  let match: (e: IndexEntry) => boolean
  let cost = COST.prefix

  // Fast path: plain literal substring needs no RegExp at all (5-10x faster on large volumes)
  if (!opts.regex && !opts.wholeWord && !opts.wholeFile && !trailingDir && !/[*?]/.test(norm)) {
    const lit = opts.caseSensitive ? norm : norm.toLowerCase()
    match = opts.caseSensitive
      ? (e) => src(e).includes(lit)
      : (e) => (usePath ? e.lowerPath : e.lowerName).includes(lit)
    cost = COST.literal
  } else {
    let re: RegExp
    if (opts.regex) {
      if (norm.length > MAX_REGEX_LEN) throw new QueryParseError('pattern_too_complex')
      try { re = new RegExp(norm, flags) }
      catch { throw new QueryParseError(`invalid_regex:${norm}`) }
      cost = COST.regex
    } else if (trailingDir) {
      const pat = norm.slice(0, -1)
      const drivePrefixed = /^[a-z]:/i.test(pat)
      const seg = wildcardRegex(pat, false, opts.caseSensitive, true, true).source
      const prefix = drivePrefixed ? '^' : '(?:^|\\\\)[^\\\\]*'
      re = new RegExp(`${prefix}(?:${seg})(?=\\\\|$)`, flags)
      cost = COST.prefix
    } else {
      const hasWildcard = opts.wildcards && /[*?]/.test(norm)
      // Everything default: wildcards match the whole filename; nowfn: disables this
      const whole = opts.wholeFile || (hasWildcard && !opts.nowfn)
      if (hasWildcard) {
        re = wildcardRegex(norm, whole, opts.caseSensitive, usePath)
        cost = COST.wildcard
      } else {
        const esc = opts.wildcards
          ? wildcardRegex(norm, false, opts.caseSensitive, usePath).source
          : norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        re = new RegExp(whole ? `^${esc}$` : esc, flags)
      }
    }
    // Whole-word: wrap with zero-width boundaries once at compile time instead of constructing RegExp per entry
    if (opts.wholeWord && !opts.wholeFile && !trailingDir && !opts.regex) {
      re = new RegExp(`(?<!\\w)(?:${re.source})(?!\\w)`, flags)
    }
    match = (e) => re.test(src(e))
  }
  return pred((e) => {
    if (opts.filesOnly && e.node.type === 'dir') return false
    if (opts.foldersOnly && e.node.type === 'file') return false
    return match(e)
  }, cost)
}

// ===== Syntax analysis (recursive descent, compiles directly to predicates) =====
class Parser {
  private toks: Tok[]
  private pos = 0
  private defaultPathMode: boolean
  constructor(toks: Tok[], defaultPathMode = false) { this.toks = toks; this.defaultPathMode = defaultPathMode }

  parse(): CompiledExpr | null {
    if (!this.toks.length) return null
    const expr = this.parseOr()
    if (this.pos < this.toks.length) throw new QueryParseError('unmatched_paren')
    return expr
  }
  private peek(): Tok | undefined { return this.toks[this.pos] }
  private parseOr(): CompiledExpr {
    const items = [this.parseAnd()]
    while (this.peek()?.type === 'or') { this.pos++; items.push(this.parseAnd()) }
    return items.length === 1 ? items[0] : combine(items, 'or')
  }
  private parseAnd(): CompiledExpr {
    const items: CompiledExpr[] = []
    while (this.pos < this.toks.length) {
      const t = this.peek()!
      if (t.type === 'or' || t.type === 'rparen') break
      if (t.type === 'not') {
        this.pos++
        const item = this.parseUnary()
        items.push({ test: (e) => !item.test(e), cost: item.cost })
        continue
      }
      items.push(this.parseUnary())
    }
    if (!items.length) throw new QueryParseError('missing_term')
    // Run cheap predicates first so expensive regex/wildcard terms short-circuit early
    if (items.length > 1) items.sort((a, b) => a.cost - b.cost)
    return items.length === 1 ? items[0] : combine(items, 'and')
  }
  private parseUnary(): CompiledExpr {
    const t = this.peek()
    if (!t) throw new QueryParseError('missing_term')
    if (t.type === 'not') { this.pos++; const item = this.parseUnary(); return { test: (e) => !item.test(e), cost: item.cost } }
    if (t.type === 'lparen') {
      this.pos++
      const inner = this.parseOr()
      if (this.peek()?.type !== 'rparen') throw new QueryParseError('missing_gt')
      this.pos++
      return inner
    }
    if (t.type === 'word') {
      this.pos++
      return compileTerm(t.value, t.quoted, this.defaultPathMode) || { test: () => true, cost: COST.cheap }
    }
    throw new QueryParseError('unexpected_op')
  }
}

export interface CompiledQuery {
  test: (e: IndexEntry) => boolean
  limit?: number
}

/** Parse and compile an Everything-style query; throws QueryParseError on syntax errors */
export function compileEverythingQuery(input: string, defaultPathMode = false): CompiledQuery | null {
  const q = input.trim()
  if (!q) return null

  // regex: overrides the entire query syntax (official Everything behavior); supports path: / case: prefixes
  const rxPrefix = q.match(/^(?:(path|nopath|case|nocase):\s*)*regex:/i)
  if (rxPrefix && !q.startsWith('"')) {
    const head = q.slice(0, rxPrefix[0].length - 'regex:'.length)
    const pattern = q.slice(rxPrefix[0].length).trim()
    const caseSensitive = /case:/i.test(head)
    const usePath = /path:/i.test(head) ? true : /nopath:/i.test(head) ? false : defaultPathMode
    if (pattern.length > MAX_REGEX_LEN) throw new QueryParseError('pattern_too_complex')
    let re: RegExp
    try { re = new RegExp(pattern, caseSensitive ? '' : 'i') }
    catch { throw new QueryParseError(`invalid_regex:${pattern}`) }
    return { test: (e) => re.test(usePath ? e.node.path : e.node.name) }
  }

  const expr = new Parser(tokenize(q), defaultPathMode).parse()
  return expr ? { test: expr.test, limit: expr.count } : null
}
