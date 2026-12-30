// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// DiskScope local scan service (browser dev mode)
// Vite proxies /api here; only loopback origins and a per-process local token are accepted.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { listDrives, scanDrive } = require('./scan-engine.cjs')
const policy = require('../shared/policy.json')

const PORT = Number(process.env.DISKSCOPE_PORT || 5188)
const SNAPSHOT_DIR = process.env.DISKSCOPE_SNAPSHOT_DIR || path.join(__dirname, 'snapshots')
const VERSION = '0.0.1'
const MAX_BODY_BYTES = 256 * 1024 * 1024
const TOKEN_FILE = path.join(__dirname, '..', 'node_modules', '.cache', 'diskscope-local-token')
const allowedRoots = new Set()

// Protected system locations, loaded from the same policy.json as src-tauri/src/cleanup.rs.
const PROTECTED_TREES = new Set(policy.protectedTrees)
const PROTECTED_SELF_DIRS = new Set(policy.protectedSelfDirs)
const PROTECTED_FILE_NAMES = new Set(policy.protectedFileNames)

function loadOrCreateToken() {
  if (process.env.DISKSCOPE_TOKEN) return process.env.DISKSCOPE_TOKEN
  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
    if (/^[a-f0-9]{32,}$/.test(existing)) return existing
  } catch (_) { /* not created yet */ }
  const token = crypto.randomBytes(24).toString('hex')
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
    fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 })
  } catch (_) { /* keep in-memory token */ }
  return token
}

const LOCAL_TOKEN = loadOrCreateToken()

function ensureSnapshotDir() {
  if (!fs.existsSync(SNAPSHOT_DIR)) fs.mkdirSync(SNAPSHOT_DIR, { recursive: true })
}

function readSnapshotFile(file) {
  const raw = fs.readFileSync(file)
  return JSON.parse(file.endsWith('.gz') ? zlib.gunzipSync(raw) : raw)
}

function isLocalOrigin(origin) {
  try {
    const u = new URL(origin)
    return (u.protocol === 'http:' || u.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)
  } catch (_) { return false }
}

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function json(req, res, code, data) {
  const origin = req.headers.origin
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  }
  if (origin && isLocalOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-DiskScope-Token'
    headers['Access-Control-Allow-Methods'] = 'GET,POST,OPTIONS'
  }
  res.writeHead(code, headers)
  res.end(JSON.stringify(data))
}

function readBody(req, res) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY_BYTES) {
        json(req, res, 413, { error: 'Request body too large' })
        req.destroy()
        resolve(null)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return resolve(null)
      const buf = Buffer.concat(chunks).toString('utf8')
      try { resolve(buf ? JSON.parse(buf) : {}) } catch (e) { resolve({ __parseError: e.message }) }
    })
    req.on('error', () => resolve(null))
  })
}

const ENV_ROOTS = (name) => new Set(
  String(process.env[name] || '').split(/[\r\n,]+/)
    .map((x) => x.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase())
    .filter(Boolean)
)
const UNC_ROOTS = ENV_ROOTS('DISKSCOPE_UNC_ROOTS')
const CLOUD_ROOTS = ENV_ROOTS('DISKSCOPE_CLOUD_ROOTS')

