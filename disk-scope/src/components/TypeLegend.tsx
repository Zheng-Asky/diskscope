import type { FileCategory } from '../types'
import { CATEGORY_LABEL, CATEGORY_COLOR_INDEX, formatBytes } from '../types'

interface Stat { category: FileCategory; bytes: number; count: number }
interface Props {
  stats: Stat[]
  active: string | null
  onToggle: (c: FileCategory | null) => void
}

const order: FileCategory[] = ['video', 'image', 'document', 'archive', 'code', 'system', 'audio', 'other']

export default function TypeLegend({ stats, active, onToggle }: Props) {
  const map = new Map(stats.map((s) => [s.category, s]))
  const total = stats.reduce((s, x) => s + x.bytes, 0) || 1
  return (
    <div className="legend">
      <div className="legend-head">文件类型 <span className="legend-hint">点击筛选</span></div>
      {order.map((cat) => {
        const s = map.get(cat)
        if (!s) return null
        const idx = CATEGORY_COLOR_INDEX[cat]
        const pct = (s.bytes / total) * 100
        return (
          <button
            key={cat}
            className={`legend-row ${active === cat ? 'active' : ''}`}
            onClick={() => onToggle(active === cat ? null : cat)}
          >
            <i className={`dot c-series-${idx}`} />
            <span className="legend-name">{CATEGORY_LABEL[cat]}</span>
            <span className="legend-bar"><i className={`c-series-${idx}`} style={{ width: `${pct}%` }} /></span>
            <span className="legend-pct">{pct.toFixed(1)}%</span>
            <span className="legend-size">{formatBytes(s.bytes)}</span>
          </button>
        )
      })}
    </div>
  )
}
