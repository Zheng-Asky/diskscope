// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes } from '../types'
import { useI18n, type MessageKey } from '../i18n'
import FloatTip from './FloatTip'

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
  hoverPath?: string | null
  filterCategory?: string | null
  onHoverPath?: (path: string | null) => void
  onCleanup?: (n: FileNode) => void
  multiSelectedIds?: Set<string>
  onToggleMultiSelect?: (n: FileNode, additive: boolean) => void
}

// Block view: equal-sized cells sorted by size, color-coded by type/directory, hover shows share
export default function BlockView({ root, onSelect, onDrill, selectedId, hoverPath, filterCategory,
  onHoverPath, onCleanup, multiSelectedIds, onToggleMultiSelect }: Props) {
  const { t } = useI18n()
  const [hoverNode, setHoverNode] = useState<FileNode | null>(null)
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
    <div className="block-view" onMouseLeave={() => { setHoverNode(null); onHoverPath?.(null) }}>
      <div className="block-grid">
        {items.map((n, i) => {
          const isDir = n.type === 'dir'
          const idx = CATEGORY_COLOR_INDEX[n.category]
          const pct = (n.total / total) * 100
          const isActive = selectedId === n.id || !!multiSelectedIds?.has(n.id)
          const dim = filterCategory && !isDir && n.category !== filterCategory
          const hovered = hoverPath === n.path
          const hue = isDir ? hueOf(n.name, i) : null
          return (
            <button
              key={n.id}
              className={`block-card ${isActive ? 'active' : ''}${hovered ? ' hovered' : ''}${dim ? ' dim' : ''}`}
              onClick={(e) => {
                if ((e.ctrlKey || e.metaKey || e.shiftKey) && onToggleMultiSelect) { onToggleMultiSelect(n, true); return }
                onSelect(n)
              }}
              onDoubleClick={() => onDrill(n)}
              onContextMenu={(e) => { e.preventDefault(); onCleanup?.(n) }}
              onMouseEnter={(e) => { placeTip(e.clientX, e.clientY); setHoverNode(n); onHoverPath?.(n.path) }}
              onMouseMove={(e) => placeTip(e.clientX, e.clientY)}
              onMouseLeave={() => { setHoverNode(null); onHoverPath?.(null) }}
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
      {hoverNode && <FloatTip node={hoverNode} tipRef={tipRef} />}
    </div>
  )
}
