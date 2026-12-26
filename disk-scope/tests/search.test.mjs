// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// DiskScope 检索回归测试：node tests/search.test.mjs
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
      n('report.docx', 'c:\\Users\\Alice\\report.docx', 2 * MB, now - 3600000, 'file', 'document'),
      n('Report-2026.docx', 'c:\\Users\\Alice\\Report-2026.docx', 3 * MB, now - 2 * DAY, 'file', 'document'),
      n('IMG_0001.png', 'c:\\Users\\Alice\\IMG_0001.png', 5 * MB, now - 5 * DAY, 'file', 'image'),
      n('IMG_0001.png.bak', 'c:\\Users\\Alice\\IMG_0001.png.bak', 4 * MB, now - 6 * DAY, 'file', 'other'),
      n('README', 'c:\\Users\\Alice\\README', 512, now - 8 * DAY, 'file', 'other'),
      n('.gitignore', 'c:\\Users\\Alice\\.gitignore', 128, now - 8 * DAY, 'file', 'other'),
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
  assert.deepEqual(actual, expected, `${label}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  passed++
}

// === 基础与逻辑 ===
check('默认仅匹配文件名，父目录名不误命中', names('Alice'), ['Alice'])
check('空格 = AND', names('report 2026'), ['Report-2026.docx'])
check('| = OR', names('notepad.exe | pagefile.sys'), ['notepad.exe', 'pagefile.sys'])
check('! = NOT', names('*.docx !2026'), ['report.docx'])
check('< > 分组', names('<report | IMG> !bak'), ['IMG_0001.png', 'Report-2026.docx', 'report.docx'])
check('引号短语', names('"Program Files"'), ['Program Files'])
check('盘符限定', names('d:'), [])
check('盘符限定 c:', names('c: *.exe'), ['app.exe', 'notepad.exe'])
check('!. 无扩展名（含文件夹）', names('!.'),
  ['.gitignore', 'Alice', 'EmptyDir', 'Program Files', 'README', 'Users', 'Windows'])
check('file:!. 仅文件无扩展名', names('file:!.'), ['.gitignore', 'README'])
check('区分大小写 case:', names('case:report'), ['report.docx'])
check('不区分大小写默认', names('REPORT'), ['Report-2026.docx', 'report.docx'])

// === 通配符语义（Everything 含通配符默认整名匹配） ===
check('*.png 不误匹配 .png.bak', names('*.png'), ['IMG_0001.png'])
check('*.png.bak 精确后缀', names('*.png.bak'), ['IMG_0001.png.bak'])
check('nowfn: 关闭整名匹配', names('nowfn:*.png'), ['IMG_0001.png', 'IMG_0001.png.bak'])
check('? 单字符', names('IMG_????.png'), ['IMG_0001.png'])
check('** 跨目录', names('path:c:**\\app.exe'), ['app.exe'])
check('* 不跨目录', names('path:c:*\\app.exe'), ['app.exe'])

// === 路径与目录限定 ===
check('path: 匹配路径', names('path:Alice\\EmptyDir'), ['EmptyDir'])
check('尾随 \\ 目录限定（绝对）', names('c:\\Users\\Alice\\Program Files\\'),
  ['Program Files', 'app.exe'])
check('尾随 \\ 目录限定（相对段）', names('documents\\'), [])
check('尾随 \\ 目录限定 Alice\\', names('Alice\\'),
  ['.gitignore', 'Alice', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'app.exe', 'empty.log', 'report.docx'])
check('parent: 直接父目录', names('parent:c:\\Users\\Alice'),
  ['.gitignore', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'empty.log', 'report.docx'])
check('infolder: 含子目录', names('infolder:c:\\Users\\Alice'),
  ['.gitignore', 'Alice', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'app.exe', 'empty.log', 'report.docx'])
check('nosubfolders: 仅直接子项', names('nosubfolders:c:\\Users\\Alice'),
  ['.gitignore', 'EmptyDir', 'IMG_0001.png', 'IMG_0001.png.bak', 'Program Files', 'README', 'Report-2026.docx', 'empty.log', 'report.docx'])

// === 大小函数（官方 function:value = 等于） ===
check('size:>10mb', names('size:>10mb'),
  ['Alice', 'Users', 'Windows', 'pagefile.sys', 'shell32.dll'])
check('size:10mb 精确等于', names('size:10mb'), ['Program Files', 'app.exe'])
check('size:>=10mb', names('size:>=10mb'),
  ['Alice', 'Program Files', 'Users', 'Windows', 'app.exe', 'pagefile.sys', 'shell32.dll'])
check('size:区间', names('size:1mb..6mb'), ['IMG_0001.png', 'IMG_0001.png.bak', 'Report-2026.docx', 'report.docx'])
check('size:字节区间', names('size:100..600 file:'), ['.gitignore', 'README'])
check('parent: 带引号路径', names('parent:"c:\\Users\\Alice\\Program Files"'), ['app.exe'])
check('size:empty file: 零字节文件', names('size:empty file:'), ['empty.log'])
check('size:empty 含空目录', names('size:empty'), ['EmptyDir', 'empty.log'])
check('size:large 常数（仅文件）', names('size:large file:'),
  ['IMG_0001.png', 'IMG_0001.png.bak', 'Report-2026.docx', 'app.exe', 'report.docx', 'shell32.dll'])
check('size:!=10mb', names('size:!=10mb').includes('app.exe'), false)

// === 日期函数 ===
check('dm:today', names('dm:today').length > 0, true)
check('dm:7days 最近 7 天', names('dm:7days').includes('IMG_0001.png'), true)
check('dm:7days 排除 8 天前', names('dm:7days').includes('README'), false)
check('dm:>30days 超过 30 天', names('dm:>30days'), ['Windows', 'shell32.dll'])
check('dm:2hours 最近 2 小时', names('dm:2hours'), ['report.docx'])
check('dm:范围', names('dm:2020-01-01..2020-01-02'), [])

// === 扩展名 / 类型 / 其他函数 ===
check('ext: 多扩展名', names('ext:png;docx'), ['IMG_0001.png', 'Report-2026.docx', 'report.docx'])
check('ext: 不匹配目录', names('ext:exe'), ['app.exe', 'notepad.exe'])
check('exe: 宏只匹配 exe', names('exe:'), ['app.exe', 'notepad.exe'])
check('startwith:', names('startwith:IMG'), ['IMG_0001.png', 'IMG_0001.png.bak'])
check('endwith:', names('endwith:.bak'), ['IMG_0001.png.bak'])
check('len:>10', names('len:>10').includes('IMG_0001.png.bak'), true)
check('empty: 空文件夹', names('empty:'), ['EmptyDir'])
check('file: 仅文件', names('file: *.exe'), ['app.exe', 'notepad.exe'])
check('folder: 仅文件夹', names('folder: doc'), [])
check('count: 限制结果数', S.searchIndex(index, c('', { filesOnly: true }), 500).length > 3 &&
  S.searchIndex(index, c('count:3', { filesOnly: true }), 500).length === 3, true)
check('ww: 全字（连字符视为词边界）', names('ww:report'), ['Report-2026.docx', 'report.docx'])

// === 表单筛选与语法错误 ===
check('表单 searchPath 仅影响普通文本', names('report', { searchPath: true }).includes('report.docx'), true)
check('表单仅文件', names('', { filesOnly: true }).includes('EmptyDir'), false)
check('表单大小与分类 AND', names('', { minSize: 5 * MB, category: 'image' }), ['IMG_0001.png'])
check('语法错误返回 error 而非静默字面匹配', (() => {
  const r = S.searchIndexDetailed(index, c('regex:['))
  return { error: !!r.error, hits: r.hits.length }
})(), { error: true, hits: 0 })
check('无效括号报错', S.checkQuerySyntax('<abc') !== null, true)
check('合法语法无错', S.checkQuerySyntax('<*.png | *.jpg>') === null, true)
check('单节点匹配与索引一致', S.matchNode(rootNode.children[1].children[0].children[0], c('report.docx')), true)

// === 性能：5 万条索引项全量精确计数 ===
const bigEntries = []
for (let i = 0; i < 50000; i++) {
  const node = n(`file_${i}_${i % 7 === 0 ? 'alpha' : 'beta'}.dat`, `c:\\data\\dir${i % 100}\\file_${i}.dat`, (i % 100) * MB)
  bigEntries.push({ node, lowerName: node.name.toLowerCase(), lowerPath: node.path.toLowerCase() })
}
const t0 = performance.now()
const big = S.searchIndexDetailed({ entries: bigEntries, builtAt: Date.now() }, c('*.dat size:>50mb'), 500)
const ms = performance.now() - t0
assert.equal(big.totalMatches, 24500) // i%100 >= 51 共 49/100
console.log(`性能测试：50,000 项全量计数 + Top500 = ${ms.toFixed(1)}ms`)
assert.ok(ms < 1500, `检索过慢：${ms.toFixed(1)}ms`)

console.log(`✅ ${passed} 项检索断言全部通过`)
