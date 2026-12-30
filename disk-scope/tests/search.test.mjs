// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// DiskScope search regression tests: node tests/search.test.mjs
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { rmSync } from 'node:fs'
import os from 'node:os'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(os.tmpdir(), `diskscope-search-${process.pid}.mjs`)
await build({
  entryPoints: [path.join(root, 'src/search.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const S = await import(pathToFileURL(out).href)
rmSync(out, { force: true })

const MB = 1024 * 1024
const DAY = 86400000
const now = Date.now()
// Keep the "recent" sample within both the last 2 hours and the current local day,
// even when the test runs just after midnight.
const todayStart = new Date()
todayStart.setHours(0, 0, 0, 0)
const recentToday = Math.max(now - 30 * 60000, todayStart.getTime())
const n = (name, path, size, mtime = now - DAY, type = 'file', category = 'other', children) => ({
  id: path, name, path, type, size: type === 'file' ? size : 0, total: size,
  fileCount: type === 'file' ? 1 : 0, mtime, category, children,
})
const d = (name, path, children, mtime = now - DAY) => ({
  ...n(name, path, 0, mtime, 'dir', 'other', children),
  total: children.reduce((s, x) => s + x.total, 0),
  fileCount: children.reduce((s, x) => s + x.fileCount, 0),
})
const rootNode = d('C:', 'c:', [
  d('Windows', 'c:\\Windows', [
    n('notepad.exe', 'c:\\Windows\\notepad.exe', 100 * 1024, now - 3 * DAY, 'file', 'system'),
    n('shell32.dll', 'c:\\Windows\\shell32.dll', 12 * MB, now - 100 * DAY, 'file', 'system'),
  ], now - 40 * DAY),
  d('Users', 'c:\\Users', [
    d('Alice', 'c:\\Users\\Alice', [
      n('report.docx', 'c:\\Users\\Alice\\report.docx', 2 * MB, recentToday, 'file', 'document'),
      n('Report-2026.docx', 'c:\\Users\\Alice\\Report-2026.docx', 3 * MB, now - 2 * DAY, 'file', 'document'),
      n('IMG_0001.png', 'c:\\Users\\Alice\\IMG_0001.png', 5 * MB, now - 5 * DAY, 'file', 'image'),
      n('IMG_0001.png.bak', 'c:\\Users\\Alice\\IMG_0001.png.bak', 4 * MB, now - 6 * DAY, 'file', 'other'),
      n('README', 'c:\\Users\\Alice\\README', 512, now - 14 * DAY, 'file', 'other'),
      n('.gitignore', 'c:\\Users\\Alice\\.gitignore', 128, now - 14 * DAY, 'file', 'other'),
      n('empty.log', 'c:\\Users\\Alice\\empty.log', 0, now - DAY, 'file', 'system'),
      d('EmptyDir', 'c:\\Users\\Alice\\EmptyDir', []),
      d('Program Files', 'c:\\Users\\Alice\\Program Files', [
        n('app.exe', 'c:\\Users\\Alice\\Program Files\\app.exe', 10 * MB, now - DAY, 'file', 'system'),
      ]),
    ]),
  ]),
  n('pagefile.sys', 'c:\\pagefile.sys', 25 * MB, now - 10 * DAY, 'file', 'system'),
], now)
const index = S.buildIndex(rootNode)
const c = (text, extra = {}) => ({ ...S.EMPTY_CRITERIA, text, ...extra })
const names = (q, extra) => S.searchIndex(index, c(q, extra)).map((h) => h.node.name).sort()

let passed = 0
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, `${label}: expected ${JSON.stringify(expected)}, actual ${JSON.stringify(actual)}`)
  passed++
}

// === Basics & Boolean logic ===
check('Default matches filename only; no false hit on parent folder', names('Alice'), ['Alice'])
check('Space = AND', names('report 2026'), ['Report-2026.docx'])
check('| = OR', names('notepad.exe | pagefile.sys'), ['notepad.exe', 'pagefile.sys'])
check('! = NOT', names('*.docx !2026'), ['report.docx'])
check('< > grouping', names('<report | IMG> !bak'), ['IMG_0001.png', 'Report-2026.docx', 'report.docx'])
check('Quoted phrase', names('"Program Files"'), ['Program Files'])
check('Drive scope', names('d:'), [])
check('Drive scope c:', names('c: *.exe'), ['app.exe', 'notepad.exe'])
check('!. no extension (including folders)', names('!.'),
  ['.gitignore', 'Alice', 'EmptyDir', 'Program Files', 'README', 'Users', 'Windows'])
check('file:!. files without extension only', names('file:!.'), ['.gitignore', 'README'])
check('Case-sensitive case:', names('case:report'), ['report.docx'])
check('Case-insensitive by default', names('REPORT'), ['Report-2026.docx', 'report.docx'])

// === Wildcard semantics (Everything matches whole filename by default with wildcards) ===
check('*.png does not match .png.bak', names('*.png'), ['IMG_0001.png'])
check('*.png.bak exact suffix', names('*.png.bak'), ['IMG_0001.png.bak'])
check('nowfn: disables whole-filename matching', names('nowfn:*.png'), ['IMG_0001.png', 'IMG_0001.png.bak'])
check('? single character', names('IMG_????.png'), ['IMG_0001.png'])
check('** crosses directories', names('path:c:**\\app.exe'), ['app.exe'])
check('* does not cross directories', names('path:c:*\\app.exe'), ['app.exe'])

// === Path and folder scoping ===
check('path: matches path', names('path:Alice\\EmptyDir'), ['EmptyDir'])
check('Trailing \\ folder scope (absolute)', names('c:\\Users\\Alice\\Program Files\\'),
  ['Program Files', 'app.exe'])
check('Trailing \\ folder scope (relative segment)', names('documents\\'), [])
check('Trailing \\ folder scope Alice\\', names('Alice\\'),
  ['.gitignore', 'Alice', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'app.exe', 'empty.log', 'report.docx'])
check('parent: direct parent folder', names('parent:c:\\Users\\Alice'),
  ['.gitignore', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'empty.log', 'report.docx'])
check('infolder: includes subdirectories', names('infolder:c:\\Users\\Alice'),
  ['.gitignore', 'Alice', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'app.exe', 'empty.log', 'report.docx'])
check('nosubfolders: direct children only', names('nosubfolders:c:\\Users\\Alice'),
  ['.gitignore', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'empty.log', 'report.docx'])

// === Size functions (official function:value = exact equality) ===
check('size:>10mb', names('size:>10mb'),
  ['Alice', 'Users', 'Windows', 'pagefile.sys', 'shell32.dll'])
check('size:10mb exact equality', names('size:10mb'), ['Program Files', 'app.exe'])
check('size:>=10mb', names('size:>=10mb'),
  ['Alice', 'Program Files', 'Users', 'Windows', 'app.exe', 'pagefile.sys', 'shell32.dll'])
check('size: range', names('size:1mb..6mb'), ['IMG_0001.png', 'IMG_0001.png.bak', 'Report-2026.docx', 'report.docx'])
check('size: byte range', names('size:100..600 file:'), ['.gitignore', 'README'])
check('parent: quoted path', names('parent:"c:\\Users\\Alice\\Program Files"'), ['app.exe'])
check('size:empty file: zero-byte files', names('size:empty file:'), ['empty.log'])
check('size:empty includes empty folders', names('size:empty'), ['EmptyDir', 'empty.log'])
check('size:large constant (files only)', names('size:large file:'),
  ['IMG_0001.png', 'IMG_0001.png.bak', 'Report-2026.docx', 'app.exe', 'report.docx', 'shell32.dll'])
check('size:!=10mb', names('size:!=10mb').includes('app.exe'), false)
check('size: open lower bound', names('size:10mb..'), names('size:>=10mb'))
check('size: open upper bound', names('size:..1mb'), ['.gitignore', 'EmptyDir', 'README', 'empty.log', 'notepad.exe'])

// === Date functions ===
check('dm:today', names('dm:today').length > 0, true)
check('dm:7days last 7 days', names('dm:7days').includes('IMG_0001.png'), true)
check('dm:7days excludes 14-day-old items', names('dm:7days').includes('README'), false)
check('dm:>30days older than 30 days', names('dm:>30days'), ['Windows', 'shell32.dll'])
check('dm:2hours last 2 hours', names('dm:2hours'), ['report.docx'])
check('dm: date range', names('dm:2020-01-01..2020-01-02'), [])

// === Extension / type / other functions ===
check('ext: multiple extensions', names('ext:png;docx'), ['IMG_0001.png', 'Report-2026.docx', 'report.docx'])
check('ext: does not match folders', names('ext:exe'), ['app.exe', 'notepad.exe'])
check('exe: macro matches only executables', names('exe:'), ['app.exe', 'notepad.exe'])
check('startwith:', names('startwith:IMG'), ['IMG_0001.png', 'IMG_0001.png.bak'])
check('endwith:', names('endwith:.bak'), ['IMG_0001.png.bak'])
check('len:>10', names('len:>10').includes('IMG_0001.png.bak'), true)
check('empty: empty folders', names('empty:'), ['EmptyDir'])
check('file: files only', names('file: *.exe'), ['app.exe', 'notepad.exe'])
check('folder: folders only', names('folder: doc'), [])
check('count: limits result count', S.searchIndex(index, c('', { filesOnly: true }), 500).length > 3 &&
  S.searchIndex(index, c('count:3', { filesOnly: true }), 500).length === 3, true)
check('count: uses the smallest limit in an AND chain',
  S.searchIndex(index, c('count:5 count:2', { filesOnly: true }), 500).length, 2)
check('count: inside an OR branch does not cap the result',
  S.searchIndexDetailed(index, c('count:1 | *.png'), 500).totalMatches > 3, true)
check('startwith: respects searchPath', names('startwith:c:\\users\\alice\\report', { searchPath: true }),
  ['Report-2026.docx', 'report.docx'])
check('ww: whole word (hyphen treated as word boundary)', names('ww:report'), ['Report-2026.docx', 'report.docx'])

// === Calendar periods, relative ranges, depth, childcount, ext exclusions ===
check('thismonth includes recent file', names('dm:thismonth').includes('report.docx'), true)
check('thismonth excludes 100-day-old file', names('dm:thismonth').includes('shell32.dll'), false)
check('thisyear includes 100-day-old file', names('dm:thisyear').includes('shell32.dll'), true)
check('lastweek excludes 14-day-old file', names('dm:lastweek').includes('README'), false)
check('dm:2days..7days relative range', names('dm:2days..7days').includes('IMG_0001.png'), true)
check('dm:2days..7days excludes 1-hour file', names('dm:2days..7days').includes('report.docx'), false)
check('depth:1 top-level entries', names('depth:1'), ['Users', 'Windows', 'pagefile.sys'])
check('depth:3 files inside Alice', names('depth:3 file:').includes('report.docx'), true)
check('childcount:>0 only non-empty folders', names('childcount:>0').every((x) =>
  ['Windows', 'Users', 'Alice', 'Program Files'].includes(x)), true)
check('ext:!png excludes png files', names('ext:!png').includes('IMG_0001.png'), false)
check('ext:!png keeps other files', names('ext:!png').includes('report.docx'), true)
check('ext:docx;!png combined include/exclude', names('ext:docx;!png'), ['Report-2026.docx', 'report.docx'])
check('literal fast path agrees with regex semantics', names('report'), ['Report-2026.docx', 'report.docx'])
check('case: literal fast path is case-sensitive', names('case:report'), ['report.docx'])

// === Global sort & subtree scope ===
const byName = S.searchIndexDetailed(index, c('size:>=0'), 500, { sort: 'name' })
check('Global name sort ranks across the whole index', byName.hits[0].node.name, '.gitignore')
const byMtime = S.searchIndexDetailed(index, c('size:>1mb'), 500, { sort: 'mtime' })
check('Global mtime sort puts newest first', byMtime.hits[0].node.name, 'report.docx')
const scoped = S.searchIndexDetailed(index, c('*.exe'), 500, { scopePath: 'c:\\Users\\Alice' })
check('scopePath restricts matches to subtree', scoped.hits.map((h) => h.node.name), ['app.exe'])
check('scopePath exact match count', scoped.totalMatches, 1)

// === Form filters & syntax errors ===
check('Form searchPath affects plain text only', names('report', { searchPath: true }).includes('report.docx'), true)
check('Form searchPath matches path segments', names('Alice', { searchPath: true }).length, 11)
check('nopath: overrides form searchPath', names('nopath:Alice', { searchPath: true }), ['Alice'])
check('Form files only', names('', { filesOnly: true }).includes('EmptyDir'), false)
check('Form size and category AND', names('', { minSize: 5 * MB, category: 'image' }), ['IMG_0001.png'])
check('Syntax error returns error instead of silent literal match', (() => {
  const r = S.searchIndexDetailed(index, c('regex:['))
  return { error: !!r.error, hits: r.hits.length }
})(), { error: true, hits: 0 })
check('Invalid brackets report an error', S.checkQuerySyntax('<abc') !== null, true)
check('Valid syntax reports no error', S.checkQuerySyntax('<*.png | *.jpg>') === null, true)
check('Single-node match agrees with index', S.matchNode(rootNode.children[1].children[0].children[0], c('report.docx')), true)
check('parseSize rejects malformed numbers', [S.parseSize('1.2.3'), S.parseSize('.5mb'), S.parseSize('abc')], [0, 0, 0])
check('parseSize accepts valid decimals', S.parseSize('1.5mb'), Math.round(1.5 * MB))
check('Overly long regex reports syntax error', S.checkQuerySyntax('regex:' + 'a'.repeat(600)) !== null, true)
check('Too many wildcards reports syntax error', S.checkQuerySyntax('*a'.repeat(40)) !== null, true)
check('Collapsed consecutive wildcards remain valid', S.checkQuerySyntax('***report***') === null, true)
check('Relative duration query compiles', S.checkQuerySyntax('dm:2hours') === null, true)
check('Prototype property names do not break query compilation',
  ['size:constructor', 'dm:toString', 'type:__proto__', 'constructor:foo'].map((q) => S.checkQuerySyntax(q)),
  [null, null, null, null])
check('Prototype property names match nothing',
  ['size:constructor', 'dm:toString', 'type:__proto__'].map((q) => S.searchIndex(index, c(q)).length),
  [0, 0, 0])
check('Virtual aggregation nodes are excluded by criteria', S.matchNode(n('Other 3 items', 'c:\\data\\__others__', 0, now, 'virtual'), c('size:>=0')), false)

// === Phase 2: real last-access time (da:) distinct from modified time (dm:) ===
const atimeNode = n('accessed.dat', 'c:\\data\\accessed.dat', MB, now - 2 * DAY)
atimeNode.atime = now - 400 * DAY
const modOnlyNode = n('modified.dat', 'c:\\data\\modified.dat', MB, now - 400 * DAY)
modOnlyNode.atime = now - DAY
const ageIndex = S.buildIndex(d('C:', 'c:', [atimeNode, modOnlyNode]))
const ageNames = (q) => S.searchIndex(ageIndex, c(q)).map((h) => h.node.name).sort()
check('da:>1year uses atime, not mtime', ageNames('da:>1year'), ['accessed.dat'])
check('dm:>1year uses mtime, not atime', ageNames('dm:>1year'), ['modified.dat'])
check('da:7days uses recent atime', ageNames('da:7days'), ['modified.dat'])
const legacy = n('legacy.dat', 'c:\\data\\legacy.dat', MB, now - 400 * DAY)
check('da: falls back to mtime on legacy snapshots without atime', S.matchNode(legacy, c('da:>1year')), true)

// === Phase 3: owner: queries (account substring, SID exact match, wildcard, negated) ===
const ownerA = n('alice.dat', 'c:\\data\\alice.dat', MB)
ownerA.owner = 'DESKTOP-PC\\Alice'
const ownerB = n('trusted.dat', 'c:\\data\\trusted.dat', MB)
ownerB.owner = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
const ownerC = n('unknown.dat', 'c:\\data\\unknown.dat', MB)
const ownerIndex = S.buildIndex(d('C:', 'c:', [ownerA, ownerB, ownerC]))
const ownerNames = (q) => S.searchIndex(ownerIndex, c(q)).map((h) => h.node.name).sort()
check('owner: matches account substring case-insensitively', ownerNames('owner:alice'), ['alice.dat'])
check('owner: matches exact SID', ownerNames('owner:S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'), ['trusted.dat'])
check('owner:* requires a resolved owner', ownerNames('owner:*'), ['alice.dat', 'trusted.dat'])
check('!owner: excludes matching owner', ownerNames('!owner:alice'), ['trusted.dat', 'unknown.dat'])

// === Performance: exact full count over 50,000 index entries ===
const bigEntries = []
for (let i = 0; i < 50000; i++) {
  const node = n(`file_${i}_${i % 7 === 0 ? 'alpha' : 'beta'}.dat`, `c:\\data\\dir${i % 100}\\file_${i}.dat`, (i % 100) * MB)
  bigEntries.push({ node, lowerName: node.name.toLowerCase(), lowerPath: node.path.toLowerCase() })
}
const t0 = performance.now()
const big = S.searchIndexDetailed({ entries: bigEntries, builtAt: Date.now() }, c('*.dat size:>50mb'), 500)
const ms = performance.now() - t0
assert.equal(big.totalMatches, 24500) // i%100 >= 51 gives 49/100
console.log(`Performance: 50,000 full count + Top500 = ${ms.toFixed(1)}ms`)
assert.ok(ms < 1500, `Search too slow: ${ms.toFixed(1)}ms`)

console.log(`✅ All ${passed} search assertions passed`)
