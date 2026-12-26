// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// DiskScope scan engine (Node prototype)
// Note: prototype engine implemented with directory traversal; the Tauri edition replaces it with the Rust MFT direct-read engine,
// as long as the output preserves the ScanResult structure (see src/types.ts), the UI layer needs no changes.
const fs = require('node:fs')
const path = require('node:path')

const EXCLUDE = new Set([
  '$recycle.bin', 'system volume information', 'node_modules', '.git',
  '.svn', '__pycache__', '.cache', 'thumbs.db', 'desktop.ini',
])

function categorize(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '')
  if (['mp4','mkv','avi','mov','wmv','flv','webm','m4v','ts'].includes(e)) return 'video'
  if (['jpg','jpeg','png','gif','bmp','webp','svg','tif','tiff','heic','raw'].includes(e)) return 'image'
  if (['mp3','wav','flac','aac','ogg','m4a','wma'].includes(e)) return 'audio'
  if (['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','md','rtf','csv','epub','odt'].includes(e)) return 'document'
  if (['zip','rar','7z','tar','gz','bz2','xz','iso','dmg','cab'].includes(e)) return 'archive'
  if (['exe','dll','sys','msi','bin','dat','tmp','log','ini','cfg','reg','db','sqlite'].includes(e)) return 'system'
  if (['js','jsx','ts','tsx','py','java','c','cpp','h','hpp','cs','go','rs','php','rb','sh','bat','ps1','json','yaml','yml','toml','xml','html','css','scss','vue','svelte','sql','gradle','mk'].includes(e)) return 'code'
  return 'other'
}

function listDrives() {
  const out = []
  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c)
    const root = `${letter}:\\`
    try {
      if (!fs.existsSync(root)) continue
      const st = fs.statfsSync(root)
      const total = st.blocks * st.bsize
      const free = st.bavail * st.bsize
      out.push({ name: `${letter}:`, label: `${letter}: Drive`, total, free })
    } catch (_) { /* skip optical drives / no media */ }
  }
  return out
}

function scanDrive(drive, opts = {}) {
  const maxDepth = Math.max(1, Math.min(opts.maxDepth ?? 7, 20))
  const maxFiles = Math.max(1000, Math.min(opts.maxFiles ?? 200000, 2000000))
  const maxChildren = Math.max(20, Math.min(opts.maxChildren ?? 150, 1000))
  const root = drive.endsWith('\\') ? drive : `${drive}\\`
  const started = Date.now()

  const ctx = {
    nodes: 0,
    dirCount: 0,
    fileCount: 0,
    totalBytes: 0,
    truncated: false,
    skipped: [],
    typeStats: new Map(),
    topFiles: [],
    bySize: new Map(),
  }

  const rootNode = walk(root, 0, ctx, maxDepth, maxFiles)
  prune(rootNode, maxChildren)

  // Duplicate pre-filter: same size + same filename, and larger than 1MB
  const duplicateGroups = []
  for (const [size, items] of ctx.bySize) {
    if (size < 1024 * 1024 || items.length < 2) continue
    const byName = new Map()
    for (const it of items) {
      if (!byName.has(it.name)) byName.set(it.name, [])
      byName.get(it.name).push(it.path)
    }
    for (const [name, files] of byName) {
      if (files.length >= 2) duplicateGroups.push({ hash: `${size}:${name}`, size, files })
    }
  }
  duplicateGroups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1))

  const typeStats = [...ctx.typeStats.entries()]
    .map(([category, v]) => ({ category, bytes: v.bytes, count: v.count }))
    .sort((a, b) => b.bytes - a.bytes)

  return {
    meta: {
      drive,
      scannedAt: Date.now(),
      durationMs: Date.now() - started,
      fileCount: ctx.fileCount,
      dirCount: ctx.dirCount,
      totalBytes: ctx.totalBytes,
      truncated: ctx.truncated,
      skipped: ctx.skipped.slice(0, 100),
    },
    root: rootNode,
    typeStats,
    topFiles: ctx.topFiles.sort((a, b) => b.size - a.size).slice(0, 100),
    duplicateGroups: duplicateGroups.slice(0, 50),
  }
}

function walk(dir, depth, ctx, maxDepth, maxFiles) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    if (ctx.skipped.length < 200) ctx.skipped.push(`${dir} (${e.code || 'error'})`)
    return null
  }

  const node = {
    id: dir,
    name: path.basename(dir) || dir,
    path: dir,
    type: 'dir',
    size: 0,
    total: 0,
    fileCount: 0,
    mtime: 0,
    category: 'other',
    children: [],
  }
  ctx.dirCount++

  for (const ent of entries) {
    if (ctx.nodes >= maxFiles) { ctx.truncated = true; break }
    const lower = ent.name.toLowerCase()
    if (EXCLUDE.has(lower)) continue
    const full = path.join(dir, ent.name)
    ctx.nodes++

    if (ent.isDirectory()) {
      if (depth + 1 > maxDepth) {
        ctx.truncated = true
        continue
      }
      const child = walk(full, depth + 1, ctx, maxDepth, maxFiles)
      if (child) {
        node.children.push(child)
        node.total += child.total
        node.fileCount += child.fileCount
        node.mtime = Math.max(node.mtime, child.mtime)
      }
    } else if (ent.isFile()) {
      let st
      try { st = fs.statSync(full) } catch (e) {
        if (ctx.skipped.length < 200) ctx.skipped.push(`${full} (${e.code || 'error'})`)
        continue
      }
      const ext = path.extname(ent.name)
      const cat = categorize(ext)
      const file = {
        id: full,
        name: ent.name,
        path: full,
        type: 'file',
        size: st.size,
        total: st.size,
        fileCount: 1,
        mtime: st.mtimeMs,
        category: cat,
      }
      node.children.push(file)
      node.total += st.size
      node.fileCount++
      node.mtime = Math.max(node.mtime, st.mtimeMs)
      ctx.fileCount++
      ctx.totalBytes += st.size

      const t = ctx.typeStats.get(cat) || { bytes: 0, count: 0 }
      t.bytes += st.size; t.count++
      ctx.typeStats.set(cat, t)

      if (st.size >= 50 * 1024 * 1024) {
        ctx.topFiles.push({ path: full, name: ent.name, size: st.size, category: cat, mtime: st.mtimeMs })
      }
      if (st.size >= 1024 * 1024) {
        if (!ctx.bySize.has(st.size)) ctx.bySize.set(st.size, [])
        ctx.bySize.get(st.size).push({ name: ent.name, path: full })
      }
    }
  }
  return node
}

function prune(node, maxChildren) {
  if (!node.children || node.children.length === 0) return node
  node.children.sort((a, b) => b.total - a.total)
  if (node.children.length > maxChildren) {
    const kept = node.children.slice(0, maxChildren)
    const rest = node.children.slice(maxChildren)
    kept.push({
      id: `${node.path}::__others__`,
      name: `Other ${rest.length} items`,
      path: node.path,
      type: 'dir',
      size: 0,
      total: rest.reduce((s, c) => s + c.total, 0),
      fileCount: rest.reduce((s, c) => s + c.fileCount, 0),
      mtime: 0,
      category: 'other',
      children: [],
    })
    node.children = kept
  }
  for (const c of node.children) prune(c, maxChildren)
  return node
}

module.exports = { listDrives, scanDrive }
