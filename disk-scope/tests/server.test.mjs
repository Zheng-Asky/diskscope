// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// End-to-end HTTP checks for the local browser-mode scan service: node tests/server.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const requireCjs = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const TOKEN = 'a'.repeat(48)
let BASE = ''
const tmp = mkdtempSync(path.join(os.tmpdir(), 'diskscope-e2e-'))
const snapDir = path.join(tmp, 'snapshots')
const scanDir = path.join(tmp, 'scan')
mkdirSync(snapDir, { recursive: true })
mkdirSync(scanDir, { recursive: true })
writeFileSync(path.join(scanDir, 'dup.bin'), 'identical-content')
writeFileSync(path.join(scanDir, 'dup-copy.bin'), 'identical-content')

const child = spawn(process.execPath, [path.join(root, 'server/scan-server.cjs')], {
  env: {
    ...process.env,
    DISKSCOPE_PORT: '0',
    DISKSCOPE_TOKEN: TOKEN,
    DISKSCOPE_SNAPSHOT_DIR: snapDir,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})

async function waitReady() {
  const addr = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`scan server did not start: ${output}`)), 10000)
    child.stdout.on('data', (chunk) => {
      output += chunk.toString()
      const m = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    child.stderr.on('data', (chunk) => { output += chunk.toString() })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`scan server exited (${code}): ${output}`)) })
  })
  BASE = addr
}

