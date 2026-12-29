// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// Repeatable verification harness for UNC share and cloud-sync data sources.
// Usage: node tests/datasource-verify.mjs
// Live UNC scan (opt-in, requires network access):
//   DISKSCOPE_VERIFY_UNC=1 DISKSCOPE_UNC_TARGET='\\127.0.0.1\C$' node tests/datasource-verify.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root = path.resolve(import.meta.dirname, '..')
const repo = path.resolve(root, '..')
const cargoBin = path.join(os.homedir(), '.cargo', 'bin')
const env = { ...process.env, PATH: `${cargoBin}${path.delimiter}${process.env.PATH || ''}` }
const results = []

async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail: detail || '' })
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`)
  } catch (e) {
    results.push({ name, ok: false, detail: e.message })
    console.error(`  [FAIL] ${name} — ${e.message}`)
  }
}

function run(cmd, args, opts = {}) {
  let r = spawnSync(cmd, args, {
    cwd: root, env, encoding: 'utf8', shell: true, timeout: 180000,
    maxBuffer: 10 * 1024 * 1024, ...opts,
  })
  // Windows may briefly keep the test executable locked after a previous cargo invocation.
  if (r.status !== 0 && (r.stderr || '').includes('LNK1104')) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    r = spawnSync(cmd, args, {
      cwd: root, env, encoding: 'utf8', shell: true, timeout: 180000,
      maxBuffer: 10 * 1024 * 1024, ...opts,
    })
  }
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}): ${(r.stderr || r.stdout || r.error?.message || '').slice(-600)}`)
  return `${r.stdout || ''}${r.stderr || ''}`
}

console.log('=== DiskScope UNC & Cloud Data Source Verification ===')

// 1. Read-only discovery of local cloud-sync folders (no file listing or modification).
await check('cloud folder discovery (read-only)', () => {
  const candidates = ['OneDrive', 'Dropbox', 'Google Drive', 'iCloudDrive', 'Nutstore', 'Nextcloud']
  const found = candidates
    .map((name) => path.join(os.homedir(), name))
    .filter((p) => existsSync(p))
  return found.length ? found.join(', ') : 'none installed'
})

// 2. Read-only local SMB share inventory (net share does not connect to any share).
await check('local SMB share inventory (read-only)', () => {
  const out = execFileSync('net', ['share'], { encoding: 'utf8', windowsHide: true })
  const shares = out.split(/\r?\n/).slice(2)
    .map((line) => line.trim().split(/\s{2,}/)[0])
    .filter((name) => name && /^[A-Za-z0-9_.$]+$/.test(name))
  assert.ok(shares.length > 0, 'net share returned no shares')
  return shares.map((s) => `\\\\127.0.0.1\\${s}`).join(', ')
})

// 3. Rust contract tests: normalization, validation, enumeration, read-only cleanup & hash.
await check('Rust UNC/cloud contract tests', () => {
  const out = run('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--',
    'test_registered_network_and_cloud_sources',
    'test_network_and_cloud_sources_are_read_only',
    'test_network_and_cloud_drive_validation',
    'test_network_and_cloud_root_normalization',
    'test_parse_records_parallel_matches_serial',
    'test_parse_storage_device_descriptor',
    'test_owner_account_formatting_and_empty_resolution'])
  const m = out.match(/(\d+) passed; (\d+) failed/)
  assert.ok(m && Number(m[2]) === 0 && Number(m[1]) >= 7, out.slice(-400))
  return `${m[1]} passed`
})

if (process.env.DISKSCOPE_VERIFY_SMART === '1') {
  await check('live disk health / SMART query (read-only)', () => {
    const out = run('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib',
      'test_real_disk_health_query', '--', '--ignored', '--nocapture'])
    assert.ok(out.includes('bus=NVMe') || out.includes('bus=SATA') || out.includes('bus=SCSI'), out.slice(-600))
    return out.split(/\r?\n/).filter((l) => l.includes('=> status=')).map((l) => l.trim()).join(' | ')
  })
}

if (process.env.DISKSCOPE_VERIFY_OWNER === '1') {
  await check('live file owner resolution (read-only)', () => {
    const out = run('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib',
      'test_real_owner_resolution', '--', '--ignored', '--nocapture'])
    assert.ok(out.includes('=> {'), out.slice(-500))
    return out.split(/\r?\n/).find((l) => l.includes('=> {'))?.trim() || ''
  })
}

// 4. TypeScript parsing & browser-mode risk checks + Node service E2E (including cloud read-only).
await check('frontend & Node service E2E', () => {
  const out = run('npm', ['test'])
  assert.ok(out.includes('All 99 search assertions passed'))
  assert.ok(out.includes('All shared policy assertions passed'))
  assert.ok(out.includes('All local scan service assertions passed'))
  return '99 search + policy/risk + HTTP E2E'
})

// 5. Production executable (Rust strings) and built frontend bundle (i18n tokens).
await check('production exe & frontend bundle', () => {
  const exe = path.join(repo, 'DiskScope.exe')
  assert.ok(existsSync(exe), 'DiskScope.exe missing')
  const bytes = readFileSync(exe)
  const text = bytes.toString('latin1')
  for (const token of ['uncRoots', 'cloudRoots', 'UNC share is not registered in Settings']) {
    assert.ok(text.includes(token), `missing token in exe: ${token}`)
  }
  const assets = path.join(root, 'dist', 'assets')
  const js = readdirSync(assets).filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(path.join(assets, f), 'utf8')).join('\n')
  for (const token of ['side.kindNet', 'side.kindCloud', 'side.readOnly', 'settings.uncRoots', 'settings.cloudRoots']) {
    assert.ok(js.includes(token), `missing token in dist bundle: ${token}`)
  }
  return `${(bytes.length / 1024 / 1024).toFixed(2)} MiB exe + ${js.length} chars bundle`
})

