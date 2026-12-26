// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useMemo, useState, useRef, useEffect } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes } from '../types'
import { useI18n } from '../i18n'

interface Rect { node: FileNode; x: number; y: number; w: number; h: number }
interface Props {
  root: FileNode
  onSelect: (n: FileNode) => void
  onDrill: (n: FileNode) => void
  selectedId?: string
  filterCategory?: string | null
  onCleanup?: (n: FileNode) => void
}

// Squarified Treemap 布局算法（Bruls et al.）
// 关键：把字节数按「容器像素面积 / 总字节」归一化为像素面积，
// 否则算出的矩形宽高是字节量级（几亿像素），超出 SVG 被裁剪 → 只看到上/左边框。
function squarify(items: FileNode[], x: number, y: number, w: number, h: number): Rect[] {
  const nodes = items.filter((n) => n.total > 0).sort((a, b) => b.total - a.total)
  const total = nodes.reduce((s, n) => s + n.total, 0)
  if (total <= 0 || w <= 0 || h <= 0) return []
  const scale = (w * h) / total        // 字节 → 像素面积
  const area = (n: FileNode) => n.total * scale
  const out: Rect[] = []
  let row: FileNode[] = []
  let rx = x, ry = y, rw = w, rh = h

  const worst = (r: FileNode[], shortSide: number): number => {
    if (!r.length) return Infinity
    const sum = r.reduce((s, n) => s + area(n), 0)
    const max = Math.max(...r.map(area))
    const min = Math.min(...r.map(area))
    const s2 = shortSide * shortSide
    return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min))
  }
  const layoutRow = (r: FileNode[], cx: number, cy: number, cw: number, ch: number, horizontal: boolean): Rect[] => {
    const sum = r.reduce((s, n) => s + area(n), 0)
    const rects: Rect[] = []
    if (horizontal) {
      // 横排：行高 = 总面积 / 容器宽；每个宽按面积占比
      const rowH = sum / cw
      let px = cx
      for (const n of r) {
        const pw = (area(n) / sum) * cw
        rects.push({ node: n, x: px, y: cy, w: pw, h: rowH })
        px += pw
      }
    } else {
      // 竖排：列宽 = 总面积 / 容器高；每个高按面积占比
      const rowW = sum / ch
      let py = cy
      for (const n of r) {
        const ph = (area(n) / sum) * ch
        rects.push({ node: n, x: cx, y: py, w: rowW, h: ph })
        py += ph
      }
    }
    return rects
  }

  let i = 0
  while (i < nodes.length) {
    const shortSide = Math.min(rw, rh)
    if (row.length === 0 || worst([...row, nodes[i]], shortSide) <= worst(row, shortSide)) {
      row.push(nodes[i]); i++
    } else {
      const horizontal = rw >= rh
      const rowSum = row.reduce((s, n) => s + area(n), 0)
      out.push(...layoutRow(row, rx, ry, rw, rh, horizontal))
      if (horizontal) { ry += rowSum / rw; rh -= rowSum / rw }
      else { rx += rowSum / rh; rw -= rowSum / rh }
      row = []
    }
  }
  if (row.length) out.push(...layoutRow(row, rx, ry, rw, rh, rw >= rh))
  return out
}

const HEADER = 20 // 目录标题条高度
const PAD = 3     // 目录内边距

// 递归生成带层次的矩形：目录块内再切分子块
function buildRects(items: FileNode[], x: number, y: number, w: number, h: number, depth: number, out: Rect[]): void {
  const rects = squarify(items, x, y, w, h)
  for (const r of rects) {
    out.push(r)
    const isDir = r.node.type === 'dir' && r.node.children && r.node.children.length > 0
    if (isDir && depth < 3 && r.w > 90 && r.h > 70) {
      const ix = r.x + PAD
      const iy = r.y + HEADER + PAD
      const iw = r.w - PAD * 2
      const ih = r.h - HEADER - PAD * 2
      if (iw > 30 && ih > 30) {
        buildRects(r.node.children!, ix, iy, iw, ih, depth + 1, out)
      }
    }
  }
}

// 目录用分层色系（越深越亮），文件用类型色
function dirColor(depth: number): string {
  const palette = ['#2b4a6f', '#36618f', '#4377a8', '#5590c0']
  return palette[Math.min(depth, palette.length - 1)]
}

