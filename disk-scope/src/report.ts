// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { ScanResult, DiffEntry, FileNode, CleanupLogEntry } from './types'
import { t, getLocale, type MessageKey } from './i18n'

function fmt(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0 B'
  const sign = n < 0 ? '-' : ''
  const a = Math.abs(n)
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(a) / Math.log(1024)), u.length - 1)
  return `${sign}${(a / Math.pow(1024, i)).toFixed(1)} ${u[i]}`
}
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const CSS = `* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Yu Gothic", "Malgun Gothic", "Noto Sans", sans-serif; color: #1a2230; background: #f5f7fa; line-height: 1.6; padding: 32px; }
.page { max-width: 960px; margin: 0 auto; background: #fff; border-radius: 12px; padding: 40px 48px; box-shadow: 0 2px 16px rgba(0,0,0,.06); }
h1 { font-size: 26px; font-weight: 600; color: #12263f; margin-bottom: 4px; }
.subtitle { color: #6b7a90; font-size: 13px; margin-bottom: 28px; }
h2 { font-size: 17px; font-weight: 600; color: #12263f; margin: 28px 0 12px; border-bottom: 2px solid #e8eef6; padding-bottom: 8px; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 8px; }
.stat { background: #f0f5fb; border-radius: 8px; padding: 14px 16px; }
.stat .label { font-size: 12px; color: #6b7a90; }
.stat .value { font-size: 22px; font-weight: 600; color: #1f5fa8; margin-top: 4px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; background: #f0f5fb; padding: 8px 10px; color: #4a5b73; font-weight: 600; }
td { padding: 7px 10px; border-bottom: 1px solid #eef2f7; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
.bar { display: inline-block; height: 8px; background: #4c9aff; border-radius: 4px; vertical-align: middle; margin-right: 8px; }
.badge { display: inline-block; padding: 1px 7px; border-radius: 4px; font-size: 11px; }
.badge.added { background: #e6f7ec; color: #1a7f37; }
.badge.grown { background: #fdeaea; color: #b42318; }
.badge.shrunk { background: #e7f4f5; color: #0e7490; }
.badge.removed { background: #f0f2f5; color: #667085; }
.footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e8eef6; font-size: 11px; color: #98a5b8; }
@media print { body { background: #fff; padding: 0; } .page { box-shadow: none; padding: 0; max-width: none; } }`

export type ReportTemplate = 'standard' | 'compact' | 'diff'

export function generateHtmlReport(result: ScanResult, diff?: DiffEntry[], template: ReportTemplate = 'standard'): string {
  const locale = getLocale()
  const mode = template === 'diff' && !diff ? 'standard' : template
  let h = `<!DOCTYPE html><html lang="${locale}"><head><meta charset="UTF-8"><title>${esc(t('report.docTitle'))}</title><style>`
  h += CSS + '</style></head><body><div class="page">'
  h += `<h1>${esc(t('report.docTitle'))}</h1>`
  h += `<div class="subtitle">${esc(t('report.subtitle', {
    drive: result.meta.drive,
    time: new Date().toLocaleString(locale),
    engine: result.meta.engine || t('report.engineFallback'),
  }))}</div>`

  h += `<h2>${esc(t('report.overview'))}</h2><div class="stats">`
  for (const [label, value] of [
    [t('report.usedSpace'), fmt(result.meta.totalBytes)],
    [t('report.fileTotal'), result.meta.fileCount.toLocaleString()],
    [t('report.folderCount'), result.meta.dirCount.toLocaleString()],
    [t('report.scanTime'), `${result.meta.durationMs} ms`],
  ]) {
    h += `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`
  }
  h += '</div>'

  if (mode !== 'diff') {
    if (mode === 'standard') {
      h += `<h2>${esc(t('report.typeDist'))}</h2><table><thead><tr><th>${esc(t('report.type'))}</th><th>${esc(t('report.used'))}</th><th>${esc(t('report.files'))}</th><th style="width:40%">${esc(t('report.ratio'))}</th></tr></thead><tbody>`
      const total = result.typeStats.reduce((s, x) => s + x.bytes, 0)
      for (const s of result.typeStats) {
        const pct = total ? (s.bytes / total) * 100 : 0
        h += `<tr><td>${esc(t(`category.${s.category}` as MessageKey) || s.category)}</td><td class="num">${fmt(s.bytes)}</td><td class="num">${s.count}</td><td><span class="bar" style="width:${Math.max(1, pct * 2)}px"></span>${pct.toFixed(1)}%</td></tr>`
      }
      h += '</tbody></table>'
    }

    h += `<h2>${esc(t('report.topFiles'))}</h2><table><thead><tr><th>#</th><th>${esc(t('report.name'))}</th><th>${esc(t('view.size'))}</th><th>${esc(t('report.path'))}</th></tr></thead><tbody>`
    for (const [i, f] of result.topFiles.slice(0, mode === 'compact' ? 10 : 20).entries()) {
      h += `<tr><td>${i + 1}</td><td>${esc(f.name)}</td><td class="num">${fmt(f.size)}</td><td style="font-size:11px;color:#6b7a90;word-break:break-all">${esc(f.path)}</td></tr>`
    }
    if (!result.topFiles.length) h += `<tr><td colspan="4" style="color:#98a5b8">${esc(t('report.noBig'))}</td></tr>`
    h += '</tbody></table>'
  }

  if (diff) {
    const label: Record<string, MessageKey> = { added: 'diff.added', grown: 'diff.grown', shrunk: 'diff.shrunk', removed: 'diff.removed' }
    h += `<h2>${esc(t('report.diff'))}</h2><table><thead><tr><th>${esc(t('report.kind'))}</th><th>${esc(t('report.name'))}</th><th>${esc(t('report.delta'))}</th><th>${esc(t('report.path'))}</th></tr></thead><tbody>`
    for (const e of diff.slice(0, 40)) {
      const known = Object.prototype.hasOwnProperty.call(label, e.kind)
      const cls = known ? e.kind : 'removed'
      h += `<tr><td><span class="badge ${cls}">${esc(t(label[e.kind] || 'diff.removed'))}</span></td><td>${esc(e.name)}</td><td class="num">${e.delta > 0 ? '+' : ''}${fmt(e.delta)}</td><td style="font-size:11px;color:#6b7a90;word-break:break-all">${esc(e.path)}</td></tr>`
    }
    if (!diff.length) h += `<tr><td colspan="4" style="color:#98a5b8">${esc(t('report.noChanges'))}</td></tr>`
    h += '</tbody></table>'
  }

  h += `<div class="footer">${esc(t('report.footer'))}</div></div></body></html>`
  return h
}

