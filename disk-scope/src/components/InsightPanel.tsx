// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import type { DiskHealth, FileNode, ScanResult } from '../types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from '../types'
import { collectAgingFiles } from '../governance'
import { useI18n } from '../i18n'

interface Props {
  selected: FileNode | null
  result: ScanResult | null
  agingDays?: number
  health?: DiskHealth | null
  onCleanup: (paths: string[]) => void
  onLocate: (n: FileNode) => void
  onOpenGovernance: () => void
}

export default function InsightPanel({ selected, result, agingDays = 180, health, onCleanup, onLocate, onOpenGovernance }: Props) {
  const { t } = useI18n()
  const top = result?.topFiles.slice(0, 6) || []
  const dups = result?.duplicateGroups.slice(0, 4) || []
  const dupBytes = dups.reduce((s, g) => s + g.size * (g.files.length - 1), 0)
  const aging = result ? collectAgingFiles(result.root, agingDays) : []
  const agingBytes = aging.reduce((s, n) => s + n.total, 0)

  return (
    <div className="insight">
      <button className="gov-entry" onClick={onOpenGovernance}>
        <span className="gov-entry-icon">◈</span>
        <span>{t('gov.title')}</span>
        <span className="gov-entry-sub">{t('gov.entrySub')}</span>
        <span className="gov-entry-arrow">›</span>
      </button>
      <section className="insight-section">
        <div className="insight-title">{t('insight.selected')}</div>
        {selected ? (
          <div className="detail-card">
            <div className="detail-name">{selected.name}</div>
            <div className="detail-path" title={selected.path}>{selected.path}</div>
            <div className="detail-grid">
              <span>{t('insight.used')}</span><b>{formatBytes(selected.total)}</b>
              <span>{t('insight.fileCount')}</span><b>{selected.fileCount.toLocaleString()}</b>
              <span>{t('insight.type')}</span><b>{selected.type === 'dir' ? t('view.folder') : selected.type === 'virtual' ? t('view.virtual') : t('view.file')}</b>
              <span>{t('view.modified')}</span><b>{formatDate(selected.mtime)}</b>
              <span>{t('view.accessed')}</span><b>{formatDate(selected.atime || selected.mtime)}</b>
              {selected.owner && <><span>{t('insight.owner')}</span><b>{selected.owner}</b></>}
            </div>
            <div className="detail-actions">
              <button className="btn-sm" onClick={() => onLocate(selected)}>{t('insight.locate')}</button>
              <button className="btn-sm danger" disabled={selected.type === 'virtual'}
                onClick={() => onCleanup([selected.path])}>{t('cleanup.add')}</button>
            </div>
          </div>
        ) : (
          <div className="insight-empty">{t('insight.selectHint')}</div>
        )}
      </section>

      <section className="insight-section">
        <button className="insight-title insight-link" onClick={onOpenGovernance}>{t('insight.largest')} <span className="badge">{t('insight.all')}</span></button>
        <div className="mini-list">
          {top.map((f) => (
            <div className="mini-row" key={f.path} title={f.path}>
              <i className={`dot c-series-${CATEGORY_COLOR_INDEX[f.category]}`} />
              <span className="mini-name">{f.name}</span>
              <span className="mini-size">{formatBytes(f.size)}</span>
            </div>
          ))}
          {top.length === 0 && <div className="insight-empty">{t('insight.afterScan')}</div>}
        </div>
      </section>

      <section className="insight-section">
        <button className="insight-title insight-link" onClick={onOpenGovernance}>{t('gov.dup')} <span className="badge badge-warn">{t('gov.reclaimable', { size: formatBytes(dupBytes) })} ›</span></button>
        <div className="mini-list">
          {dups.map((g) => (
            <div className="mini-row" key={g.hash} title={g.files.join('\n')}>
              <i className="dot c-series-6" />
              <span className="mini-name">{g.files[0]?.split('\\').pop() || t('gov.dup')}</span>
              <span className="mini-size">×{g.files.length} · {formatBytes(g.size)}</span>
            </div>
          ))}
          {dups.length === 0 && <div className="insight-empty">{t('insight.noDups')}</div>}
        </div>
      </section>

      <section className="insight-section">
        <div className="insight-title insight-link">
          {t('insight.aging', { days: agingDays })}
          <button className="badge badge-warn" disabled={aging.length === 0}
            onClick={() => onCleanup(aging.map((n) => n.path))}>
            {t('gov.reclaimable', { size: formatBytes(agingBytes) })} ›
          </button>
        </div>
        <div className="mini-list">
          {aging.slice(0, 6).map((n) => (
            <div className="mini-row" key={n.path} title={`${n.path}\n${t('view.accessed')}: ${formatDate(n.atime || n.mtime)}`}
              onClick={() => onLocate(n)} style={{ cursor: 'pointer' }}>
              <i className={`dot c-series-${CATEGORY_COLOR_INDEX[n.category]}`} />
              <span className="mini-name">{n.name}</span>
              <span className="mini-size">{formatBytes(n.total)}</span>
            </div>
          ))}
          {aging.length === 0 && <div className="insight-empty">{t('insight.noAging')}</div>}
        </div>
      </section>

      <section className="insight-section">
        <div className="insight-title">{t('health.title')}</div>
        {health && health.status !== 'unsupported' ? (
          <div className="detail-card">
            <div className="detail-name">{health.model || health.drive}</div>
            <div className="detail-grid">
              <span>{t('health.bus')}</span><b>{health.bus || '—'}</b>
              {health.firmware && <><span>{t('health.firmware')}</span><b>{health.firmware}</b></>}
              {health.temperatureC != null && <><span>{t('health.temp')}</span><b>{health.temperatureC} °C</b></>}
              <span>{t('health.smart')}</span><b className={health.smartFailing ? 'health-warn' : ''}>
                {health.smartFailing ? t('health.smartWarn')
                  : health.smartSupported ? t('health.smartOk') : t('health.smartUnknown')}
              </b>
            </div>
          </div>
        ) : (
          <div className="insight-empty">{t('health.unavailable')}</div>
        )}
      </section>

      <div className="demo-note">{t('insight.demoNote')}</div>
    </div>
  )
}