export default function Treemap({ root, onSelect, onDrill, selectedId, filterCategory, onCleanup }: Props) {
  const { t } = useI18n()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 480 })
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: Math.max(320, e.contentRect.width), h: Math.max(240, e.contentRect.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const rects = useMemo(() => {
    const children = root.children || [root]
    const out: Rect[] = []
    buildRects(children, 0, 0, size.w, size.h, 0, out)
    return out
  }, [root, size])

  const total = root.total || 1
  const activeId = hoverId || selectedId

  return (
    <div ref={wrapRef} className="treemap-wrap">
      <svg width={size.w} height={size.h} className="treemap-svg" role="img" aria-label={t('view.treemap')}
        onMouseLeave={() => setMouse(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setMouse({ x: (e.clientX - r.left) / r.width * size.w, y: (e.clientY - r.top) / r.height * size.h })
        }}>
        {rects.map((r, i) => {
          const isDir = r.node.type === 'dir'
          const idx = CATEGORY_COLOR_INDEX[r.node.category]
          const dim = filterCategory && !isDir && r.node.category !== filterCategory
          const isActive = activeId === r.node.id
          const showLabel = r.w > 54 && r.h > 26
          const showSize = r.w > 90 && r.h > 52
          const fill = isDir ? dirColor(0) : `var(--s${idx})`
          const cx = r.x + r.w / 2
          const label = r.node.name.length > 11 ? r.node.name.slice(0, 10) + '…' : r.node.name
          // 目录标签在标题条中心，文件标签在区块中心
          const labelY = isDir ? r.y + 14 : r.y + r.h / 2 + (showSize ? -4 : 4)
          const subY = r.y + r.h / 2 + 12
          return (
            <g
              key={`${r.node.id}-${i}`}
              className="tm-cell"
              opacity={dim ? 0.16 : 1}
              onClick={() => {
                // 目录：单击即进入该文件夹的树，同时选中它显示详情；文件：单击选中
                if (r.node.type === 'dir' && r.node.children && r.node.children.length > 0) {
                  onDrill(r.node)
                  onSelect(r.node)
                } else onSelect(r.node)
              }}
              onDoubleClick={() => onDrill(r.node)}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onCleanup?.(r.node) }}
              onMouseEnter={() => setHoverId(r.node.id)}
              onMouseLeave={() => setHoverId(null)}
            >
              <rect
                x={r.x + 1} y={r.y + 1}
                width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)}
                rx={isDir ? 5 : 2}
                fill={fill}
                fillOpacity={isDir ? 0.32 : 0.9}
                stroke={isDir ? '#6b9bd0' : 'rgba(140,170,205,.45)'}
                strokeWidth={isDir ? 1.5 : 1}
                className={isActive ? 'tm-active' : ''}
              />
              {isDir && r.w > 46 && (
                <rect x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={HEADER - 2}
                  fill={fill} fillOpacity={0.75} rx={4} pointerEvents="none" />
              )}
              {showLabel && (
                <text x={cx} y={labelY} textAnchor="middle"
                  className={`tm-label${isActive ? ' tm-label-active' : ''}`} pointerEvents="none">
                  {label}
                </text>
              )}
              {showSize && (
                <text x={cx} y={subY} textAnchor="middle" className="tm-sub" pointerEvents="none">
                  {formatBytes(r.node.total)} · {((r.node.total / total) * 100).toFixed(1)}%
                </text>
              )}
              {isActive && (
                <rect x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)}
                  rx={4} className="tm-outline" pointerEvents="none" />
              )}
            </g>
          )
        })}

        {/* 跟随鼠标的悬浮卡片（与太阳图一致） */}
        {hoverId && mouse && (() => {
          const hit = rects.find((r) => r.node.id === hoverId)
          if (!hit) return null
          const n = hit.node
          return (
            <g transform={`translate(${Math.min(mouse.x + 14, size.w - 200)}, ${Math.max(12, mouse.y - 12)})`} pointerEvents="none">
              <rect width={190} height={46} rx={6} className="sb-tip-bg" />
              <text x={10} y={18} className="sb-tip-name">
                {n.name.length > 24 ? n.name.slice(0, 23) + '…' : n.name}
              </text>
              <text x={10} y={35} className="sb-tip-sub">
                {formatBytes(n.total)} · {n.fileCount.toLocaleString()} {t('view.files')}
              </text>
            </g>
          )
        })()}
      </svg>
    </div>
  )
}
