// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FileCategory, FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from '../types'
import {
  buildIndex, searchIndexDetailed, hasCriteria, checkQuerySyntax, parseSize,
  localDayStart, localDayEnd, timestampToLocalDate,
  type SearchCriteria, type SearchIndex, EMPTY_CRITERIA,
} from '../search'
import { useI18n, type MessageKey } from '../i18n'
import FloatTip from './FloatTip'

interface Props {
  root: FileNode
  index?: SearchIndex
  criteria: SearchCriteria
  onCriteriaChange: (c: SearchCriteria) => void
  onLocate: (n: FileNode) => void
  onDrill?: (n: FileNode) => void
  onCleanup?: (n: FileNode) => void
  /** Current directory path for the "current folder" search scope */
  scopePath?: string
  onClose: () => void
}

const CATS: FileCategory[] = ['video', 'image', 'document', 'archive', 'code', 'system', 'audio', 'other']
const ROW_H = 44       // Result row height (px, includes path subtitle)
const VIEW_H = 264     // Result viewport height
const LIMIT = 500
const HISTORY_KEY = 'diskscope.searchHistory'
const HISTORY_MAX = 10
const QUICK = ['file:', 'folder:', 'path:', 'ext:png;jpg', 'size:>10mb', 'dm:7days', '*.png | *.jpg', '!tmp', '!.', '<*.png | *.jpg>', 'depth:2', 'ext:!png']

type SortMode = 'size' | 'name' | 'mtime'
type ScopeMode = 'all' | 'current'

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    const arr = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(0, HISTORY_MAX) : []
  } catch { return [] }
}