async function api(p, opts = {}) {
  const res = await fetch(`${BASE}${p}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'X-DiskScope-Token': TOKEN,
      ...(opts.headers || {}),
    },
  })
  return { status: res.status, body: await res.json() }
}

try {
  await waitReady()
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json())
  assert.equal(health.ok, true)
  assert.equal(health.engine, 'node-walk')

  // Token is required for every endpoint except health.
  assert.equal((await fetch(`${BASE}/api/drives`)).status, 401)
  assert.equal((await fetch(`${BASE}/api/drives`, { headers: { 'X-DiskScope-Token': 'wrong' } })).status, 401)
  assert.equal((await api('/api/drives')).status, 200)

  // Disallowed origin must be rejected.
  const evilOrigin = await fetch(`${BASE}/api/drives`, {
    headers: { 'X-DiskScope-Token': TOKEN, Origin: 'http://evil.example' },
  })
  assert.equal(evilOrigin.status, 403)

  // Scan a small directory and inspect the virtual-node contract.
  const scan = await api('/api/scan', { method: 'POST', body: JSON.stringify({ drive: scanDir, maxChildren: 20 }) })
  assert.equal(scan.status, 200)
  assert.equal(scan.body.root.type, 'dir')
  assert.ok(scan.body.root.children.length >= 2)

  // Save / load / delete a snapshot.
  const saved = await api('/api/snapshots', { method: 'POST', body: JSON.stringify({ name: 'e2e', result: scan.body }) })
  assert.equal(saved.status, 200)
  assert.ok(requireCjs('node:fs').existsSync(path.join(snapDir, `${saved.body.id}.json.gz`)), 'snapshot must be gzip-compressed')
  const loaded = await api('/api/snapshots/load', { method: 'POST', body: JSON.stringify({ id: saved.body.id }) })
  assert.equal(loaded.status, 200)
  assert.equal(loaded.body.name, 'e2e')
  const emptyId = await api('/api/snapshots/load', { method: 'POST', body: JSON.stringify({ id: '!!' }) })
  assert.equal(emptyId.status, 400)
  const listed = await api('/api/snapshots')
  assert.ok(listed.body.snapshots.some((s) => s.id === saved.body.id))

  // Diff two results on the same drive, and reject cross-drive comparisons.
  const changed = structuredClone(scan.body)
  changed.root.children[0].total += 4096
  const diff = await api('/api/diff', { method: 'POST', body: JSON.stringify({ a: saved.body.id, result: changed }) })
  assert.equal(diff.status, 200)
  assert.ok(diff.body.entries.length > 0)
  const other = structuredClone(scan.body)
  other.meta.drive = 'D:'
  const cross = await api('/api/diff', { method: 'POST', body: JSON.stringify({ a: saved.body.id, result: other }) })
  assert.equal(cross.status, 500)
  assert.match(cross.body.error, /different drives/)

  // Exact content hashing under authorized scanned roots.
  const hash = await api('/api/hash-duplicates', {
    method: 'POST',
    body: JSON.stringify({ candidates: [{ hash: 'x', size: 17, files: [
      path.join(scanDir, 'dup.bin'), path.join(scanDir, 'dup-copy.bin'),
      'C:\\Windows\\System32\\config\\SAM',
    ] }] }),
  })
  assert.equal(hash.status, 200)
  assert.equal(hash.body.groups.length, 1)
  assert.equal(hash.body.groups[0].files.length, 2)
  assert.equal(hash.body.failed, 1)
  const uncHash = await api('/api/hash-duplicates', {
    method: 'POST',
    body: JSON.stringify({ candidates: [{ hash: 'unc', size: 17, files: ['\\\\127.0.0.1\\C$\\Windows\\win.ini'] }] }),
  })
  assert.equal(uncHash.status, 200)
  assert.equal(uncHash.body.groups.length, 0, 'UNC paths must never be authorized for hash reads')
  assert.equal(uncHash.body.failed, 1)

  // Demo cleanup endpoint never deletes real files.
  const demo = await api('/api/cleanup', { method: 'POST', body: JSON.stringify({ paths: [path.join(scanDir, 'dup.bin')], bytes: 17 }) })
  assert.equal(demo.status, 200)
  assert.equal(demo.body.demo, true)
  assert.ok(requireCjs('node:fs').existsSync(path.join(scanDir, 'dup.bin')))

  const deleted = await api('/api/snapshots/delete', { method: 'POST', body: JSON.stringify({ id: saved.body.id }) })
  assert.equal(deleted.body.deleted, true)

  // A second instance with a registered cloud folder must expose it as a read-only source.
  const cloudChild = spawn(process.execPath, [path.join(root, 'server/scan-server.cjs')], {
    env: {
      ...process.env,
      DISKSCOPE_PORT: '0',
      DISKSCOPE_TOKEN: TOKEN,
      DISKSCOPE_SNAPSHOT_DIR: snapDir,
      DISKSCOPE_CLOUD_ROOTS: scanDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    let cloudBase = ''
    await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error(`cloud scan server did not start: ${output}`)), 10000)
      cloudChild.stdout.on('data', (chunk) => {
        output += chunk.toString()
        const m = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)
        if (m) { clearTimeout(timer); cloudBase = m[1]; resolve() }
      })
      cloudChild.stderr.on('data', (chunk) => { output += chunk.toString() })
      cloudChild.on('exit', (code) => { clearTimeout(timer); reject(new Error(`cloud scan server exited (${code}): ${output}`)) })
    })
    const cloudReq = (p, opts = {}) => fetch(`${cloudBase}${p}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', 'X-DiskScope-Token': TOKEN, ...(opts.headers || {}) },
    }).then((r) => r.json())
    const drives = await cloudReq('/api/drives')
    assert.ok(drives.drives.some((d) => d.kind === 'cloud' && d.name.toLowerCase() === scanDir.toLowerCase()))
    const cloudScan = await cloudReq('/api/scan', {
      method: 'POST',
      body: JSON.stringify({ drive: scanDir }),
    })
    assert.ok(cloudScan.meta && cloudScan.meta.fileCount >= 2, 'cloud folder must still be scannable')
    const cloudHash = await cloudReq('/api/hash-duplicates', {
      method: 'POST',
      body: JSON.stringify({ candidates: [{ hash: 'x', size: 17, files: [path.join(scanDir, 'dup.bin'), path.join(scanDir, 'dup-copy.bin')] }] }),
    })
    assert.equal(cloudHash.groups.length, 0, 'cloud folder must be blocked from hash reads')
    assert.equal(cloudHash.failed, 2)
  } finally {
    cloudChild.kill()
  }

  console.log('✅ All local scan service assertions passed')
} finally {
  child.kill()
  rmSync(tmp, { recursive: true, force: true })
}
