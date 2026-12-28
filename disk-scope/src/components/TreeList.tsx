// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useMemo, useState } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from '../types'
import { compileCriteria, makeIndexEntry, type SearchCriteria } from '../search'
import { useI18n } from '../i18n'

interface Props {
  node: FileNode
  onSelect: (n: FileNode) => void
  onDrill: (n: FileNode) => void
  selectedId?: string
  filterCategory?: string | null
  criteria?: SearchCriteria
  onCleanup?: (n: FileNode) => void
}

export default function TreeList({ node, onSelect, onDrill, selectedId, filterCategory, criteria, onCleanup }: Props) {
  const { t } = useI18n()
  const [hover, setHover] = useState<{ node: FileNode; x: number; y: number } | null>(null)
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

  return (
    <div className="tree-list" onMouseLeave={() => setHover(null)}>
      <div className="tree-head">
        <span>{t('view.name')}</span><span>{t('view.size')}</span><span>{t('view.fileCount')}</span><span>{t('view.modified')}</span>
      </div>
      <div className="tree-body">
        {rows.length === 0 && <div className="empty-row">{t('view.noMatch')}</div>}
        {rows.map((n) => {
          const idx = CATEGORY_COLOR_INDEX[n.category]
          const dim = filterCategory && n.type !== 'dir' && n.category !== filterCategory
          return (
            <div
              key={n.id}
              className={`tree-row ${selectedId === n.id ? 'selected' : ''}${dim ? ' dim' : ''}`}
              onClick={() => onSelect(n)}
              onDoubleClick={() => onDrill(n)}
              onContextMenu={(e) => { e.preventDefault(); onCleanup?.(n) }}
              onMouseEnter={(e) => setHover({ node: n, x: e.clientX, y: e.clientY })}
              onMouseMove={(e) => setHover((h) => h && h.node.id === n.id ? { node: n, x: e.clientX, y: e.clientY } : h)}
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
