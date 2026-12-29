// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useMemo, useState, useRef, useEffect } from 'react'
import type { FileNode } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes } from '../types'
import { useI18n } from '../i18n'

interface Rect { node: FileNode; x: number; y: number; w: number; h: number; depth?: number }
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
  onBoxSelect?: (nodes: FileNode[]) => void
}

// Squarified Treemap layout algorithm (Bruls et al.)
// Key: normalize byte sizes into pixel area by (container pixel area / total bytes),
// otherwise rectangle dimensions are in bytes (hundreds of millions of pixels) and get clipped by SVG -> only top/left borders visible.
function squarify(items: FileNode[], x: number, y: number, w: number, h: number): Rect[] {
  const nodes = items.filter((n) => n.total > 0).sort((a, b) => b.total - a.total)
  const total = nodes.reduce((s, n) => s + n.total, 0)
  if (total <= 0 || w <= 0 || h <= 0) return []
  const scale = (w * h) / total        // bytes -> pixel area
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
      // Horizontal row: row height = total area / container width; each width proportional to area
      const rowH = sum / cw
      let px = cx
      for (const n of r) {
        const pw = (area(n) / sum) * cw
        rects.push({ node: n, x: px, y: cy, w: pw, h: rowH })
        px += pw
      }
    } else {
      // Vertical column: column width = total area / container height; each height proportional to area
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

const HEADER = 20 // Directory header bar height
const PAD = 3     // Directory inner padding

// Recursively generate nested rectangles: subdivide inside directory blocks
function buildRects(items: FileNode[], x: number, y: number, w: number, h: number, depth: number, out: Rect[]): void {
  const rects = squarify(items, x, y, w, h)
  for (const r of rects) {
    out.push({ ...r, depth })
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

// Directories use a layered hue (deeper = brighter); files use category colors
function dirColor(depth: number): string {
  const palette = ['#2b4a6f', '#36618f', '#4377a8', '#5590c0']
  return palette[Math.min(depth, palette.length - 1)]
}

export default function Treemap({ root, onSelect, onDrill, selectedId, hoverPath, filterCategory,
  onHoverPath, onCleanup, multiSelectedIds, onToggleMultiSelect, onBoxSelect }: Props) {
  const { t } = useI18n()
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 800, h: 480 })
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [zoom, setZoom] = useState({ scale: 1, tx: 0, ty: 0 })
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const boxStart = useRef<{ x: number; y: number } | null>(null)
  // Position the floating card via DOM ref so mouse movement never re-renders the whole SVG tree.
  const mouseRef = useRef<{ x: number; y: number } | null>(null)
  const tipRef = useRef<SVGGElement>(null)
  const tipTransform = (x: number, y: number) =>
    `translate(${Math.min(x + 14, size.w - 200)}, ${Math.max(12, y - 12)})`

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: Math.max(320, e.contentRect.width), h: Math.max(240, e.contentRect.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Wheel zoom around the pointer (non-passive listener so page scroll is not triggered).
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      const px = (e.clientX - r.left) / r.width * size.w
      const py = (e.clientY - r.top) / r.height * size.h
      setZoom((z) => {
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
        const scale = Math.min(6, Math.max(1, z.scale * factor))
        if (scale <= 1.001) return { scale: 1, tx: 0, ty: 0 }
        const ratio = scale / z.scale
        return { scale, tx: px - (px - z.tx) * ratio, ty: py - (py - z.ty) * ratio }
      })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [size.w, size.h])

  useEffect(() => { setZoom({ scale: 1, tx: 0, ty: 0 }) }, [root])

  const rects = useMemo(() => {
    const children = root.children || [root]
    const out: Rect[] = []
    buildRects(children, 0, 0, size.w, size.h, 0, out)
    return out
  }, [root, size])

  const total = root.total || 1
  const hovered = hoverIdx !== null ? rects[hoverIdx] : null
  const activeId = hovered?.node.id || hoverPath || selectedId

  const toSvg = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width * size.w, y: (e.clientY - r.top) / r.height * size.h }
  }
  const finishBox = () => {
    const b = box
    boxStart.current = null
    setBox(null)
    if (!b || !onBoxSelect) return
    const x0 = (Math.min(b.x0, b.x1) - zoom.tx) / zoom.scale
    const y0 = (Math.min(b.y0, b.y1) - zoom.ty) / zoom.scale
    const x1 = (Math.max(b.x0, b.x1) - zoom.tx) / zoom.scale
    const y1 = (Math.max(b.y0, b.y1) - zoom.ty) / zoom.scale
    if (x1 - x0 < 8 || y1 - y0 < 8) return
    const hits = rects.filter((r) => r.node.type !== 'virtual' && (() => {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2
      return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1
    })())
    // Drop nodes whose ancestor is already in the selection to avoid double counting.
    const paths = new Set(hits.map((r) => r.node.path.toLowerCase()))
    const leaves = hits.filter((r) => {
      const p = r.node.path.toLowerCase()
      let parent = p.lastIndexOf('\\')
      while (parent > 2) {
        if (paths.has(p.slice(0, parent))) return false
        parent = p.lastIndexOf('\\', parent - 1)
      }
      return true
    })
    if (leaves.length) onBoxSelect(leaves.slice(0, 100).map((r) => r.node))
  }

  return (
    <div ref={wrapRef} className="treemap-wrap">
      {zoom.scale > 1.01 && (
        <button className="btn btn-sm viz-reset" onClick={() => setZoom({ scale: 1, tx: 0, ty: 0 })}>
          {t('view.fit')}
        </button>
      )}
      <svg ref={svgRef} width={size.w} height={size.h} className="treemap-svg" role="img" aria-label={t('view.treemap')}
        onMouseDown={(e) => {
          if ((e.target === e.currentTarget || e.shiftKey) && onBoxSelect) {
            const p = toSvg(e)
            boxStart.current = p
            setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
          }
        }}
        onMouseUp={finishBox}
        onMouseLeave={() => { mouseRef.current = null; setHoverIdx(null); onHoverPath?.(null); finishBox() }}
        onMouseMove={(e) => {
          const p = toSvg(e)
          mouseRef.current = p
          tipRef.current?.setAttribute('transform', tipTransform(p.x, p.y))
          if (boxStart.current) setBox({ x0: boxStart.current.x, y0: boxStart.current.y, x1: p.x, y1: p.y })
        }}>
        <rect x={0} y={0} width={size.w} height={size.h} fill="transparent" />
        <g transform={`translate(${zoom.tx} ${zoom.ty}) scale(${zoom.scale})`}>
        {rects.map((r, i) => {
          const isDir = r.node.type === 'dir'
          const idx = CATEGORY_COLOR_INDEX[r.node.category]
          const dim = filterCategory && !isDir && r.node.category !== filterCategory
          const isActive = activeId === r.node.id || !!multiSelectedIds?.has(r.node.id)
          const showLabel = r.w > 54 && r.h > 26
          const showSize = r.w > 90 && r.h > 52
          const fill = isDir ? dirColor(r.depth ?? 0) : `var(--s${idx})`
          const cx = r.x + r.w / 2
          const label = r.node.name.length > 11 ? r.node.name.slice(0, 10) + '…' : r.node.name
          // Directory labels centered in the header bar; file labels centered in the cell
          const labelY = isDir ? r.y + 14 : r.y + r.h / 2 + (showSize ? -4 : 4)
          const subY = r.y + r.h / 2 + 12
          return (
            <g
              key={`${r.node.id}-${i}`}
              className="tm-cell"
              opacity={dim ? 0.16 : 1}
              onClick={(e) => {
                if ((e.ctrlKey || e.metaKey || e.shiftKey) && onToggleMultiSelect) {
                  e.stopPropagation()
                  onToggleMultiSelect(r.node, true)
                  return
                }
                // Directory: single click enters the folder tree and selects it to show details; file: single click selects
                if (r.node.type === 'dir' && r.node.children && r.node.children.length > 0) {
                  onDrill(r.node)
                  onSelect(r.node)
                } else onSelect(r.node)
              }}
              onDoubleClick={() => { if (r.node.type === 'file') onDrill(r.node) }}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onCleanup?.(r.node) }}
              onMouseEnter={() => { setHoverIdx(i); onHoverPath?.(r.node.path) }}
              onMouseLeave={() => { setHoverIdx(null); onHoverPath?.(null) }}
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
        </g>

        {box && (
          <rect x={Math.min(box.x0, box.x1)} y={Math.min(box.y0, box.y1)}
            width={Math.abs(box.x1 - box.x0)} height={Math.abs(box.y1 - box.y0)}
            className="viz-select-box" pointerEvents="none" />
        )}

        {/* Floating card following the pointer (same as Sunburst) */}
        {hovered && mouseRef.current && (() => {
          const n = hovered.node
          return (
            <g ref={tipRef} transform={tipTransform(mouseRef.current.x, mouseRef.current.y)} pointerEvents="none">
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
