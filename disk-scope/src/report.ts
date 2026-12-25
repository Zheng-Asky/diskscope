import type { ScanResult, DiffEntry, FileNode } from './types'

function fmt(n: number): string {
  if (n <= 0) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1)
  return `${(n / Math.pow(1024, i)).toFixed(1)} ${u[i]}`
}
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
const CAT: Record<string, string> = {
  video: '视频', image: '图片', document: '文档', archive: '压缩包',
  code: '代码', system: '系统', audio: '音频', other: '其他',
}

const CSS = `* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1a2230; background: #f5f7fa; line-height: 1.6; padding: 32px; }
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

export function generateHtmlReport(result: ScanResult, diff?: DiffEntry[]): string {
  let h = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>DiskScope 磁盘空间分析报告</title><style>'
  h += CSS + '</style></head><body><div class="page">'
  h += '<h1>DiskScope 磁盘空间分析报告</h1>'
  h += `<div class="subtitle">磁盘 ${esc(result.meta.drive)} · 生成于 ${new Date().toLocaleString('zh-CN')} · 引擎 ${esc(result.meta.engine || '磁盘遍历')}</div>`

  h += '<h2>一、扫描概览</h2><div class="stats">'
  for (const [label, value] of [
    ['已用空间', fmt(result.meta.totalBytes)],
    ['文件总数', result.meta.fileCount.toLocaleString()],
    ['文件夹数', result.meta.dirCount.toLocaleString()],
    ['扫描耗时', `${result.meta.durationMs} ms`],
  ]) {
    h += `<div class="stat"><div class="label">${label}</div><div class="value">${value}</div></div>`
  }
  h += '</div>'

  h += '<h2>二、文件类型分布</h2><table><thead><tr><th>类型</th><th>占用</th><th>文件数</th><th style="width:40%">占比</th></tr></thead><tbody>'
  const total = result.typeStats.reduce((s, x) => s + x.bytes, 0)
  for (const s of result.typeStats) {
    const pct = total ? (s.bytes / total) * 100 : 0
    h += `<tr><td>${CAT[s.category] || s.category}</td><td class="num">${fmt(s.bytes)}</td><td class="num">${s.count}</td><td><span class="bar" style="width:${Math.max(1, pct * 2)}px"></span>${pct.toFixed(1)}%</td></tr>`
  }
  h += '</tbody></table>'

  h += '<h2>三、最大的文件（Top 20）</h2><table><thead><tr><th>#</th><th>文件名</th><th>大小</th><th>路径</th></tr></thead><tbody>'
  for (const [i, f] of result.topFiles.slice(0, 20).entries()) {
    h += `<tr><td>${i + 1}</td><td>${esc(f.name)}</td><td class="num">${fmt(f.size)}</td><td style="font-size:11px;color:#6b7a90;word-break:break-all">${esc(f.path)}</td></tr>`
  }
  if (!result.topFiles.length) h += '<tr><td colspan="4" style="color:#98a5b8">无超过 50MB 的文件</td></tr>'
  h += '</tbody></table>'

  if (diff) {
    const label: Record<string, string> = { added: '新增', grown: '增长', shrunk: '减少', removed: '移除' }
    h += '<h2>四、快照对比变化</h2><table><thead><tr><th>类型</th><th>名称</th><th>变化量</th><th>路径</th></tr></thead><tbody>'
    for (const e of diff.slice(0, 40)) {
      h += `<tr><td><span class="badge ${e.kind}">${label[e.kind]}</span></td><td>${esc(e.name)}</td><td class="num">${e.delta > 0 ? '+' : ''}${fmt(Math.abs(e.delta))}</td><td style="font-size:11px;color:#6b7a90;word-break:break-all">${esc(e.path)}</td></tr>`
    }
    if (!diff.length) h += '<tr><td colspan="4" style="color:#98a5b8">无显著变化</td></tr>'
    h += '</tbody></table>'
  }

  h += '<div class="footer">由 DiskScope 生成 · 本报告为静态快照，不包含实时数据</div></div></body></html>'
  return h
}

export function generateCsvReport(result: ScanResult): string {
  let out = '路径,名称,类型,大小(字节),文件数,修改时间(ms)\n'
  const walk = (n: FileNode) => {
    out += `${n.path.replace(/"/g, '""')},${n.name.replace(/"/g, '""')},${n.type},${n.size},${n.fileCount},${n.mtime}\n`
    if (n.children) n.children.forEach(walk)
  }
  walk(result.root)
  return out
}