// 6. Optional live cloud-folder scan (read-only; never deletes or lists personal file contents).
if (process.env.DISKSCOPE_VERIFY_CLOUD === '1') {
  const target = process.env.DISKSCOPE_CLOUD_TARGET || path.join(os.homedir(), 'OneDrive')
  await check('live cloud folder scan (read-only)', async () => {
    assert.ok(existsSync(target), `cloud folder does not exist: ${target}`)
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'diskscope-cloud-'))
    const token = 'c'.repeat(48)
    const child = spawn(process.execPath, [path.join(root, 'server/scan-server.cjs')], {
      env: {
        ...env,
        DISKSCOPE_PORT: '0',
        DISKSCOPE_TOKEN: token,
        DISKSCOPE_SNAPSHOT_DIR: tmp,
        DISKSCOPE_CLOUD_ROOTS: target,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const base = await new Promise((resolve, reject) => {
        let out = ''
        const timer = setTimeout(() => reject(new Error(`server start timeout: ${out}`)), 10000)
        child.stdout.on('data', (c) => {
          out += c.toString()
          const m = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)
          if (m) { clearTimeout(timer); resolve(m[1]) }
        })
        child.stderr.on('data', (c) => { out += c.toString() })
        child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}`)) })
      })
      const headers = { 'Content-Type': 'application/json', 'X-DiskScope-Token': token }
      const drives = await fetch(`${base}/api/drives`, { headers }).then((r) => r.json())
      const cloud = drives.drives.find((d) => d.kind === 'cloud' && d.name.toLowerCase() === target.toLowerCase())
      assert.ok(cloud, 'cloud folder not enumerated')
      assert.equal(cloud.label, 'OneDrive')
      const scan = await fetch(`${base}/api/scan`, {
        method: 'POST', headers,
        body: JSON.stringify({ drive: target, maxDepth: 4, maxFiles: 20000 }),
      }).then((r) => r.json())
      assert.ok(scan.meta && typeof scan.meta.fileCount === 'number', 'cloud scan failed')
      const hash = await fetch(`${base}/api/hash-duplicates`, {
        method: 'POST', headers,
        body: JSON.stringify({ candidates: [{ hash: 'cloud', size: 1, files: [path.join(target, 'any.bin')] }] }),
      }).then((r) => r.json())
      assert.equal(hash.groups.length, 0, 'cloud hash reads must remain blocked')
      return `${cloud.label}: ${scan.meta.fileCount} files scanned, hash blocked`
    } finally {
      child.kill()
      rmSync(tmp, { recursive: true, force: true })
    }
  })
}

// 7. Optional live UNC scan (opt-in because it requires network access).
if (process.env.DISKSCOPE_VERIFY_UNC === '1') {
  const target = process.env.DISKSCOPE_UNC_TARGET
  await check('live UNC scan (opt-in)', () => {
    assert.ok(target && target.startsWith('\\\\'), 'DISKSCOPE_UNC_TARGET must be a \\\\server\\share path')
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'diskscope-unc-'))
    const token = 'b'.repeat(48)
    const child = spawn(process.execPath, [path.join(root, 'server/scan-server.cjs')], {
      env: {
        ...env,
        DISKSCOPE_PORT: '0',
        DISKSCOPE_TOKEN: token,
        DISKSCOPE_SNAPSHOT_DIR: tmp,
        DISKSCOPE_UNC_ROOTS: target,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const base = new Promise((resolve, reject) => {
        let out = ''
        const timer = setTimeout(() => reject(new Error(`server start timeout: ${out}`)), 10000)
        child.stdout.on('data', (c) => {
          out += c.toString()
          const m = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)
          if (m) { clearTimeout(timer); resolve(m[1]) }
        })
        child.stderr.on('data', (c) => { out += c.toString() })
        child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}`)) })
      })
      return base.then(async (url) => {
        const headers = { 'Content-Type': 'application/json', 'X-DiskScope-Token': token }
        const drives = await fetch(`${url}/api/drives`, { headers }).then((r) => r.json())
        assert.ok(drives.drives.some((d) => d.kind === 'unc'), 'UNC share not listed')
        const scan = await fetch(`${url}/api/scan`, {
          method: 'POST', headers, body: JSON.stringify({ drive: target, maxDepth: 2, maxFiles: 5000 }),
        }).then((r) => r.json())
        assert.equal(scan.meta.drive, target)
        const hash = await fetch(`${url}/api/hash-duplicates`, {
          method: 'POST', headers,
          body: JSON.stringify({ candidates: [{ hash: 'unc', size: 1, files: [path.join(target, 'any.bin')] }] }),
        }).then((r) => r.json())
        assert.equal(hash.groups.length, 0, 'UNC hash reads must remain blocked')
        return `${target}: ${scan.meta.fileCount} files, hash blocked`
      })
    } finally {
      child.kill()
      rmSync(tmp, { recursive: true, force: true })
    }
  })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`)
if (failed.length) process.exit(1)
