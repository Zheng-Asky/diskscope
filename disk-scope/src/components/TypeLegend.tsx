// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { FileCategory } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes } from '../types'
import { useI18n, type MessageKey } from '../i18n'

interface Stat { category: FileCategory; bytes: number; count: number }
interface Props {
  stats: Stat[]
  active: string | null
  hoverCategory?: FileCategory | null
  onHoverCategory?: (c: FileCategory | null) => void
  onToggle: (c: FileCategory | null) => void
}

const order: FileCategory[] = ['video', 'image', 'document', 'archive', 'code', 'system', 'audio', 'other']

export default function TypeLegend({ stats, active, hoverCategory, onHoverCategory, onToggle }: Props) {
  const { t } = useI18n()
  const map = new Map(stats.map((s) => [s.category, s]))
  const total = stats.reduce((s, x) => s + x.bytes, 0) || 1
  return (
    <div className="legend" onMouseLeave={() => onHoverCategory?.(null)}>
      <div className="legend-head">{t('view.typeLegend')} <span className="legend-hint">{t('view.clickToFilter')}</span></div>
      {order.map((cat) => {
        const s = map.get(cat)
        if (!s) return null
        const idx = CATEGORY_COLOR_INDEX[cat]
        const pct = (s.bytes / total) * 100
        return (
          <button
            key={cat}
            className={`legend-row ${active === cat ? 'active' : ''}${hoverCategory === cat ? ' hovered' : ''}`}
            onMouseEnter={() => onHoverCategory?.(cat)}
            onClick={() => onToggle(active === cat ? null : cat)}
          >
            <i className={`dot c-series-${idx}`} />
            <span className="legend-name">{t(`category.${cat}` as MessageKey)}</span>
            <span className="legend-bar"><i className={`c-series-${idx}`} style={{ width: `${pct}%` }} /></span>
            <span className="legend-pct">{pct.toFixed(1)}%</span>
            <span className="legend-size">{formatBytes(s.bytes)}</span>
          </button>
        )
      })}
    </div>
  )
}
