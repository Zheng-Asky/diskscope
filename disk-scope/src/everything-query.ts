// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { FileCategory, FileNode } from './types'

/** Everything 风格查询引擎（对齐 voidtools Everything 1.4/1.5 官方语法）
 *  操作符：space=AND  |=OR  !=NOT  < >分组  " "精确短语
 *  通配符：* 0+字符、? 1字符；含通配符默认匹配完整文件名（wfn: 可强制 / nowfn: 可关闭）
 *  修饰符：path: nopath: file: folder: case: nocase: wfn: nowfn: ww: noww: wildcards: nowildcards: regex: noregex:
 *  函数：size: ext: dm: dc: da: type: startwith: endwith: parent: infolder: nosubfolders: len: empty: root: count:
 *  宏：audio: zip: doc: exe: pic: video: code: 以及 !. 无扩展名
 */

export interface IndexEntry {
  node: FileNode
  lowerName: string
  lowerPath: string
}

/** 由节点即时构造索引项（供列表等小集合复用同一套匹配规则） */
export function makeIndexEntry(node: FileNode): IndexEntry {
  return { node, lowerName: node.name.toLowerCase(), lowerPath: node.path.toLowerCase() }
}

export class QueryParseError extends Error {
  constructor(msg: string) { super(msg); this.name = 'QueryParseError' }
}

type TokType = 'word' | 'or' | 'not' | 'lparen' | 'rparen'
interface Tok { type: TokType; value: string; quoted: boolean }

type Expr =
  | { kind: 'and' | 'or'; items: Expr[] }
  | { kind: 'not'; item: Expr }
  | { kind: 'pred'; test: (e: IndexEntry) => boolean; count?: number }

// ===== 词法分析 =====
const FUNC_PREFIX_SET = new Set([
  'size', 'ext', 'dm', 'datemodified', 'dc', 'datecreated', 'da', 'dateaccessed', 'type',
  'startwith', 'endwith', 'parent', 'infolder', 'nosubfolders', 'len', 'empty', 'root', 'count',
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
    // Everything：!. 表示「无扩展名」，不是 NOT .
    if (ch === '!' && s[i + 1] === '.') {
      out.push({ type: 'word', value: '!.', quoted: false }); i += 2; continue
    }
    if (ch === '!') { out.push({ type: 'not', value: '!', quoted: false }); i++; continue }
    if (ch === '<') { out.push({ type: 'lparen', value: '<', quoted: false }); i++; continue }
    if (ch === '>') { out.push({ type: 'rparen', value: '>', quoted: false }); i++; continue }
    if (ch === '"') {
      let buf = ''; i++
      while (i < s.length && s[i] !== '"') buf += s[i++]
      if (i < s.length) i++ // 跳过结束引号
      // 函数值带引号：parent:"c:\program files" → 合并为单个词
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
      // 函数值允许 < > 作为比较符（如 size:>10kb、dm:<2025-01-01），否则作为分组括号
      if ((c === '<' || c === '>') && !isFuncPrefix(buf)) break
      if (c === '!' && buf === '' && s[i + 1] !== '=') break
      buf += s[i++]
    }
    if (buf) out.push({ type: 'word', value: buf, quoted: false })
  }
  return out
}

// ===== 通配符 → 正则 =====
// Everything 机制：* 匹配 0+ 个字符（路径模式下可跨 \）；? 匹配 1 个字符不跨 \；
// segmentMode 用于尾随 \ 的目录名限定，此时 * 不跨 \
function wildcardRegex(p: string, whole: boolean, caseSensitive: boolean, pathMode = false, segmentMode = false): RegExp {
  let out = whole ? '^' : ''
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]
    if (ch === '*') {
      if (p[i + 1] === '*') { out += '.*'; i++ }
      else out += segmentMode ? '[^\\\\]*' : '.*'
    } else if (ch === '?') {
      out += (pathMode || segmentMode) ? '[^\\\\]' : '.'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  if (whole) out += '$'
  return new RegExp(out, caseSensitive ? '' : 'i')
}

