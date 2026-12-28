// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// Shared policy / cleanup risk regression tests: node tests/policy.test.mjs
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { readFileSync, rmSync } from 'node:fs'
import os from 'node:os'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(os.tmpdir(), `diskscope-policy-${process.pid}.mjs`)
await build({
  stdin: {
    contents: `export { api } from './src/api.ts'; export { categorize } from './src/types.ts'; export { generateHtmlReport } from './src/report.ts'`,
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
console.log('✅ All shared policy assertions passed')
