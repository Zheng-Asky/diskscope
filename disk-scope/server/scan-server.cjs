// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// DiskScope 本地扫描服务（原型）
// 浏览器开发模式：Vite 把 /api 代理到这里；Electron 模式：主进程内嵌同一服务。
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { listDrives, scanDrive } = require('./scan-engine.cjs')

const PORT = Number(process.env.DISKSCOPE_PORT || 5188)
const SNAPSHOT_DIR = path.join(__dirname, 'snapshots')

function ensureSnapshotDir() {
  if (!fs.existsSync(SNAPSHOT_DIR)) fs.mkdirSync(SNAPSHOT_DIR, { recursive: true })
}

function json(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  })
  res.end(JSON.stringify(data))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = ''
    req.on('data', (c) => { buf += c; if (buf.length > 2e6) req.destroy() })
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

function compareSnapshots(a, b) {
  const map = new Map()
  const walk = (n) => {
    if (!n) return
    map.set(n.path, n.total)
    if (n.children) for (const c of n.children) walk(c)
  }
  walk(a.root); walk(b.root)
  const entries = []
  const keys = new Set([...map.keys()])
  const mapB = new Map()
  const walkB = (n) => {
    if (!n) return
    mapB.set(n.path, n.total)
    if (n.children) for (const c of n.children) walkB(c)
  }
  walkB(b.root)
  for (const p of keys) {
    const before = map.get(p) ?? 0
    const after = mapB.get(p) ?? 0
    const delta = after - before
    if (delta === 0) continue
    let kind = 'grown'
    if (before === 0) kind = 'added'
    else if (after === 0) kind = 'removed'
    else if (delta < 0) kind = 'shrunk'
    entries.push({ path: p, name: p.split('\\').pop() || p, kind, delta, before, after })
  }
  // 总量层面变化：扫描树可能被裁剪，meta 的 totalBytes 仍反映真实占用变化
  const mb = a.meta?.totalBytes || 0, ma = b.meta?.totalBytes || 0
  const totalDelta = ma - mb
  if (totalDelta !== 0 && !entries.some((e) => e.path === (a.meta?.drive || '') && e.name === '总占用')) {
    entries.push({
      path: a.meta?.drive || '总占用', name: '总占用',
      kind: totalDelta > 0 ? 'grown' : 'shrunk',
      delta: totalDelta, before: mb, after: ma,
    })
  }
  return entries.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 300)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (req.method === 'OPTIONS') return json(res, 200, {})

  try {
    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, version: '0.1.0', engine: 'node-walk' })
    }

    if (url.pathname === '/api/drives') {
      return json(res, 200, { drives: listDrives() })
    }

    if (url.pathname === '/api/scan' && req.method === 'POST') {
      const body = await readBody(req)
      const drive = body.drive
      if (!drive) return json(res, 400, { error: '缺少 drive 参数' })
      const result = scanDrive(drive, {
        maxDepth: body.maxDepth,
        maxFiles: body.maxFiles,
        maxChildren: body.maxChildren,
      })
      return json(res, 200, result)
    }

    if (url.pathname === '/api/snapshots' && req.method === 'GET') {
      ensureSnapshotDir()
      const files = fs.readdirSync(SNAPSHOT_DIR).filter((f) => f.endsWith('.json'))
      const items = files.map((f) => {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, f), 'utf8'))
          return { id: data.id || f.replace(/\.json$/, ''), name: data.name, createdAt: data.createdAt, drive: data.result?.meta?.drive, result: data.result }
        } catch (_) { return null }
      }).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt)
      return json(res, 200, { snapshots: items })
    }

    if (url.pathname === '/api/snapshots' && req.method === 'POST') {
      ensureSnapshotDir()
      const body = await readBody(req)
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const payload = {
        id,
        name: body.name || `快照 ${new Date().toLocaleString('zh-CN')}`,
        createdAt: Date.now(),
        result: body.result,
      }
      fs.writeFileSync(path.join(SNAPSHOT_DIR, `${id}.json`), JSON.stringify(payload))
      return json(res, 200, { ok: true, id })
    }

    if (url.pathname === '/api/snapshots/load' && req.method === 'POST') {
      const body = await readBody(req)
      const file = path.join(SNAPSHOT_DIR, `${String(body.id || '').replace(/[^\w-]/g, '')}.json`)
      if (!fs.existsSync(file)) return json(res, 404, { error: '快照不存在' })
      return json(res, 200, JSON.parse(fs.readFileSync(file, 'utf8')))
    }

    if (url.pathname === '/api/snapshots/delete' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '').replace(/[^\w-]/g, '')
      if (!id) return json(res, 400, { error: '无效快照 ID' })
      const file = path.join(SNAPSHOT_DIR, `${id}.json`)
      if (!fs.existsSync(file)) return json(res, 200, { ok: true, deleted: false })
      fs.unlinkSync(file)
      return json(res, 200, { ok: true, deleted: true })
    }

    if (url.pathname === '/api/diff' && req.method === 'POST') {
      ensureSnapshotDir()
      const body = await readBody(req)
      const load = (id) => {
        const file = path.join(SNAPSHOT_DIR, `${String(id || '').replace(/[^\w-]/g, '')}.json`)
        return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).result : null
      }
      const a = load(body.a)
      const b = body.result || load(body.b)
      if (!a || !b) return json(res, 404, { error: '快照或当前结果不存在' })
      return json(res, 200, { entries: compareSnapshots(a, b) })
    }

    // 删除动作：原型阶段仅演示，不真正删除文件
    if (url.pathname === '/api/cleanup' && req.method === 'POST') {
      const body = await readBody(req)
      return json(res, 200, {
        ok: true,
        demo: true,
        message: `原型演示：已生成清理清单，共 ${(body.paths || []).length} 项，预计释放 ${body.bytes || 0} 字节（未执行真实删除）`,
      })
    }

    // 内容哈希精确去重（SHA-256，流式读文件）
    if (url.pathname === '/api/hash-duplicates' && req.method === 'POST') {
      const body = await readBody(req)
      const candidates = body.candidates || []
      const byHash = new Map()
      let hashed = 0, failed = 0

      for (const g of candidates) {
        const inner = new Map()
        for (const p of g.files || []) {
          try {
            const h = crypto.createHash('sha256')
            const fd = fs.openSync(p, 'r')
            const buf = Buffer.alloc(1024 * 1024)
            let n
            while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n))
            fs.closeSync(fd)
            const hex = h.digest('hex')
            hashed++
            if (!inner.has(hex)) inner.set(hex, [])
            inner.get(hex).push(p)
          } catch (_) { failed++ }
        }
        for (const [hex, files] of inner) {
          if (files.length >= 2) {
            if (!byHash.has(hex)) byHash.set(hex, { hash: hex, size: g.size, files: [] })
            byHash.get(hex).files.push(...files)
          }
        }
      }
      const groups = [...byHash.values()].sort((a, b) =>
        (b.size * (b.files.length - 1)) - (a.size * (a.files.length - 1)))
      return json(res, 200, { groups, hashed, failed })
    }

    return json(res, 404, { error: 'not found' })
  } catch (e) {
    return json(res, 500, { error: e.message || String(e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`DiskScope scan server listening on http://127.0.0.1:${PORT}`)
})

module.exports = { server }
