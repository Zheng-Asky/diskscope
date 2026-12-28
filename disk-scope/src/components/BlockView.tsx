// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useMemo, useState } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes } from '../types'
import { useI18n, type MessageKey } from '../i18n'

const HUES = [210, 160, 25, 340, 280, 95, 195, 45, 310, 130]

function hueOf(name: string, index: number): string {
  let h = index
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997
  return String(HUES[h % HUES.length])
}

interface Props {
  root: FileNode
  onSelect: (n: FileNode) => void
  onDrill: (n: FileNode) => void
  selectedId?: string
  filterCategory?: string | null
  onCleanup?: (n: FileNode) => void
}

// Block view: equal-sized cells sorted by size, color-coded by type/directory, hover shows share
export default function BlockView({ root, onSelect, onDrill, selectedId, filterCategory, onCleanup }: Props) {
  const { t } = useI18n()
  const [hover, setHover] = useState<{ node: FileNode; x: number; y: number } | null>(null)
  const items = useMemo(() => {
    // Highlight matching categories first and dim the rest, matching the Treemap/Sunburst semantics.
    const list = [...(root.children || [])]
    return list.sort((a, b) => {
      if (filterCategory) {
        const am = a.type !== 'dir' && a.category === filterCategory ? 1 : 0
        const bm = b.type !== 'dir' && b.category === filterCategory ? 1 : 0
        if (am !== bm) return bm - am
      }
      return b.total - a.total
    }).slice(0, 200)
  }, [root, filterCategory])

  const total = root.total || 1

  return (
    <div className="block-view" onMouseLeave={() => setHover(null)}>
      <div className="block-grid">
        {items.map((n, i) => {
          const isDir = n.type === 'dir'
          const idx = CATEGORY_COLOR_INDEX[n.category]
          const pct = (n.total / total) * 100
          const isActive = selectedId === n.id
          const dim = filterCategory && !isDir && n.category !== filterCategory
          const hue = isDir ? hueOf(n.name, i) : null
          return (
            <button
              key={n.id}
              className={`block-card ${isActive ? 'active' : ''}${dim ? ' dim' : ''}`}
              onClick={() => onSelect(n)}
              onDoubleClick={() => onDrill(n)}
              onContextMenu={(e) => { e.preventDefault(); onCleanup?.(n) }}
              onMouseEnter={(e) => setHover({ node: n, x: e.clientX, y: e.clientY })}
              onMouseMove={(e) => setHover({ node: n, x: e.clientX, y: e.clientY })}
              onMouseLeave={() => setHover(null)}
            >
              <span
                className={`block-bar ${hue ? '' : `c-series-${idx}`}`}
                style={{
                  width: `${Math.max(2, Math.min(100, pct * 2.5))}%`,
                  ...(hue ? { background: `hsl(${hue}, 65%, 52%)` } : {}),
                }}
              />
              <span className="block-name">{n.name}</span>
              <span className="block-size">{formatBytes(n.total)}</span>
              <span className="block-meta">{n.fileCount.toLocaleString()} {t('view.files')} · {pct.toFixed(1)}%</span>
              <span className="block-tag">{isDir ? t('view.folder') : t(`category.${n.category}` as MessageKey)}</span>
            </button>
          )
        })}
      </div>
      {items.length === 0 && <div className="block-empty">{t('view.noMatch')}</div>}

      {/* Floating name card following the pointer, replacing the native title tooltip */}
      {hover && (
        <div className="float-tip" style={{
          left: Math.min(hover.x + 14, window.innerWidth - 210),
          top: Math.max(12, hover.y - 12),
        }}>
          <div className="float-tip-name">
            {hover.node.name.length > 24 ? hover.node.name.slice(0, 23) + '…' : hover.node.name}
          </div>
          <div className="float-tip-sub">
            {formatBytes(hover.node.total)} · {hover.node.fileCount.toLocaleString()} {t('view.files')}
          </div>
        </div>
      )}
    </div>
  )
}
