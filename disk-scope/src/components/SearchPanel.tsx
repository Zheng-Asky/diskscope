import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileCategory, FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, CATEGORY_LABEL, formatBytes, formatDate } from '../types'
import {
  buildIndex, searchIndexDetailed, hasCriteria, checkQuerySyntax, parseSize,
  localDayStart, localDayEnd, timestampToLocalDate,
  type SearchCriteria, type SearchIndex, EMPTY_CRITERIA,
} from '../search'

interface Props {
  root: FileNode
  index?: SearchIndex
  criteria: SearchCriteria
  onCriteriaChange: (c: SearchCriteria) => void
  onLocate: (n: FileNode) => void
  onClose: () => void
}

const CATS: FileCategory[] = ['video', 'image', 'document', 'archive', 'code', 'system', 'audio', 'other']
const ROW_H = 44       // 结果行高（px，含路径副行）
const VIEW_H = 264     // 结果视口高度
const LIMIT = 500
const QUICK = ['file:', 'folder:', 'path:', 'ext:png;jpg', 'size:>10mb', 'dm:7days', '*.png | *.jpg', '!tmp', '!.', '<*.png | *.jpg>']
const SYNTAX_TIPS = '空格=AND  |=OR  !=NOT  < >分组  " "短语  *任意字符 ?单字符（含通配符默认整名）  |  \\docs目录限定 G:\\dir\\目录限定 d:盘符 !.无扩展名  |  path: file: folder: case: wfn: ww: regex: size:>10mb size:10mb ext:png;jpg dm:7days dm:today parent: infolder:'

type SortMode = 'size' | 'name' | 'mtime'