function driveRoot(drive) {
  const s = String(drive || '').trim().replace(/\//g, '\\').replace(/\\+$/, '')
  const lower = s.toLowerCase()
  if (UNC_ROOTS.has(lower)) return `${lower}\\`
  if (CLOUD_ROOTS.has(lower)) return `${lower}\\`
  const m = s.match(/^([A-Za-z]):(\\.*)?$/)
  if (m) return m[2] ? `${lower}\\` : `${m[1].toLowerCase()}:\\`
  return ''
}

function addAllowedRoot(drive) {
  const root = driveRoot(drive)
  // Only local paths outside registered cloud folders authorize hash reads; UNC stays read-only.
  if (!root || !/^[a-z]:\\/.test(root)) return
  for (const r of CLOUD_ROOTS) {
    if (root === r || root.startsWith(`${r}\\`)) return
  }
  allowedRoots.add(root)
}

// Reject junctions / symlinks on any path component, matching src-tauri/src/cleanup.rs.
function hasReparseComponent(p) {
  const s = String(p).replace(/\//g, '\\')
  const trimmed = s.replace(/\\+$/, '')
  if (trimmed.length < 3) return false
  for (let i = 3; i <= trimmed.length;) {
    const next = trimmed.indexOf('\\', i)
    const prefix = next < 0 ? trimmed : trimmed.slice(0, next)
    try {
      if (fs.lstatSync(prefix).isSymbolicLink()) return true
    } catch (_) { /* missing component: lexically normalized path still checked */ }
    if (next < 0) break
    i = next + 1
  }
  return false
}

function isAuthorizedPath(p) {
  if (typeof p !== 'string' || !p) return false
  const normalized = path.win32.resolve(p).toLowerCase()
  if (!/^[a-z]:\\/.test(normalized)) return false
  for (const r of CLOUD_ROOTS) {
    if (normalized === r || normalized.startsWith(`${r}\\`)) return false
  }
  let inRoot = false
  for (const root of allowedRoots) {
    if (normalized === root.slice(0, -1) || normalized.startsWith(root)) { inRoot = true; break }
  }
  if (!inRoot) return false
  const parts = normalized.slice(3).split('\\').filter(Boolean)
  const first = parts[0]
  if (first && PROTECTED_TREES.has(first)) return false
  if (first && PROTECTED_SELF_DIRS.has(first) && parts.length <= 2) return false
  const last = parts[parts.length - 1]
  if (last && PROTECTED_FILE_NAMES.has(last)) return false
  if (hasReparseComponent(normalized)) return false
  return true
}

function compareSnapshots(a, b) {
  const da = a.meta?.drive, db = b.meta?.drive
  if (da && db && da.toLowerCase() !== db.toLowerCase()) {
    throw new Error(`Cannot compare snapshots from different drives (${da} vs ${db})`)
  }
  const walk = (n, m) => {
    if (!n || typeof n.path !== 'string') return
    m.set(n.path.toLowerCase(), { path: n.path, total: n.total ?? 0 })
    if (n.children) for (const c of n.children) walk(c, m)
  }
  const mapA = new Map(), mapB = new Map()
  walk(a.root, mapA)
  walk(b.root, mapB)
  const entries = []
  for (const key of new Set([...mapA.keys(), ...mapB.keys()])) {
    if (key === '__total_usage__') continue
    const before = mapA.get(key)?.total ?? 0
    const after = mapB.get(key)?.total ?? 0
    const delta = after - before
    if (delta === 0) continue
    let kind = 'grown'
    if (before === 0) kind = 'added'
    else if (after === 0) kind = 'removed'
    else if (delta < 0) kind = 'shrunk'
    const displayPath = mapB.get(key)?.path || mapA.get(key)?.path || key
    const name = displayPath.split('\\').pop() || displayPath
    entries.push({ path: displayPath, name, kind, delta, before, after })
  }
  // Total-level change: append only when meta.totalBytes differs from the root node total.
  const mb = a.meta?.totalBytes || 0, ma = b.meta?.totalBytes || 0
  const totalDelta = ma - mb
  const rootTotalA = a.root?.total ?? 0
  const rootTotalB = b.root?.total ?? 0
  if (totalDelta !== 0 && (mb !== rootTotalA || ma !== rootTotalB) &&
      !entries.some((e) => e.path === '__total_usage__')) {
    entries.push({
      path: '__total_usage__', name: 'Total usage',
      kind: totalDelta > 0 ? 'grown' : 'shrunk',
      delta: totalDelta, before: mb, after: ma,
    })
  }
  return entries.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 300)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const origin = req.headers.origin
  if (!isLoopbackAddress(req.socket.remoteAddress)) return json(req, res, 403, { error: 'Forbidden remote address' })
  if (origin && !isLocalOrigin(origin)) return json(req, res, 403, { error: 'Forbidden origin' })
  if (req.method === 'OPTIONS') return json(req, res, 200, {})

  try {
    if (url.pathname === '/api/health') {
      return json(req, res, 200, { ok: true, version: VERSION, engine: 'node-walk' })
    }
    if (url.pathname !== '/api/health' && req.headers['x-diskscope-token'] !== LOCAL_TOKEN) {
      return json(req, res, 401, { error: 'Missing or invalid local token' })
    }

    if (url.pathname === '/api/drives') {
      return json(req, res, 200, { drives: listDrives() })
    }

    if (url.pathname === '/api/scan' && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body) return
      if (body.__parseError) return json(req, res, 400, { error: body.__parseError })
      const drive = body.drive
      if (!driveRoot(drive)) return json(req, res, 400, { error: 'Invalid drive parameter' })
      addAllowedRoot(drive)
      const result = scanDrive(drive, {
        maxDepth: body.maxDepth,
        maxFiles: body.maxFiles,
        maxChildren: body.maxChildren,
      })
      return json(req, res, 200, result)
    }

    if (url.pathname === '/api/snapshots' && req.method === 'GET') {
      ensureSnapshotDir()
      const files = fs.readdirSync(SNAPSHOT_DIR).filter((f) => f.endsWith('.json.gz') || f.endsWith('.json'))
      const items = files.map((f) => {
        try {
          const data = readSnapshotFile(path.join(SNAPSHOT_DIR, f))
          const id = data.id || f.replace(/\.json\.gz$/, '').replace(/\.json$/, '')
          return { id, name: data.name, createdAt: data.createdAt, drive: data.result?.meta?.drive, result: data.result }
        } catch (_) { return null }
      }).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt)
      return json(req, res, 200, { snapshots: items })
    }

    if (url.pathname === '/api/snapshots' && req.method === 'POST') {
      ensureSnapshotDir()
      const body = await readBody(req, res)
      if (!body) return
      if (body.__parseError) return json(req, res, 400, { error: body.__parseError })
      if (!body.result?.meta || !body.result?.root) {
        return json(req, res, 400, { error: 'Invalid snapshot result' })
      }
      const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
      const payload = {
        id,
        name: body.name || `Snapshot ${new Date().toLocaleString("zh-CN")}`,
        createdAt: Date.now(),
        result: body.result,
      }
      fs.writeFileSync(path.join(SNAPSHOT_DIR, `${id}.json.gz`), zlib.gzipSync(Buffer.from(JSON.stringify(payload))))
      return json(req, res, 200, { ok: true, id })
    }

    if (url.pathname === '/api/snapshots/load' && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body) return
      const id = String(body.id || '').replace(/[^\w-]/g, '')
      if (!id) return json(req, res, 400, { error: 'Invalid snapshot ID' })
      const gz = path.join(SNAPSHOT_DIR, `${id}.json.gz`)
      const plain = path.join(SNAPSHOT_DIR, `${id}.json`)
      const file = fs.existsSync(gz) ? gz : plain
      if (!fs.existsSync(file)) return json(req, res, 404, { error: 'Snapshot not found' })
      return json(req, res, 200, readSnapshotFile(file))
    }

    if (url.pathname === '/api/snapshots/delete' && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body) return
      const id = String(body.id || '').replace(/[^\w-]/g, '')
      if (!id) return json(req, res, 400, { error: 'Invalid snapshot ID' })
      const gz = path.join(SNAPSHOT_DIR, `${id}.json.gz`)
      const plain = path.join(SNAPSHOT_DIR, `${id}.json`)
      const file = fs.existsSync(gz) ? gz : plain
      if (!fs.existsSync(file)) return json(req, res, 200, { ok: true, deleted: false })
      fs.unlinkSync(file)
      return json(req, res, 200, { ok: true, deleted: true })
    }

    if (url.pathname === '/api/diff' && req.method === 'POST') {
      ensureSnapshotDir()
      const body = await readBody(req, res)
      if (!body) return
      const load = (id) => {
        const clean = String(id || '').replace(/[^\w-]/g, '')
        const gz = path.join(SNAPSHOT_DIR, `${clean}.json.gz`)
        const plain = path.join(SNAPSHOT_DIR, `${clean}.json`)
        const file = fs.existsSync(gz) ? gz : plain
        return fs.existsSync(file) ? readSnapshotFile(file).result : null
      }
      const a = load(body.a)
      const b = body.result || load(body.b)
      if (!a || !b) return json(req, res, 404, { error: 'Snapshot or current result not found' })
      return json(req, res, 200, { entries: compareSnapshots(a, b) })
    }

    // Browser mode does not delete real files.
    if (url.pathname === '/api/cleanup' && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body) return
      return json(req, res, 200, {
        ok: true,
        demo: true,
        message: `Cleanup list generated with ${(body.paths || []).length} items, estimated ${body.bytes || 0} bytes (no real deletion performed)`,
      })
    }

    // Exact content-hash dedupe (SHA-256, streaming file reads) restricted to scanned drives.
    if (url.pathname === '/api/hash-duplicates' && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body) return
      if (body.__parseError) return json(req, res, 400, { error: body.__parseError })
      const candidates = body.candidates || []
      const byHash = new Map()
      let hashed = 0, failed = 0
      const buf = Buffer.alloc(1024 * 1024)

      for (const g of candidates) {
        const inner = new Map()
        for (const p of g.files || []) {
          if (!isAuthorizedPath(p)) { failed++; continue }
          let fd
          try {
            const h = crypto.createHash('sha256')
            fd = fs.openSync(p, 'r')
            let n
            while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n))
            const hex = h.digest('hex')
            hashed++
            if (!inner.has(hex)) inner.set(hex, [])
            inner.get(hex).push(p)
          } catch (_) { failed++ }
          finally { if (fd !== undefined) { try { fs.closeSync(fd) } catch (_) {} } }
        }
        for (const [hex, files] of inner) {
          if (files.length >= 2) {
            if (!byHash.has(hex)) byHash.set(hex, { hash: hex, size: g.size, files: [] })
            byHash.get(hex).files.push(...files)
          }
        }
      }
      const groups = [...byHash.values()].sort((a, b) =>
        (b.size * Math.max(0, b.files.length - 1)) - (a.size * Math.max(0, a.files.length - 1)))
      return json(req, res, 200, { groups, hashed, failed })
    }

    return json(req, res, 404, { error: 'not found' })
  } catch (e) {
    return json(req, res, 500, { error: e.message || String(e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  const actual = typeof server.address() === 'object' && server.address() ? server.address().port : PORT
  console.log(`DiskScope scan server listening on http://127.0.0.1:${actual}`)
  console.log('Local API token loaded from user-local token file (not exposed via /api/health)')
})

module.exports = { server }
