// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from '../types'
import { compileCriteria, makeIndexEntry, type SearchCriteria } from '../search'
import { useI18n } from '../i18n'
import FloatTip from './FloatTip'

interface Props {
  node: FileNode
  onSelect: (n: FileNode) => void
  onDrill: (n: FileNode) => void
  selectedId?: string
  filterCategory?: string | null
  criteria?: SearchCriteria
  hoverPath?: string | null
  onHoverPath?: (path: string | null) => void
  onCleanup?: (n: FileNode) => void
  multiSelectedIds?: Set<string>
  onToggleMultiSelect?: (n: FileNode, additive: boolean) => void
}

const ROW_H = 27

export default function TreeList({ node, onSelect, onDrill, selectedId, filterCategory, criteria,
  hoverPath, onHoverPath, onCleanup, multiSelectedIds, onToggleMultiSelect }: Props) {
  const { t } = useI18n()
  const [hoverNode, setHoverNode] = useState<FileNode | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(172)
  const bodyRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const pointerRef = useRef({ x: 0, y: 0 })
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setViewH(Math.max(ROW_H, e.contentRect.height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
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
  const matcher = useMemo(() => criteria ? compileCriteria(criteria) : null, [criteria])

  const rows = useMemo(() => {
    let list = [...(node.children || [])]
    if (matcher && !matcher.error) {
      list = list.filter((n) => matcher.test(makeIndexEntry(n)))
    }
    // Category filter highlights matching files and dims others (same semantics as Treemap/Sunburst).
    list.sort((a, b) => {
      if (filterCategory) {
        const am = a.type !== 'dir' && a.category === filterCategory ? 1 : 0
        const bm = b.type !== 'dir' && b.category === filterCategory ? 1 : 0
        if (am !== bm) return bm - am
      }
      return b.total - a.total
    })
    return list
  }, [node, filterCategory, matcher])

  useEffect(() => { setScrollTop(0) }, [node, filterCategory, matcher])
  // Virtual scrolling: render only the visible window plus a small buffer.
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 3)
  const end = Math.min(rows.length, start + Math.ceil(viewH / ROW_H) + 6)
  const visible = rows.slice(start, end)

  return (
    <div className="tree-list" onMouseLeave={() => { setHoverNode(null); onHoverPath?.(null) }}>
      <div className="tree-head">
        <span>{t('view.name')}</span><span>{t('view.size')}</span><span>{t('view.fileCount')}</span><span>{t('view.modified')}</span>
      </div>
      <div ref={bodyRef} className="tree-body"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        {rows.length === 0 && <div className="empty-row">{t('view.noMatch')}</div>}
        <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
          {visible.map((n, i) => {
            const idx = CATEGORY_COLOR_INDEX[n.category]
            const dim = filterCategory && n.type !== 'dir' && n.category !== filterCategory
            const hovered = hoverPath === n.path
            return (
              <div
                key={n.id}
                className={`tree-row ${selectedId === n.id || multiSelectedIds?.has(n.id) ? 'selected' : ''}${hovered ? ' hovered' : ''}${dim ? ' dim' : ''}`}
                style={{ position: 'absolute', top: (start + i) * ROW_H, left: 0, right: 0, height: ROW_H }}
                onClick={(e) => {
                  if ((e.ctrlKey || e.metaKey || e.shiftKey) && onToggleMultiSelect) { onToggleMultiSelect(n, true); return }
                  onSelect(n)
                }}
                onDoubleClick={() => onDrill(n)}
                onContextMenu={(e) => { e.preventDefault(); onCleanup?.(n) }}
                onMouseEnter={(e) => { placeTip(e.clientX, e.clientY); setHoverNode(n); onHoverPath?.(n.path) }}
                onMouseMove={(e) => placeTip(e.clientX, e.clientY)}
              >
                <span className="tree-name">
                  <i className={`dot c-series-${idx}`} />
                  {n.type === 'dir' ? <span className="dir-icon">▸</span> : null}
                  {n.name}
                </span>
                <span className="tree-num">{formatBytes(n.total)}</span>
                <span className="tree-num">{n.fileCount.toLocaleString()}</span>
                <span className="tree-date">{formatDate(n.mtime)}</span>
              </div>
            )
          })}
        </div>
      </div>
      {hoverNode && <FloatTip node={hoverNode} tipRef={tipRef} showPath />}
    </div>
  )
}