export default function SearchPanel({ root, index: externalIndex, criteria, onCriteriaChange, onLocate, onClose }: Props) {
  const [minText, setMinText] = useState('')
  const [maxText, setMaxText] = useState('')
  const [textInput, setTextInput] = useState(criteria.text)
  const [sortMode, setSortMode] = useState<SortMode>('size')
  const [scrollTop, setScrollTop] = useState(0)
  const [hover, setHover] = useState<{ node: FileNode; x: number; y: number } | null>(null)
  const criteriaRef = useRef(criteria)
  criteriaRef.current = criteria
  const timerRef = useRef<number | null>(null)
  const set = (patch: Partial<SearchCriteria>) => onCriteriaChange({ ...criteria, ...patch })

  // 预建索引：外部传入时复用 App 的索引，root 不变时只建一次
  const ownIndex = useMemo(() => buildIndex(root), [root])
  const index = externalIndex || ownIndex

  // 实时校验 Everything 查询语法
  const syntaxError = useMemo(() => checkQuerySyntax(textInput), [textInput])

  // 外部条件变化（清空/智能文件夹套用）时同步输入框
  useEffect(() => { setTextInput(criteria.text) }, [criteria.text])

  const applyText = (value: string, immediate = false) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    if (immediate) onCriteriaChange({ ...criteriaRef.current, text: value })
    else timerRef.current = window.setTimeout(() => {
      onCriteriaChange({ ...criteriaRef.current, text: value })
      timerRef.current = null
    }, 150)
  }

  // 文本输入防抖 150ms：避免每敲一个键都全量搜索；回车立即生效
  useEffect(() => {
    if (textInput === criteria.text) return
    applyText(textInput)
    return () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textInput])

  // 搜索 + 计时 + 语法错误 + 准确匹配总数
  const outcome = useMemo(() => {
    if (!hasCriteria(criteria)) return { hits: [], totalMatches: 0, truncated: false, error: null, elapsed: 0 }
    return searchIndexDetailed(index, criteria, LIMIT)
  }, [index, criteria])

  const hits = useMemo(() => {
    if (sortMode === 'size') return outcome.hits
    const arr = [...outcome.hits]
    if (sortMode === 'name') arr.sort((a, b) => a.node.name.localeCompare(b.node.name, 'zh-CN'))
    else arr.sort((a, b) => b.node.mtime - a.node.mtime)
    return arr
  }, [outcome.hits, sortMode])

  // 条件变化时回到结果顶部
  useEffect(() => { setScrollTop(0) }, [criteria, sortMode])

  // 虚拟滚动：只渲染可见行 + 缓冲
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 3)
  const end = Math.min(hits.length, start + Math.ceil(VIEW_H / ROW_H) + 6)
  const visible = hits.slice(start, end)

  const applySize = () => set({ minSize: parseSize(minText), maxSize: parseSize(maxText) })

  return (
    <div className="search-panel" onMouseLeave={() => setHover(null)}>
      <div className="sp-head">
        <span className="sp-title">高级检索</span>
        <button className="btn-icon" onClick={onClose}>×</button>
      </div>

      <div className="sp-form">
        <div className="sp-row">
          <input
            className={`sp-input${syntaxError ? ' sp-invalid' : ''}`}
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applyText(textInput, true) }}
            placeholder="Everything 语法：bg bin、*.png | *.bin、ext:png;bin、size:>10mb、path:docs"
          />
        </div>
        <div className={`sp-hint${syntaxError ? ' sp-hint-error' : ''}`}>
          {syntaxError || SYNTAX_TIPS}
        </div>

        <div className="sp-row sp-quick">
          {QUICK.map((q) => (
            <button key={q} className="sp-chip"
              onClick={() => setTextInput((t) => (t ? t + ' ' + q : q))}>{q}</button>
          ))}
        </div>

        <div className="sp-row">
          <label className="sp-check"><input type="checkbox" checked={criteria.searchPath}
            onChange={(e) => set({ searchPath: e.target.checked })} />匹配完整路径</label>
          <span className="sp-hint" style={{ padding: 0 }}>或查询中用 path: 前缀 / 含 \ 的路径</span>
          <span className="crumb-spacer" />
          <label className="sp-date">排序
            <select className="sp-select sp-sort" value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)}>
              <option value="size">按大小</option>
              <option value="name">按名称</option>
              <option value="mtime">按修改时间</option>
            </select>
          </label>
        </div>

        <div className="sp-row">
          <select className="sp-select" value={criteria.category || ''} onChange={(e) => set({ category: (e.target.value || null) as FileCategory | null })}>
            <option value="">全部类型</option>
            {CATS.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
          <label className="sp-check"><input type="checkbox" checked={criteria.filesOnly} onChange={(e) => set({ filesOnly: e.target.checked, dirsOnly: false })} />仅文件</label>
          <label className="sp-check"><input type="checkbox" checked={criteria.dirsOnly} onChange={(e) => set({ dirsOnly: e.target.checked, filesOnly: false })} />仅文件夹</label>
        </div>

        <div className="sp-row">
          <input className="sp-input sp-small" value={minText} onChange={(e) => setMinText(e.target.value)} placeholder="最小 如 100MB" />
          <span className="sp-sep">—</span>
          <input className="sp-input sp-small" value={maxText} onChange={(e) => setMaxText(e.target.value)} placeholder="最大 如 1G" />
          <button className="btn btn-sm" onClick={applySize}>应用</button>
        </div>

        <div className="sp-row">
          <label className="sp-date">修改日期从
            <input type="date" className="sp-date-input"
              value={timestampToLocalDate(criteria.modifiedAfter)}
              onChange={(e) => set({ modifiedAfter: localDayStart(e.target.value) })} />
          </label>
          <label className="sp-date">到
            <input type="date" className="sp-date-input"
              value={timestampToLocalDate(criteria.modifiedBefore)}
              onChange={(e) => set({ modifiedBefore: localDayEnd(e.target.value) })} />
          </label>
        </div>

        <div className="sp-actions">
          <button className="btn btn-sm" onClick={() => {
            setMinText(''); setMaxText(''); setTextInput(''); setScrollTop(0)
            onCriteriaChange({ ...EMPTY_CRITERIA })
          }}>清空条件</button>
        </div>
      </div>

      <div className="sp-result-head">
        {outcome.error ? (
          <span className="sp-hint-error">语法错误，已停止检索：{outcome.error}</span>
        ) : hasCriteria(criteria) ? (
          <span>找到 {outcome.totalMatches.toLocaleString()} 项 · {outcome.elapsed.toFixed(1)}ms</span>
        ) : (
          <span>已索引 {index.entries.length.toLocaleString()} 项，设置条件开始检索</span>
        )}
        {outcome.truncated && <span className="sp-warn">显示前 {hits.length} 项（按大小降序）</span>}
      </div>

      <div className="sp-results" style={{ height: VIEW_H, overflowY: 'auto' }} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        {hits.length > 0 && (
          <div style={{ height: hits.length * ROW_H, position: 'relative' }}>
            {visible.map((h, i) => {
              const idx = CATEGORY_COLOR_INDEX[h.node.category]
              return (
                <button key={h.node.id} className="sp-result" style={{ position: 'absolute', top: (start + i) * ROW_H, left: 0, right: 0, height: ROW_H }}
                  onClick={() => onLocate(h.node)}
                  onMouseEnter={(e) => setHover({ node: h.node, x: e.clientX, y: e.clientY })}
                  onMouseMove={(e) => setHover((p) => p && p.node.id === h.node.id ? { node: h.node, x: e.clientX, y: e.clientY } : p)}>
                  <i className={`dot c-series-${idx}`} />
                  <span className="sp-result-main">
                    <span className="sp-result-name">{h.node.name}</span>
                    <span className="sp-result-path">{h.path}</span>
                  </span>
                  <span className="sp-result-side">
                    <span className="sp-result-size">{formatBytes(h.node.total)}</span>
                    <span className="sp-result-date">{formatDate(h.node.mtime)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {hasCriteria(criteria) && !outcome.error && hits.length === 0 && <div className="sp-empty">没有匹配项</div>}
      </div>
      {hover && (
        <div className="float-tip" style={{
          left: Math.min(hover.x + 14, window.innerWidth - 210),
          top: Math.max(12, hover.y - 12),
        }}>
          <div className="float-tip-name">{hover.node.name}</div>
          <div className="float-tip-sub">{hover.node.path} · {formatBytes(hover.node.total)}</div>
        </div>
      )}
    </div>
  )
}
