// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '../types'
import { formatBytes } from '../types'
import { useI18n } from '../i18n'

interface Props {
  root: FileNode
  onSelect: (n: FileNode) => void
  onDrill: (n: FileNode) => void
  selectedId?: string
  hoverPath?: string | null
  onHoverPath?: (path: string | null) => void
  onCleanup?: (n: FileNode) => void
}

interface Arc { node: FileNode; start: number; end: number; depth: number; hue: number }

function polar(cx: number, cy: number, r: number, angle: number) {
  const a = angle - Math.PI / 2
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }
}

function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number) {
  // A 2π sweep makes start and end coincide, so SVG draws nothing. Cap just below a full circle.
  const sweep = Math.min(Math.max(a1 - a0, 0), Math.PI * 2 - 1e-4)
  const end = a0 + sweep
  const p0 = polar(cx, cy, r1, a0)
  const p1 = polar(cx, cy, r1, end)
  const p2 = polar(cx, cy, r0, end)
  const p3 = polar(cx, cy, r0, a0)
  const large = sweep > Math.PI ? 1 : 0
  return `M ${p0.x} ${p0.y} A ${r1} ${r1} 0 ${large} 1 ${p1.x} ${p1.y} L ${p2.x} ${p2.y} A ${r0} ${r0} 0 ${large} 0 ${p3.x} ${p3.y} Z`
}

// Highly distinguishable hue wheel (golden-angle distribution so neighboring folders differ strongly)
const HUES = [210, 160, 25, 340, 280, 95, 195, 45, 310, 130, 5, 255]