// ===== 大小解析 =====
const SIZE_UNITS: Record<string, number> = {
  b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2,
  g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4,
}
// 对齐官方大小常数：tiny 0KB<size<=10KB；gigantic >128MB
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
  const m = v.trim().toLowerCase().match(/^([\d.]+)\s*(b|k|kb|m|mb|g|gb|t|tb)?$/)
  if (!m) return NaN
  return Math.round(parseFloat(m[1]) * (SIZE_UNITS[m[2] || 'b'] || 1))
}
function sizePredicate(val: string): (e: IndexEntry) => boolean {
  const v = val.trim().toLowerCase()
  if (v in SIZE_CONST) {
    const [lo, hi] = SIZE_CONST[v]
    return (e) => e.node.total >= lo && e.node.total <= hi
  }
  // 范围：start..end 或 start-end
  const range = v.match(/^([\d.]+[a-z]*)\s*(?:\.\.|-)\s*([\d.]+[a-z]*)$/)
  if (range) {
    const lo = parseSizeVal(range[1]), hi = parseSizeVal(range[2])
    if (!Number.isNaN(lo) && !Number.isNaN(hi)) return (e) => e.node.total >= lo && e.node.total <= hi
  }
  const m = v.match(/^(<=|>=|!=|==|=|<|>)\s*(.+)$/)
  // 官方：function:value 等于某设定值；不带比较符时是精确相等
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

// ===== 日期解析 =====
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
  // 相对区间：thisweek / lastweek / thismonth / lastmonth / thisyear / lastyear
  const period = s.match(/^(this|last|past|prev|current|coming|next)(week|month|year)$/)
  if (period) {
    const dir = ['last', 'past', 'prev'].includes(period[1]) ? -1 : 1
    const d = new Date(now)
    if (period[2] === 'week') {
      const dow = (d.getDay() + 6) % 7 // 周一为 0
      d.setDate(d.getDate() - dow + dir * 7 * (dir < 0 ? 1 : 0))
      if (dir < 0) return d.getTime()
      const end = new Date(d); end.setDate(d.getDate() + 7)
      return end.getTime()
    } else if (period[2] === 'month') {
      d.setDate(1); d.setMonth(d.getMonth() + dir)
      return d.getTime()
    } else {
      d.setMonth(0, 1); d.setFullYear(d.getFullYear() + dir)
      return d.getTime()
    }
  }
  if (s in MONTHS) return new Date(now.getFullYear(), MONTHS[s], 1).getTime()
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
/** 相对时长：2hours / 7days / 3weeks / 1year 等 → 毫秒；返回 NaN 表示不是相对时长 */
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
function datePredicate(val: string, field: 'mtime'): (e: IndexEntry) => boolean {
  const v = val.trim()
  // 日期范围：dm:2025-07-01..2026-06-30
  const range = v.match(/^(.+?)\.\.(.+)$/)
  if (range) {
    const lo = parseDateVal(range[1]), hi = parseDateVal(range[2])
    if (!Number.isNaN(lo) && !Number.isNaN(hi)) return (e) => e.node[field] >= lo && e.node[field] <= hi + DAY_MS - 1
  }
  const m = v.match(/^(<=|>=|<|>|=)\s*(.+)$/)
  const op = m ? m[1] : '='
  const raw = (m ? m[2] : v).trim()

  // Everything 相对时长：dm:2hours / dm:7days = 最近 N 时间内修改；
  // 带比较符时：dm:>1year = 早于 1 年前（超过 1 年），dm:<7days = 最近 7 天内
  const dur = parseRelativeDuration(raw)
  if (!Number.isNaN(dur)) {
    const since = Date.now() - dur
    if (!m) return (e) => e.node[field] >= since
    switch (op) {
      case '>': case '>=': return (e) => e.node[field] <= since
      case '<': case '<=': return (e) => e.node[field] >= since
      case '=': return (e) => Math.abs(e.node[field] - since) <= 3600000
      default: return () => false
    }
  }
  // thisweek / lastweek / thismonth 等作为「起点」，无比较符时表示从该起点至今
  const period = raw.toLowerCase().match(/^(this|last|past|prev|current|coming|next)(week|month|year)$/)
  if (period) {
    const from = parseDateVal(raw)
    if (!Number.isNaN(from) && !m) return (e) => e.node[field] >= from
  }
  const ts = parseDateVal(raw)
  if (Number.isNaN(ts)) return () => false
  const end = ts + DAY_MS - 1
  switch (op) {
    case '=': return (e) => e.node[field] >= ts && e.node[field] <= end
    case '<': return (e) => e.node[field] < ts
    case '<=': return (e) => e.node[field] <= end
    case '>': return (e) => e.node[field] > end
    case '>=': return (e) => e.node[field] >= ts
    default: return () => false
  }
}

// ===== 类型宏映射 =====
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

// ===== 修饰符 / 函数集合 =====
const MODIFIERS = new Set(['path', 'nopath', 'file', 'files', 'nofileonly', 'folder', 'folders', 'nofolderonly',
  'case', 'nocase', 'wfn', 'wholefilename', 'nowfn', 'nowholefilename', 'ww', 'wholeword', 'noww', 'nowholeword',
  'wildcards', 'nowildcards', 'regex', 'noregex'])
const FUNCTIONS = new Set(['size', 'ext', 'dm', 'datemodified', 'dc', 'datecreated', 'da', 'dateaccessed', 'type',
  'startwith', 'endwith', 'parent', 'infolder', 'nosubfolders', 'len', 'empty', 'root', 'count'])

interface TermOpts {
  path: boolean; caseSensitive: boolean; wholeFile: boolean; nowfn: boolean;
  wholeWord: boolean; wildcards: boolean; regex: boolean;
  filesOnly: boolean; foldersOnly: boolean; quoted: boolean
}
const defaultOpts = (quoted: boolean): TermOpts => ({
  path: false, caseSensitive: false, wholeFile: false, nowfn: false,
  wholeWord: false, wildcards: true, regex: false,
  filesOnly: false, foldersOnly: false, quoted,
})

function fileExt(name: string): string {
  const idx = name.lastIndexOf('.')
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : ''
}

function compileTerm(word: string, quoted: boolean): Expr | null {
  let rest = word
  const opts = defaultOpts(quoted)
  // 剥离修饰符链（ Everything 中前缀修饰符作用于其后的搜索词）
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
    // 纯 file: / folder: 作为独立筛选条件；其他纯修饰符视为开关忽略
    if (opts.filesOnly) return { kind: 'pred', test: (e) => e.node.type === 'file' }
    if (opts.foldersOnly) return { kind: 'pred', test: (e) => e.node.type === 'dir' }
    return null
  }

  // 无扩展名：!.（Everything 官方写法）
  if (rest === '!.' && !quoted) {
    return {
      kind: 'pred',
      test: (e) => {
        if (opts.filesOnly && e.node.type === 'dir') return false
        if (opts.foldersOnly && e.node.type === 'file') return false
        return e.node.name.lastIndexOf('.') <= 0
      },
    }
  }

  // 函数
  if (!quoted) {
    const m = rest.match(/^([a-z_]+):(.*)$/i)
    if (m && FUNCTIONS.has(m[1].toLowerCase())) {
      const fn = m[1].toLowerCase(), v = m[2]
      let test: ((e: IndexEntry) => boolean) | null = null
      let count: number | undefined
      switch (fn) {
        case 'size': test = sizePredicate(v); break
        case 'ext': {
          const exts = v.split(';').map((x) => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
          test = (e) => exts.includes(fileExt(e.node.name)) && e.node.type === 'file'
          break
        }
        case 'dm': case 'datemodified': test = datePredicate(v, 'mtime'); break
        case 'dc': case 'datecreated': test = datePredicate(v, 'mtime'); break // 引擎无创建时间时用 mtime
        case 'da': case 'dateaccessed': test = datePredicate(v, 'mtime'); break // 同上
        case 'type': {
          const cats = TYPE_MACROS[v.toLowerCase()]
          test = cats ? (e) => cats.includes(e.node.category) : () => false
          break
        }
        case 'startwith': case 'endwith': {
          // 预编译一次，避免对每条索引项重复 new RegExp
          const flags = opts.caseSensitive ? '' : 'i'
          const src = wildcardRegex(v.replace(/\//g, '\\'), false, opts.caseSensitive, opts.path).source
          const re = new RegExp(fn === 'startwith' ? '^' + src : src + '$', flags)
          const get = (e: IndexEntry) => opts.path ? e.node.path : e.node.name
          test = (e) => re.test(get(e))
          break
        }
        case 'parent': {
          // Everything：parent:c:\windows = 直接子项（不含子目录）
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
          test = (e) => {
            const idx = e.lowerPath.lastIndexOf('\\')
            return idx >= 0 && e.lowerPath.slice(0, idx) === p
          }
          break
        }
        case 'infolder': {
          // infolder：该目录及其所有子目录
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\'
          test = (e) => e.lowerPath.startsWith(p) || e.lowerPath === p.slice(0, -1)
          break
        }
        case 'nosubfolders': {
          // nosubfolders：仅该目录的直接子项，不含目录本身
          const p = v.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() + '\\'
          test = (e) => e.lowerPath.startsWith(p) && e.lowerPath.slice(p.length).indexOf('\\') < 0
          break
        }
        case 'len': test = numPredicate(v, (e) => e.node.name.length); break
        case 'empty': {
          // 官方 empty: = 空文件夹；empty:files = 0 字节文件
          if (v.toLowerCase() === 'files') test = (e) => e.node.type === 'file' && e.node.size === 0
          else test = (e) => e.node.type === 'dir' && e.node.fileCount === 0
          break
        }
        case 'root': test = (e) => !e.lowerPath.slice(3).includes('\\'); break
        case 'count': count = parseInt(v, 10); break
      }
      if (test) return { kind: 'pred', test }
      if (count !== undefined && Number.isFinite(count) && count > 0) return { kind: 'pred', test: () => true, count }
      return null
    }
    // 宏：audio: zip: doc: exe: 等（Everything 的 exe: 仅匹配可执行文件）
    if (m && !m[2]) {
      const k = m[1].toLowerCase()
      if (k === 'exe' || k === 'executable') {
        return { kind: 'pred', test: (e) => e.node.type === 'file' && fileExt(e.node.name) === 'exe' }
      }
      const macroCats = TYPE_MACROS[k]
      if (macroCats) return { kind: 'pred', test: (e) => macroCats.includes(e.node.category) }
    }
  }

  // 盘符限定：d: / c:|e: / !e:
  const drive = rest.match(/^([a-z]):$/i)
  if (drive && !quoted) {
    const prefix = drive[1].toLowerCase() + ':\\'
    return { kind: 'pred', test: (e) => e.lowerPath.startsWith(prefix) }
  }

  // 普通文本项
  const norm = opts.regex ? rest : rest.replace(/\//g, '\\')
  const usePath = opts.path || norm.includes('\\')
  const flags = opts.caseSensitive ? '' : 'i'
  // Everything：尾随 \ 表示限定在某个文件夹及其子路径内（以前缀段边界匹配）
  const trailingDir = usePath && norm.endsWith('\\') && !opts.regex && !opts.wholeFile
  const src = (e: IndexEntry) => usePath ? e.node.path : e.node.name
  let re: RegExp
  if (opts.regex) {
    try { re = new RegExp(norm, flags) }
    catch { throw new QueryParseError(`invalid_regex:${norm}`) }
  } else if (trailingDir) {
    const pat = norm.slice(0, -1)
    const drivePrefixed = /^[a-z]:/i.test(pat)
    const seg = wildcardRegex(pat, false, opts.caseSensitive, true, true).source
    const prefix = drivePrefixed ? '^' : '(?:^|\\\\)[^\\\\]*'
    re = new RegExp(`${prefix}(?:${seg})(?=\\\\|$)`, flags)
  } else {
    const hasWildcard = opts.wildcards && /[*?]/.test(norm)
    // Everything 默认：含通配符时匹配完整文件名；nowfn: 可关闭
    const whole = opts.wholeFile || (hasWildcard && !opts.nowfn)
    if (hasWildcard) {
      re = wildcardRegex(norm, whole, opts.caseSensitive, usePath)
    } else {
      const esc = opts.wildcards
        ? wildcardRegex(norm, false, opts.caseSensitive, usePath).source
        : norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      re = new RegExp(whole ? `^${esc}$` : esc, flags)
    }
  }
  // 全字：编译期一次性包裹零宽边界，避免逐条构造 RegExp
  if (opts.wholeWord && !opts.wholeFile && !trailingDir) {
    re = new RegExp(`(?<!\\w)(?:${re.source})(?!\\w)`, flags)
  }
  return {
    kind: 'pred',
    test: (e) => {
      if (opts.filesOnly && e.node.type === 'dir') return false
      if (opts.foldersOnly && e.node.type === 'file') return false
      return re.test(src(e))
    },
  }
}

// ===== 语法分析（递归下降）=====
class Parser {
  private toks: Tok[]
  private pos = 0
  constructor(toks: Tok[]) { this.toks = toks }

  parse(): Expr | null {
    if (!this.toks.length) return null
    const expr = this.parseOr()
    if (this.pos < this.toks.length) throw new QueryParseError('unmatched_paren')
    return expr
  }
  private peek(): Tok | undefined { return this.toks[this.pos] }
  private parseOr(): Expr {
    const items = [this.parseAnd()]
    while (this.peek()?.type === 'or') { this.pos++; items.push(this.parseAnd()) }
    return items.length === 1 ? items[0] : { kind: 'or', items }
  }
  private parseAnd(): Expr {
    const items: Expr[] = []
    while (this.pos < this.toks.length) {
      const t = this.peek()!
      if (t.type === 'or' || t.type === 'rparen') break
      if (t.type === 'not') { this.pos++; items.push({ kind: 'not', item: this.parseUnary() }); continue }
      items.push(this.parseUnary())
    }
    if (!items.length) throw new QueryParseError('missing_term')
    return items.length === 1 ? items[0] : { kind: 'and', items }
  }
  private parseUnary(): Expr {
    const t = this.peek()
    if (!t) throw new QueryParseError('missing_term')
    if (t.type === 'not') { this.pos++; return { kind: 'not', item: this.parseUnary() } }
    if (t.type === 'lparen') {
      this.pos++
      const inner = this.parseOr()
      if (this.peek()?.type !== 'rparen') throw new QueryParseError('missing_gt')
      this.pos++
      return inner
    }
    if (t.type === 'word') { this.pos++; return compileTerm(t.value, t.quoted) || { kind: 'pred', test: () => true } }
    throw new QueryParseError('unexpected_op')
  }
}

export interface CompiledQuery {
  test: (e: IndexEntry) => boolean
  limit?: number
}

/** 解析并编译 Everything 风格查询；语法错误抛 QueryParseError */
export function compileEverythingQuery(input: string): CompiledQuery | null {
  const q = input.trim()
  if (!q) return null

  // regex: 覆盖整个查询语法（Everything 官方行为）；支持 path: / case: 前缀
  const rxPrefix = q.match(/^(?:(path|nopath|case|nocase):\s*)*regex:/i)
  if (rxPrefix && !q.startsWith('"')) {
    const head = q.slice(0, rxPrefix[0].length - 'regex:'.length)
    const pattern = q.slice(rxPrefix[0].length).trim()
    const caseSensitive = /case:/i.test(head)
    const usePath = /path:/i.test(head) && !/nopath:/i.test(head)
    let re: RegExp
    try { re = new RegExp(pattern, caseSensitive ? '' : 'i') }
    catch { throw new QueryParseError(`invalid_regex:${pattern}`) }
    return { test: (e) => re.test(usePath ? e.node.path : e.node.name) }
  }

  const ast = new Parser(tokenize(q)).parse()
  if (!ast) return null
  let limit: number | undefined
  const collect = (x: Expr) => {
    if (x.kind === 'and') x.items.forEach(collect)
    else if (x.kind === 'pred' && x.count !== undefined) limit = x.count
  }
  collect(ast)
  const evalExpr = (x: Expr, e: IndexEntry): boolean => {
    switch (x.kind) {
      case 'pred': return x.test(e)
      case 'not': return !evalExpr(x.item, e)
      case 'and': return x.items.every((i) => evalExpr(i, e))
      case 'or': return x.items.some((i) => evalExpr(i, e))
    }
  }
  return { test: (e) => evalExpr(ast, e), limit }
}