export default function SearchPanel({ root, index: externalIndex, criteria, onCriteriaChange,
  onLocate, onDrill, onCleanup, scopePath, onClose }: Props) {
  const { t } = useI18n()
  const [minText, setMinText] = useState('')
  const [maxText, setMaxText] = useState('')
  const [textInput, setTextInput] = useState(criteria.text)
  const [sortMode, setSortMode] = useState<SortMode>('size')
  const [scope, setScope] = useState<ScopeMode>('all')
  const [scrollTop, setScrollTop] = useState(0)
  const [history, setHistory] = useState<string[]>(() => loadHistory())
  const [hoverNode, setHoverNode] = useState<FileNode | null>(null)
  const [ctx, setCtx] = useState<{ node: FileNode; x: number; y: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const criteriaRef = useRef(criteria)
  criteriaRef.current = criteria
  const timerRef = useRef<number | null>(null)
  const copiedTimer = useRef<number | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const pointerRef = useRef({ x: 0, y: 0 })
  const placeTip = (x: number, y: number) => {
    pointerRef.current = { x, y }
    if (tipRef.current) {
      tipRef.current.style.left = `${Math.min(x + 14, window.innerWidth - 210)}px`
      tipRef.current.style.top = `${Math.max(12, y - 12)}px`
    }
  }
  useLayoutEffect(() => {
    if (hoverNode) placeTip(pointerRef.current.x, pointerRef.current.y)
  }, [hoverNode])
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
  }, [])
  const set = (patch: Partial<SearchCriteria>) => onCriteriaChange({ ...criteria, ...patch })

  // Build the index only once for the active result; avoid duplicating work when App already provides it
  const index = useMemo(() => externalIndex || buildIndex(root), [root, externalIndex])

  // Validate Everything query syntax live
  const syntaxError = useMemo(() => checkQuerySyntax(textInput), [textInput])

  const recordHistory = (q: string) => {
    const v = q.trim()
    if (!v) return
    setHistory((prev) => {
      const next = [v, ...prev.filter((x) => x !== v)].slice(0, HISTORY_MAX)
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }

  // Sync the input box when criteria change externally (clear / apply saved folder)
  useEffect(() => { setTextInput(criteria.text) }, [criteria.text])

  const applyText = (value: string, immediate = false) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    if (immediate) {
      onCriteriaChange({ ...criteriaRef.current, text: value })
      recordHistory(value)
    } else {
      timerRef.current = window.setTimeout(() => {
        onCriteriaChange({ ...criteriaRef.current, text: value })
        timerRef.current = null
      }, 150)
    }
  }

  // Debounce text input by 150ms: avoid a full scan per keystroke; Enter applies immediately
  useEffect(() => {
    if (textInput === criteria.text) return
    applyText(textInput)
    return () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textInput])

  // Global sort + subtree scope applied to the full match set before taking Top N
  const outcome = useMemo(() => {
    if (!hasCriteria(criteria)) return { hits: [], totalMatches: 0, truncated: false, error: null, elapsed: 0 }
    return searchIndexDetailed(index, criteria, LIMIT, {
      sort: sortMode,
      scopePath: scope === 'current' ? scopePath : '',
    })
  }, [index, criteria, sortMode, scope, scopePath])

  const hits = outcome.hits

  // Reset to the top of results when criteria change
  useEffect(() => { setScrollTop(0) }, [criteria, sortMode, scope])

  // Virtual scrolling: render visible rows plus a small buffer
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 3)
  const end = Math.min(hits.length, start + Math.ceil(VIEW_H / ROW_H) + 6)
  const visible = hits.slice(start, end)

  const applySize = () => {
    set({ minSize: parseSize(minText), maxSize: parseSize(maxText) })
    if (textInput.trim()) recordHistory(textInput)
  }

  const onChip = (q: string, shift: boolean) => {
    if (shift) {
      setTextInput((prev) => (prev ? prev + ' ' + q : q))
      return
    }
    // Toggle a chip off if already present; otherwise replace the query to avoid unbounded accumulation
    const parts = textInput.trim().split(/\s+/)
    if (parts.includes(q)) {
      setTextInput(parts.filter((p) => p !== q).join(' '))
    } else {
      setTextInput(q)
      recordHistory(q)
    }
  }

  const copyPath = async (node: FileNode) => {
    setCtx(null)
    try {
      await navigator.clipboard.writeText(node.path)
      setCopied(true)
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => { setCopied(false); copiedTimer.current = null }, 1800)
    } catch { /* clipboard unavailable in this context */ }
  }

  return (
    <div className="search-panel" onMouseLeave={() => setHoverNode(null)}>
      <div className="sp-head">
        <span className="sp-title">{t('search.title')}</span>
        {copied && <span className="sp-copied">{t('search.copied')}</span>}
        <button className="btn-icon" onClick={onClose}>×</button>
      </div>

      <div className="sp-form">
        <div className="sp-row">
          <input
            className={`sp-input${syntaxError ? ' sp-invalid' : ''}`}
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applyText(textInput, true) }}
            placeholder={t('search.placeholder')}
          />
        </div>
        <div className={`sp-hint${syntaxError ? ' sp-hint-error' : ''}`}>
          {syntaxError || t('search.syntaxTips')}
        </div>

        <div className="sp-row sp-quick">
          {QUICK.map((q) => (
            <button key={q} className="sp-chip"
              onClick={(e) => onChip(q, e.shiftKey)}>{q}</button>
          ))}
        </div>

        {history.length > 0 && (
          <div className="sp-row sp-history-row">
            <span className="sp-history-label">{t('search.history')}</span>
            {history.slice(0, 6).map((q) => (
              <button key={q} className="sp-chip sp-history-chip" title={q}
                onClick={() => { setTextInput(q); applyText(q, true) }}>{q}</button>
            ))}
            <button className="sp-chip sp-history-clear" onClick={() => {
              setHistory([])
              try { localStorage.removeItem(HISTORY_KEY) } catch { /* ignore */ }
            }}>{t('search.clearHistory')}</button>
          </div>
        )}

        <div className="sp-row">
          <label className="sp-check"><input type="checkbox" checked={criteria.searchPath}
            onChange={(e) => set({ searchPath: e.target.checked })} />{t('search.searchPath')}</label>
          <span className="sp-hint" style={{ padding: 0 }}>{t('search.pathHint')}</span>
          <span className="crumb-spacer" />
          <label className="sp-date">{t('search.scope')}
            <select className="sp-select sp-sort" value={scope} onChange={(e) => setScope(e.target.value as ScopeMode)}>
              <option value="all">{t('search.scopeAll')}</option>
              <option value="current" disabled={!scopePath}>{t('search.scopeCurrent')}</option>
            </select>
          </label>
          <label className="sp-date">{t('search.sort')}
            <select className="sp-select sp-sort" value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)}>
              <option value="size">{t('search.sortSize')}</option>
              <option value="name">{t('search.sortName')}</option>
              <option value="mtime">{t('search.sortMtime')}</option>
            </select>
          </label>
        </div>

        <div className="sp-row">
          <select className="sp-select" value={criteria.category || ''} onChange={(e) => set({ category: (e.target.value || null) as FileCategory | null })}>
            <option value="">{t('search.allTypes')}</option>
            {CATS.map((c) => <option key={c} value={c}>{t(`category.${c}` as MessageKey)}</option>)}
          </select>
          <label className="sp-check"><input type="checkbox" checked={criteria.filesOnly} onChange={(e) => set({ filesOnly: e.target.checked, dirsOnly: false })} />{t('search.filesOnly')}</label>
          <label className="sp-check"><input type="checkbox" checked={criteria.dirsOnly} onChange={(e) => set({ dirsOnly: e.target.checked, filesOnly: false })} />{t('search.dirsOnly')}</label>
        </div>

        <div className="sp-row sp-filter-row">
          <input className="sp-input sp-small" value={minText} onChange={(e) => setMinText(e.target.value)} placeholder={t('search.minSize')} />
          <span className="sp-sep">—</span>
          <input className="sp-input sp-small" value={maxText} onChange={(e) => setMaxText(e.target.value)} placeholder={t('search.maxSize')} />
          <button className="btn btn-sm" onClick={applySize}>{t('search.apply')}</button>
          <label className="sp-date">{t('search.modifiedFrom')}
            <input type="date" className="sp-date-input"
              value={timestampToLocalDate(criteria.modifiedAfter)}
              onChange={(e) => set({ modifiedAfter: localDayStart(e.target.value) })} />
          </label>
          <label className="sp-date">{t('search.to')}
            <input type="date" className="sp-date-input"
              value={timestampToLocalDate(criteria.modifiedBefore)}
              onChange={(e) => set({ modifiedBefore: localDayEnd(e.target.value) })} />
          </label>
          <button className="btn btn-sm sp-clear" onClick={() => {
            setMinText(''); setMaxText(''); setTextInput(''); setScrollTop(0)
            onCriteriaChange({ ...EMPTY_CRITERIA })
          }}>{t('search.clear')}</button>
        </div>
      </div>

      <div className="sp-result-head">
        {outcome.error ? (
          <span className="sp-hint-error">{t('search.syntaxError', { msg: outcome.error })}</span>
        ) : hasCriteria(criteria) ? (
          <span>{t('search.found', { n: outcome.totalMatches.toLocaleString(), ms: outcome.elapsed.toFixed(1) })}</span>
        ) : (
          <span>{t('search.indexed', { n: index.entries.length.toLocaleString() })}</span>
        )}
        {outcome.truncated && <span className="sp-warn">{t('search.showingTop', { n: hits.length })}</span>}
      </div>

      <div className="sp-results" style={{ height: VIEW_H, overflowY: 'auto' }} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        {hits.length > 0 && (
          <div style={{ height: hits.length * ROW_H, position: 'relative' }}>
            {visible.map((h, i) => {
              const idx = CATEGORY_COLOR_INDEX[h.node.category]
              return (
                <button key={h.node.id} className="sp-result" style={{ position: 'absolute', top: (start + i) * ROW_H, left: 0, right: 0, height: ROW_H }}
                  onClick={() => onLocate(h.node)}
                  onDoubleClick={() => onDrill?.(h.node)}
                  onContextMenu={(e) => { e.preventDefault(); setCtx({ node: h.node, x: e.clientX, y: e.clientY }) }}
                  onMouseEnter={(e) => { placeTip(e.clientX, e.clientY); setHoverNode(h.node) }}
                  onMouseMove={(e) => placeTip(e.clientX, e.clientY)}>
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
        {hasCriteria(criteria) && !outcome.error && hits.length === 0 && <div className="sp-empty">{t('search.noMatch')}</div>}
      </div>
      {hoverNode && <FloatTip node={hoverNode} tipRef={tipRef} showPath />}
      {ctx && (
        <>
          <div className="ctx-mask" onClick={() => setCtx(null)} onContextMenu={(e) => { e.preventDefault(); setCtx(null) }} />
          <div className="ctx-menu" style={{ left: ctx.x, top: ctx.y }}>
            <button className="ctx-item" onClick={() => { onLocate(ctx.node); setCtx(null) }}>{t('search.locate')}</button>
            {onDrill && <button className="ctx-item" onClick={() => { onDrill(ctx.node); setCtx(null) }}>{t('search.open')}</button>}
            {onCleanup && <button className="ctx-item" onClick={() => { onCleanup(ctx.node); setCtx(null) }}>{t('cleanup.add')}</button>}
            <button className="ctx-item" onClick={() => copyPath(ctx.node)}>{t('search.copyPath')}</button>
          </div>
        </>
      )}
    </div>
  )
}
