import type { FileNode, ScanResult } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from '../types'

interface Props {
  selected: FileNode | null
  result: ScanResult | null
  onCleanup: (paths: string[]) => void
  onLocate: (n: FileNode) => void
  onOpenGovernance: () => void
}

export default function InsightPanel({ selected, result, onCleanup, onLocate, onOpenGovernance }: Props) {
  const top = result?.topFiles.slice(0, 6) || []
  const dups = result?.duplicateGroups.slice(0, 4) || []
  const dupBytes = dups.reduce((s, g) => s + g.size * (g.files.length - 1), 0)

  return (
    <div className="insight">
      <button className="gov-entry" onClick={onOpenGovernance}>
        <span className="gov-entry-icon">◈</span>
        <span>治理中心</span>
        <span className="gov-entry-sub">重复 · 大文件 · 临时文件</span>
        <span className="gov-entry-arrow">›</span>
      </button>
      <section className="insight-section">
        <div className="insight-title">选中项详情</div>
        {selected ? (
          <div className="detail-card">
            <div className="detail-name">{selected.name}</div>
            <div className="detail-path" title={selected.path}>{selected.path}</div>
            <div className="detail-grid">
              <span>占用</span><b>{formatBytes(selected.total)}</b>
              <span>文件数</span><b>{selected.fileCount.toLocaleString()}</b>
              <span>类型</span><b>{selected.type === 'dir' ? '文件夹' : '文件'}</b>
              <span>修改时间</span><b>{formatDate(selected.mtime)}</b>
            </div>
            <div className="detail-actions">
              <button className="btn-sm" onClick={() => onLocate(selected)}>定位</button>
              <button className="btn-sm danger" onClick={() => onCleanup([selected.path])}>加入清理清单</button>
            </div>
          </div>
        ) : (
          <div className="insight-empty">在图中或列表中选择一项查看详情</div>
        )}
      </section>

      <section className="insight-section">
        <button className="insight-title insight-link" onClick={onOpenGovernance}>最大的文件 <span className="badge">全部 ›</span></button>
        <div className="mini-list">
          {top.map((f) => (
            <div className="mini-row" key={f.path} title={f.path}>
              <i className={`dot c-series-${CATEGORY_COLOR_INDEX[f.category]}`} />
              <span className="mini-name">{f.name}</span>
              <span className="mini-size">{formatBytes(f.size)}</span>
            </div>
          ))}
          {top.length === 0 && <div className="insight-empty">扫描后显示</div>}
        </div>
      </section>

      <section className="insight-section">
        <button className="insight-title insight-link" onClick={onOpenGovernance}>重复文件 <span className="badge badge-warn">可释放 {formatBytes(dupBytes)} ›</span></button>
        <div className="mini-list">
          {dups.map((g) => (
            <div className="mini-row" key={g.hash} title={g.files.join('\n')}>
              <i className="dot c-series-6" />
              <span className="mini-name">{g.files[0].split('\\').pop()}</span>
              <span className="mini-size">×{g.files.length} · {formatBytes(g.size)}</span>
            </div>
          ))}
          {dups.length === 0 && <div className="insight-empty">未发现 1MB 以上重复项</div>}
        </div>
      </section>

      <div className="demo-note">
        桌面版清理会真实移入回收站（可还原）；浏览器演示模式不删真文件。
      </div>
    </div>
  )
}
