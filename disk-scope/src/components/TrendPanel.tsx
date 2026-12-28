// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useMemo, useState } from 'react'
import type { FileNode, Snapshot } from '../types'
import { formatBytes, formatDate } from '../types'
import { useI18n } from '../i18n'

interface Props {
  snapshots: Snapshot[]
  drive: string
  onClose: () => void
  onLoad: (id: string) => void
}

interface Point { snap: Snapshot; bytes: number; files: number; time: number }

function polyline(points: { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
}

export default function TrendPanel({ snapshots, drive, onClose, onLoad }: Props) {
  const { t } = useI18n()
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)

  const points = useMemo<Point[]>(() => snapshots
    .filter((s) => s.result?.meta && (!drive || s.result.meta.drive.toLowerCase() === drive.toLowerCase()))
    .map((s) => ({ snap: s, bytes: s.result.meta.totalBytes, files: s.result.meta.fileCount, time: s.createdAt }))
    .sort((a, b) => a.time - b.time), [snapshots, drive])

  // Reset the selected point when switching drives so the detail bar never shows another drive's snapshot
  useEffect(() => { setSelectedIdx(null) }, [drive])

  // Select the latest point by default when data exists; keep the detail bar visible (do not auto-change after user picks)
  useEffect(() => {
    if (selectedIdx === null && points.length > 0) setSelectedIdx(points.length - 1)
  }, [points, selectedIdx])

  // Esc to close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // When the snapshot count changes, clamp an out-of-range selection to the last item
  useEffect(() => {
    if (selectedIdx !== null && selectedIdx >= points.length) setSelectedIdx(points.length ? points.length - 1 : null)
  }, [points.length, selectedIdx])

  const W = 720, H = 260, PAD = 48
  const chart = useMemo(() => {
    if (points.length < 2) return null
    const maxB = Math.max(...points.map((p) => p.bytes), 1)
    const minB = Math.min(...points.map((p) => p.bytes))
    const range = Math.max(maxB - minB, 1)
    const tMin = points[0].time, tMax = points[points.length - 1].time
    const tRange = Math.max(tMax - tMin, 1)
    const xy = points.map((p) => ({
      x: PAD + ((p.time - tMin) / tRange) * (W - PAD * 2),
      y: PAD + (1 - (p.bytes - minB) / range) * (H - PAD * 2),
    }))
    return { xy, path: polyline(xy), maxB, minB }
  }, [points])

  // Change between adjacent snapshots
  const changes = useMemo(() => {
    const out: { from: Snapshot; to: Snapshot; delta: number; fileDelta: number; idx: number }[] = []
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      out.push({ from: a.snap, to: b.snap, delta: b.bytes - a.bytes, fileDelta: b.files - a.files, idx: i })
    }
    return out.reverse()
  }, [points])

  // Fastest-growing directory (latest vs earliest snapshot, comparing total by path)
  const topGrowth = useMemo(() => {
    if (points.length < 2) return []
    const flatten = (root: FileNode): Map<string, { path: string; total: number }> => {
      const m = new Map<string, { path: string; total: number }>()
      const stack: { node: FileNode; depth: number }[] = [{ node: root, depth: 0 }]
      while (stack.length) {
        const { node, depth } = stack.pop()!
        // Only real directories: virtual "Other N items" nodes have fabricated paths.
        if (node.type === 'dir') m.set(node.path.toLowerCase(), { path: node.path, total: node.total })
        if (node.children && depth < 64) {
          for (const c of node.children) stack.push({ node: c, depth: depth + 1 })
        }
      }
      return m
    }
    const first = flatten(points[0].snap.result.root)
    const last = flatten(points[points.length - 1].snap.result.root)
    const rows: { path: string; delta: number }[] = []
    for (const [key, v] of last) {
      const d = v.total - (first.get(key)?.total || 0)
      if (d > 0) rows.push({ path: v.path, delta: d })
    }
    return rows.sort((a, b) => b.delta - a.delta).slice(0, 8)
  }, [points])

  const selected = selectedIdx !== null ? points[selectedIdx] : null

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="gov-head">
          <h3>{t('trend.title')}</h3>
          <span className="trend-sub">{t('trend.sub', { n: points.length })}</span>
          <button className="btn-icon" onClick={onClose} title={t('trend.close')}>×</button>
        </div>

        {points.length < 2 ? (
          <div className="gov-empty" style={{ padding: 60 }}>
            <div style={{ marginBottom: 16 }}>{t('trend.needMore')}</div>
            <button className="btn primary" onClick={onClose}>{t('trend.goScan')}</button>
          </div>
        ) : (
          <>
            <div className="trend-chart-wrap">
              <svg viewBox={`0 0 ${W} ${H}`} className="trend-svg" role="img" aria-label={t('trend.title')}>
                {[0, 1, 2, 3].map((i) => {
                  const y = PAD + (i / 3) * (H - PAD * 2)
                  const v = chart!.maxB - (i / 3) * (chart!.maxB - chart!.minB)
                  return <g key={i}>
                    <line x1={PAD} y1={y} x2={W - PAD} y2={y} className="trend-grid" />
                    <text x={PAD - 8} y={y + 4} textAnchor="end" className="trend-axis">{formatBytes(v)}</text>
                  </g>
                })}
                <path d={chart!.path} className="trend-line" />
                {chart!.xy.map((p, i) => (
                  <g key={i}>
                    <circle cx={p.x} cy={p.y} r={selectedIdx === i ? 7 : 4}
                      className={`trend-dot${selectedIdx === i ? ' selected' : ''}`} />
                    <circle cx={p.x} cy={p.y} r={14} className="trend-hit"
                      onClick={() => setSelectedIdx(i)} />
                  </g>
                ))}
              </svg>
            </div>

            {selected && (
              <div className="trend-selected">
                <div className="trend-sel-main">
                  <b>{selected.snap.name}</b>
                  <span>{formatDate(selected.time)}</span>
                  <span>{formatBytes(selected.bytes)}</span>
                  <span>{t('trend.files', { n: selected.files.toLocaleString() })}</span>
                </div>
                <button className="btn btn-sm primary" onClick={() => onLoad(selected.snap.id)}>{t('trend.loadThis')}</button>
              </div>
            )}

            <h4 className="trend-h4">{t('trend.changes')}</h4>
            <div className="trend-list">
              {changes.map((c) => (
                <div key={c.to.id}
                  className={`trend-row clickable${selectedIdx === c.idx ? ' active' : ''}`}
                  onClick={() => setSelectedIdx(c.idx)}>
                  <span className="trend-date">{formatDate(c.to.createdAt)}</span>
                  <span className={c.delta > 0 ? 'trend-up' : c.delta < 0 ? 'trend-down' : ''}>
                    {c.delta > 0 ? '+' : ''}{formatBytes(c.delta)}
                  </span>
                  <span className="trend-files">{c.fileDelta > 0 ? '+' : ''}{c.fileDelta.toLocaleString()} {t('view.files')}</span>
                  <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onLoad(c.to.id) }}>{t('trend.load')}</button>
                </div>
              ))}
            </div>

            {topGrowth.length > 0 && (
              <>
                <h4 className="trend-h4">{t('trend.fastest')}</h4>
                <div className="trend-list">
                  {topGrowth.map((r) => (
                    <div key={r.path} className="trend-row">
                      <span className="trend-path" title={r.path}>{r.path}</span>
                      <span className="trend-up">+{formatBytes(r.delta)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
