// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// Shared policy / cleanup risk regression tests: node tests/policy.test.mjs
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'

const requireCjs = createRequire(import.meta.url)

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(os.tmpdir(), `diskscope-policy-${process.pid}.mjs`)
await build({
  stdin: {
    contents: `export { api, parseUncRoots, parseCloudRoots } from './src/api.ts'; export { categorize } from './src/types.ts'; export { generateHtmlReport, generateCsvReport, generateJsonReport, generateCleanupLogCsv, generateEfuReport } from './src/report.ts'; export { compileEverythingQuery } from './src/everything-query.ts'; export { collectAgingFiles, collectTempFiles, duplicateCleanupPaths } from './src/governance.ts'`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const M = await import(pathToFileURL(out).href)
rmSync(out, { force: true })

// C1: user profile children must be cleanable, system trees and profile roots protected.
const cases = [
  ['C:\\Users\\zheng\\AppData\\Local\\Temp\\TMP123\\file.tmp', 'safe'],
  ['C:\\Users\\zheng\\Downloads\\duplicate.docx', 'safe'],
  ['C:/Users/zheng/Desktop/report.pdf', 'safe'],
  ['C:\\Temp\\user\\a.txt', 'safe'],
  ['C:\\Users', 'protected'],
  ['C:\\Users\\zheng', 'protected'],
  ['C:\\Users\\zheng\\NTUSER.DAT', 'protected'],
  ['C:\\Windows\\System32\\config\\SAM', 'protected'],
  ['C:\\Temp\\..\\Windows\\win.ini', 'protected'],
  ['C:\\pagefile.sys', 'protected'],
  ['D:\\Program Files\\app.exe', 'protected'],
  ['\\\\server\\share\\file.txt', 'protected'],
  ['C:relative\\file.txt', 'protected'],
]
const risks = await M.api.checkRiskBatch(cases.map(([p]) => p))
for (let i = 0; i < cases.length; i++) {
  assert.equal(risks[i], cases[i][1], `risk mismatch for ${cases[i][0]}`)
}

// M8: category mapping must come from the single shared policy file.
const policy = JSON.parse(readFileSync(path.join(root, 'shared/policy.json'), 'utf8'))
for (const [category, exts] of Object.entries(policy.categoryExtensions)) {
  for (const ext of exts) assert.equal(M.categorize(ext), category, `category mismatch for .${ext}`)
}
assert.equal(M.categorize('.unknownxyz'), 'other')

// M4: HTML report must preserve negative deltas for shrunk/removed entries.
const result = {
  meta: { drive: 'C:', scannedAt: 0, durationMs: 1, fileCount: 1, dirCount: 1, totalBytes: 0, truncated: false, skipped: [] },
  root: { id: 'C:', name: 'C:', path: 'C:', type: 'dir', size: 0, total: 0, fileCount: 0, mtime: 0, category: 'other', children: [] },
  typeStats: [], topFiles: [], duplicateGroups: [],
}
const html = M.generateHtmlReport(result, [
  { path: 'C:\\a.txt', name: 'a.txt', kind: 'shrunk', delta: -2048, before: 4096, after: 2048 },
])
assert.ok(html.includes('-2.0 KB'), 'negative delta must keep its minus sign')

// CSV export must neutralize spreadsheet formula injection from filenames.
const csvResult = {
  ...result,
  root: {
    ...result.root,
    children: [{
      id: 'C:\\=HYPERLINK("http://evil")',
      name: '=HYPERLINK("http://evil")',
      path: 'C:\\=HYPERLINK("http://evil")',
      type: 'file', size: 12, total: 12, fileCount: 1, mtime: 0, category: 'other',
    }],
  },
}
const csv = M.generateCsvReport(csvResult)
assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`), 'CSV must prefix formula-like strings with an apostrophe')

// EFU export: Windows FILETIME epochs, quoted paths, embedded quote escaping, virtual nodes excluded.
const efuResult = {
  ...result,
  root: {
    ...result.root,
    children: [
      { id: 'C:\\a.txt', name: 'a.txt', path: 'C:\\a.txt', type: 'file', size: 42, total: 42, fileCount: 1, mtime: 1700000000000, atime: 1700000001000, category: 'other' },
      { id: 'C:\\__others__', name: 'Other', path: 'C:\\__others__', type: 'virtual', size: 0, total: 100, fileCount: 2, mtime: 0, category: 'other', children: [] },
      { id: 'C:\\say"hi.txt', name: 'say"hi.txt', path: 'C:\\say"hi.txt', type: 'file', size: 7, total: 7, fileCount: 1, mtime: 0, category: 'other' },
    ],
  },
}
const efuLines = M.generateEfuReport(efuResult).trimEnd().split('\n')
assert.equal(efuLines[0], 'Filename,Size,Date Modified,Date Created,Date Accessed,Attributes')
assert.equal(efuLines.length, 3, 'EFU must contain only real files')
assert.equal(efuLines[1], '"C:\\a.txt",42,133444736000000000,0,133444736010000000,')
assert.equal(efuLines[2], '"C:\\say""hi.txt",7,0,0,0,')

// Audit log CSV export preserves action, path, and formula escaping.
const logCsv = M.generateCleanupLogCsv([{
  id: 'batch-1', at: 1700000000000, action: 'cleanup', succeeded: 1, failed: 0,
  freedBytes: 12, toRecycleBin: true,
  items: [{ path: '=cmd|calc', ok: true, message: 'Moved to Recycle Bin' }],
}])
assert.ok(logCsv.includes(",cleanup,'=cmd|calc,yes,"), 'audit CSV must include action and escape formula-like paths')

// Malformed size values must not be silently truncated to a valid number.
const malformed = M.compileEverythingQuery('size:1.2.3mb')
assert.equal(malformed.test({ node: { name: 'a', path: 'C:\\a', total: 1024 * 1024, mtime: 0, children: [] }, lowerName: 'a', lowerPath: 'c:\\a' }), false)

// Node scan engine: virtual aggregation node uses the same type/path contract as Rust.
const { scanDrive } = requireCjs(path.join(root, 'server/scan-engine.cjs'))
const tmpDir = path.join(os.tmpdir(), `diskscope-policy-${process.pid}`)
mkdirSync(tmpDir, { recursive: true })
for (let i = 0; i < 25; i++) writeFileSync(path.join(tmpDir, `f${i}.bin`), 'x')
try {
  const scan = scanDrive(tmpDir, { maxDepth: 1, maxChildren: 20 })
  const virtual = (scan.root.children || []).find((c) => c.type === 'virtual')
  assert.ok(virtual, 'virtual node must be emitted when children are pruned')
  assert.equal(virtual.path, `${tmpDir.replace(/\\+$/, '')}\\__others__`)
  assert.equal(virtual.fileCount, 5)
} finally {
  rmSync(tmpDir, { recursive: true, force: true })
}

// Phase 3: data-source text parsing must accept only valid UNC shares and local cloud folders.
assert.deepEqual(
  M.parseUncRoots('//nas/media/\n\\\\server\\share\n\\\\server\\share\\sub\n\\\\bad?host\\share\nC:\\data'),
  ['\\\\nas\\media', '\\\\server\\share'],
)
assert.deepEqual(
  M.parseCloudRoots('C:\\Users\\zheng\\OneDrive\nD:/Dropbox/\nC:\\\nC:\\Users\\..\\OneDrive\n\\\\nas\\media\\OneDrive'),
  ['C:\\Users\\zheng\\OneDrive', 'D:\\Dropbox'],
)

// Phase 3: browser-mode risk check must also protect registered cloud folders and UNC paths.
globalThis.localStorage = {
  getItem: () => JSON.stringify({ cloudRoots: ['C:\\Users\\Alice\\OneDrive'], uncRoots: [] }),
}
const netRisks = await M.api.checkRiskBatch([
  '\\\\nas\\media\\movie.mkv',
  'C:\\Users\\Alice\\OneDrive\\docs\\a.docx',
  'C:\\Users\\Alice\\Documents\\a.docx',
])
assert.deepEqual(netRisks, ['protected', 'protected', 'safe'])
delete globalThis.localStorage

// Phase 2: JSON report and report templates.
const diff = [{ path: 'C:\\a.txt', name: 'a.txt', kind: 'added', delta: 2048, before: 0, after: 2048 }]
const json = JSON.parse(M.generateJsonReport(result, diff))
assert.equal(json.format, 'diskscope-report')
assert.deepEqual(json.diff, diff)
const compact = M.generateHtmlReport(result, diff, 'compact')
const diffOnly = M.generateHtmlReport(result, diff, 'diff')
assert.ok(compact.includes('+2.0 KB') && compact.includes('Top'))
assert.ok(diffOnly.includes('+2.0 KB') && !diffOnly.includes('typeDist'))
assert.ok(M.generateHtmlReport(result, undefined, 'diff').includes('Top'), 'diff template falls back to standard without a diff')

// Phase 2: aging analysis uses real atime and configurable temp extensions.
const now = Date.now()
const old = { id: 'C:\\old.dat', name: 'old.dat', path: 'C:\\old.dat', type: 'file', size: 2 * 1024 * 1024, total: 2 * 1024 * 1024, fileCount: 1, mtime: now - 10 * 86400000, atime: now - 400 * 86400000, category: 'other' }
const fresh = { id: 'C:\\fresh.dat', name: 'fresh.dat', path: 'C:\\fresh.dat', type: 'file', size: 3 * 1024 * 1024, total: 3 * 1024 * 1024, fileCount: 1, mtime: now - 400 * 86400000, atime: now - 86400000, category: 'other' }
const customTemp = { id: 'C:\\data\\x.zzcache', name: 'x.zzcache', path: 'C:\\data\\x.zzcache', type: 'file', size: 1024, total: 1024, fileCount: 1, mtime: now, atime: now, category: 'other' }
const phase2Root = { ...result.root, children: [old, fresh, customTemp] }
assert.deepEqual(M.collectAgingFiles(phase2Root, 180).map((x) => x.name), ['old.dat'])
assert.equal(M.collectTempFiles(phase2Root).length, 0)
assert.equal(M.collectTempFiles(phase2Root, { extensions: ['zzcache'] })[0].node.name, 'x.zzcache')

// Duplicate cleanup: Windows paths are case-insensitive, and a missing keeper must never delete the whole group.
const dupGroup = [{ hash: 'h1', size: 1024, files: ['C:\\Data\\A.bin', 'c:\\data\\a.bin', 'C:\\Data\\B.bin'] }]
assert.deepEqual(M.duplicateCleanupPaths(dupGroup, { h1: 'C:\\Data\\A.bin' }).paths, ['C:\\Data\\B.bin'])
assert.deepEqual(M.duplicateCleanupPaths(dupGroup, {}).paths, [])

console.log('✅ All shared policy assertions passed')