/** Structured machine-readable export with the same sections as the standard report. */
export function generateJsonReport(result: ScanResult, diff?: DiffEntry[]): string {
  return JSON.stringify({
    format: 'diskscope-report',
    version: 1,
    generatedAt: new Date().toISOString(),
    locale: getLocale(),
    meta: result.meta,
    typeStats: result.typeStats,
    topFiles: result.topFiles,
    duplicateGroups: result.duplicateGroups,
    ...(diff ? { diff } : {}),
  }, null, 2)
}

function csvCell(v: string | number): string {
  const s = String(v)
  // Guard against spreadsheet formula injection from filenames/paths (e.g. "=HYPERLINK(...)").
  const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function generateCsvReport(result: ScanResult): string {
  let out = [t('report.path'), t('report.name'), t('report.kind'), t('view.size'), t('view.fileCount'), t('view.modified')]
    .map(csvCell).join(',') + '\n'
  const walk = (n: FileNode) => {
    out += [n.path, n.name, n.type, n.size, n.fileCount, n.mtime].map(csvCell).join(',') + '\n'
    if (n.children) n.children.forEach(walk)
  }
  walk(result.root)
  return out
}

/** Everything File List (EFU) export for interop with Everything and WizTree imports. */
export function generateEfuReport(result: ScanResult): string {
  const FILETIME_EPOCH_OFFSET_MS = 11644473600000n
  const toFiletime = (ms: number): string => {
    if (!Number.isFinite(ms) || ms <= 0) return '0'
    return ((BigInt(Math.floor(ms)) + FILETIME_EPOCH_OFFSET_MS) * 10000n).toString()
  }
  const lines = ['Filename,Size,Date Modified,Date Created,Date Accessed,Attributes']
  const walk = (n: FileNode) => {
    if (n.type === 'file') {
      const escaped = n.path.replace(/"/g, '""')
      // Attributes is optional in EFU; leave it empty rather than claiming a fixed archive flag.
      lines.push(`"${escaped}",${n.size},${toFiletime(n.mtime)},0,${toFiletime(n.atime || n.mtime)},`)
    }
    if (n.children) n.children.forEach(walk)
  }
  walk(result.root)
  return lines.join('\n') + '\n'
}

/** Export the persistent cleanup/undo audit log as CSV (one row per affected item). */
export function generateCleanupLogCsv(entries: CleanupLogEntry[]): string {
  let out = ['Time', 'Batch ID', 'Action', 'Path', 'OK', 'Message', 'Freed Bytes']
    .map(csvCell).join(',') + '\n'
  for (const e of entries) {
    for (const item of e.items) {
      const freed = e.action === 'cleanup' && item.ok
        ? Math.round(e.freedBytes / Math.max(1, e.succeeded))
        : 0
      out += [
        new Date(e.at).toISOString(), e.id, e.action, item.path,
        item.ok ? 'yes' : 'no', item.message, freed,
      ].map(csvCell).join(',') + '\n'
    }
  }
  return out
}