export default function Sunburst({ root, onSelect, onDrill, selectedId, hoverPath, onHoverPath, onCleanup }: Props) {
  const { t } = useI18n()
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const svgRef = useRef<SVGSVGElement>(null)
  // Position the floating card via DOM ref so mouse movement never re-renders all arcs.
  const mouseRef = useRef<{ x: number; y: number } | null>(null)
  const tipRef = useRef<SVGGElement>(null)
  const W = 560, H = 560, cx = W / 2, cy = H / 2

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setZoom((z) => Math.min(4, Math.max(1, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])
  useEffect(() => { setZoom(1) }, [root])
  const tipTransform = (x: number, y: number) =>
    `translate(${Math.min(x + 14, W - 200)}, ${Math.max(12, y - 12)})`
  const maxDepth = 3
  const ring = 78

  const arcs = useMemo(() => {
    const out: Arc[] = []
    const kids = (root.children || []).filter((n) => n.total > 0).sort((a, b) => b.total - a.total).slice(0, 40)

    const build = (node: FileNode, start: number, end: number, depth: number, hue: number) => {
      if (depth > maxDepth || end - start < 0.006) return
      const sub = (node.children || []).filter((n) => n.total > 0).sort((a, b) => b.total - a.total).slice(0, 40)
      // Normalize against the retained children so truncated rings have no blank gaps.
      const subTotal = sub.reduce((s, n) => s + n.total, 0) || 1
      let cursor = start
      const span = end - start
      for (const k of sub) {
        const next = cursor + (k.total / subTotal) * span
        out.push({ node: k, start: cursor, end: next, depth, hue })
        build(k, cursor, next, depth + 1, hue)
        cursor = next
      }
    }

    let cursor = 0
    const kidsTotal = kids.reduce((s, n) => s + n.total, 0) || 1
    kids.forEach((k, i) => {
      const next = cursor + (k.total / kidsTotal) * Math.PI * 2
      const hue = HUES[i % HUES.length]
      out.push({ node: k, start: cursor, end: next, depth: 0, hue })
      build(k, cursor, next, 1, hue)
      cursor = next
    })
    return out
  }, [root])

  const activeId = hoverId || hoverPath || selectedId
  const hovered = hoverId ? arcs.find((a) => a.node.id === hoverId) : null
  const centerNode = hovered?.node || root

  return (
    <div className="sunburst-wrap">
      {zoom > 1.01 && (
        <button className="btn btn-sm viz-reset" onClick={() => setZoom(1)}>{t('view.fit')}</button>
      )}
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="sunburst-svg" role="img" aria-label={t('view.sunburst')}
        onMouseLeave={() => { mouseRef.current = null; setHoverId(null); onHoverPath?.(null) }}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const x = (e.clientX - r.left) / r.width * W
          const y = (e.clientY - r.top) / r.height * H
          mouseRef.current = { x, y }
          tipRef.current?.setAttribute('transform', tipTransform(x, y))
        }}>
        <circle cx={cx} cy={cy} r={ring - 6} className="sb-core" />
        <text x={cx} y={cy - 8} textAnchor="middle" className="sb-core-label">
          {formatBytes(centerNode.total)}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" className="sb-core-sub">
          {hovered ? (centerNode.name.length > 14 ? centerNode.name.slice(0, 13) + '…' : centerNode.name) : centerNode.name}
        </text>
        {hovered && <text x={cx} y={cy + 28} textAnchor="middle" className="sb-core-sub2">
          {centerNode.fileCount.toLocaleString()} {t('view.files')}
        </text>}

        <g transform={`translate(${cx} ${cy}) scale(${zoom}) translate(${-cx} ${-cy})`}>
        {arcs.map((a) => {
          const r0 = ring + a.depth * ring * 0.82
          const r1 = r0 + ring * 0.78 - 3
          const isActive = activeId === a.node.id
          const light = 42 + a.depth * 6
          const sat = 68 - a.depth * 8
          const fill = `hsl(${a.hue}, ${sat}%, ${light}%)`
          return (
            <path
              key={`${a.node.id}-${a.depth}`}
              d={arcPath(cx, cy, r0, r1, a.start, a.end)}
              fill={fill}
              fillOpacity={isActive ? 1 : 0.92}
              stroke={isActive ? '#fff' : 'var(--bg)'}
              strokeWidth={isActive ? 2 : 1}
              className={`sb-arc ${isActive ? 'sb-active' : ''}`}
              onClick={() => onSelect(a.node)}
              onDoubleClick={() => onDrill(a.node)}
              onContextMenu={(e) => { e.preventDefault(); onCleanup?.(a.node) }}
              onMouseEnter={() => { setHoverId(a.node.id); onHoverPath?.(a.node.path) }}
              onMouseLeave={() => { setHoverId(null); onHoverPath?.(null) }}
            >
            </path>
          )
        })}

        {/* Show folder names inside arcs large enough (pointer-events:none so hover is not blocked) */}
        {arcs.map((a) => {
          const r0 = ring + a.depth * ring * 0.82
          const r1 = r0 + ring * 0.78 - 3
          const mid = (a.start + a.end) / 2
          const arcLen = (a.end - a.start) * ((r0 + r1) / 2)
          const bandW = r1 - r0
          if (arcLen <= 54 || bandW <= 26) return null
          const lp = polar(cx, cy, (r0 + r1) / 2, mid)
          const isActive = activeId === a.node.id
          const label = a.node.name.length > 11 ? a.node.name.slice(0, 10) + '…' : a.node.name
          return (
            <text key={`lbl-${a.node.id}-${a.depth}`} x={lp.x} y={lp.y + 3}
              textAnchor="middle" className={`sb-label${isActive ? ' sb-label-active' : ''}`} pointerEvents="none">
              {label}
            </text>
          )
        })}
        </g>

        {/* Floating hover card following the pointer: folder name + size */}
        {hovered && mouseRef.current && (
          <g ref={tipRef} transform={tipTransform(mouseRef.current.x, mouseRef.current.y)} pointerEvents="none">
            <rect width={190} height={46} rx={6} className="sb-tip-bg" />
            <text x={10} y={18} className="sb-tip-name">
              {hovered.node.name.length > 24 ? hovered.node.name.slice(0, 23) + '…' : hovered.node.name}
            </text>
            <text x={10} y={35} className="sb-tip-sub">
              {formatBytes(hovered.node.total)} · {hovered.node.fileCount.toLocaleString()} {t('view.files')}
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}
