// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useMemo, useState } from 'react'
import type { FileNode, ScanResult, HashResult } from '../types'
import { formatBytes, formatDate } from '../types'
import { collectTempFiles, collectBigFiles, duplicateCleanupPaths } from '../governance'
import { buildIndex, type SearchIndex } from '../search'
import { api } from '../api'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

type Tab = 'dup' | 'big' | 'temp'
// Stable reference so the keep-selection effect cannot loop when duplicateGroups is absent.
const EMPTY_GROUPS: HashResult['groups'] = []

interface Props {
  result: ScanResult
  index?: SearchIndex
  tempExtensions?: string[]
  onClose: () => void
  onLocate: (n: FileNode) => void
  onCleanupPaths: (paths: string[], bytes: number) => void
}

export default function GovernancePanel({ result, index, tempExtensions, onClose, onLocate, onCleanupPaths }: Props) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('dup')
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [hashState, setHashState] = useState<HashResult | null>(null)
  const [hashing, setHashing] = useState(false)
  const [hashError, setHashError] = useState('')
  useEscape(onClose)

  const candidates = result.duplicateGroups || EMPTY_GROUPS
  const activeDups = hashState ? hashState.groups : candidates
  const big = useMemo(() => collectBigFiles(result), [result])
  const temps = useMemo(() => collectTempFiles(result.root, { extensions: tempExtensions }), [result, tempExtensions])

  // Reset hash verification whenever the underlying scan result changes (drive switch / rescan)
  useEffect(() => {
    setHashState(null)
    setHashError('')
    setHashing(false)
  }, [result])

  // Keep the first item of each group by default
  useEffect(() => {
    const k: Record<string, string> = {}
    for (const g of activeDups) k[g.hash] = g.files[0]
    setKeep(k)
  }, [activeDups])

  const runHash = async () => {
    if (hashing || candidates.length === 0) return
    const target = result
    setHashing(true); setHashError('')
    try {
      const res = await api.hashDuplicates(candidates)
      if (target === result) setHashState(res)
    } catch (e) {
      if (target === result) setHashError((e as Error).message)
    } finally {
      if (target === result) setHashing(false)
    }
  }

  const dupPlan = duplicateCleanupPaths(activeDups, keep)
  const tempBytes = temps.reduce((s, x) => s + x.node.total, 0)
  const bigBytes = big.reduce((s, f) => s + f.size, 0)

  // Reuse the prebuilt search index for O(1) path lookup instead of rebuilding it on open
  const nodeMap = useMemo(() => {
    const m = new Map<string, FileNode>()
    m.set(result.root.path.toLowerCase(), result.root)
    for (const e of (index || buildIndex(result.root)).entries) m.set(e.lowerPath, e.node)
    return m
  }, [result, index])

  const locatePath = (path: string) => {
    const node = nodeMap.get(path.toLowerCase())
    if (node) onLocate(node)
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-wide gov-panel" onClick={(e) => e.stopPropagation()}>
        <div className="gov-head">
          <h3>{t('gov.title')}</h3>
          <div className="gov-tabs">
            <button className={tab === 'dup' ? 'active' : ''} onClick={() => setTab('dup')}>{t('gov.dup')} <span className="badge">{t('gov.groups', { n: activeDups.length })}</span></button>
            <button className={tab === 'big' ? 'active' : ''} onClick={() => setTab('big')}>{t('gov.big')} <span className="badge">{t('gov.items', { n: big.length })}</span></button>
            <button className={tab === 'temp' ? 'active' : ''} onClick={() => setTab('temp')}>{t('gov.temp')} <span className="badge">{t('gov.items', { n: temps.length })}</span></button>
          </div>
          <button className="btn-icon" onClick={onClose} title={t('gov.close')}>×</button>
        </div>

        {tab === 'dup' && (
          <>
            <div className="gov-hash-bar">
              <span className="gov-hash-info">
                {hashState
                  ? t('gov.hashVerified', {
                    cand: candidates.length, real: hashState.groups.length,
                    false: Math.max(0, candidates.length - hashState.groups.length),
                    hashed: hashState.hashed,
                    failed: hashState.failed ? t('gov.hashFailedPart', { n: hashState.failed }) : '',
                  })
                  : t('gov.hashPreFilter', { n: candidates.length })}
              </span>
              <button className="btn btn-sm" onClick={runHash} disabled={hashing || candidates.length === 0}>
                {hashing ? t('gov.hashing') : hashState ? t('gov.rehash') : t('gov.hashCheck')}
              </button>
            </div>
            {hashError && <div className="gov-hash-error">{t('gov.hashError', { msg: hashError })}</div>}
            <div className="gov-list">
              {activeDups.map((g) => (
                <div key={g.hash} className="gov-dup-group">
                  <div className="gov-group-head">
                    <span className="gov-group-name">{g.files[0]?.split('\\').pop() || t('gov.dup')}</span>
                    <span className="gov-group-size">{formatBytes(g.size)} × {g.files.length}</span>
                    <span className="gov-group-gain">{t('gov.reclaimable', { size: formatBytes(g.size * (g.files.length - 1)) })}</span>
                  </div>
                  {g.files.map((f) => (
                    <div key={f} className="gov-dup-row">
                      <label className="gov-keep">
                        <input type="radio" name={g.hash} checked={keep[g.hash] === f}
                          onChange={() => setKeep((k) => ({ ...k, [g.hash]: f }))} />
                        {t('gov.keep')}
                      </label>
                      <button className="gov-path" onClick={() => locatePath(f)} title={f}>{f}</button>
                    </div>
                  ))}
                </div>
              ))}
              {activeDups.length === 0 && <div className="gov-empty">{hashState ? t('gov.noTrueDups') : t('gov.noDups')}</div>}
            </div>
            <div className="gov-footer">
              <span>{t('gov.cleanDup', { n: dupPlan.paths.length, size: formatBytes(dupPlan.bytes) })}</span>
              <button className="btn primary" disabled={dupPlan.paths.length === 0}
                onClick={() => onCleanupPaths(dupPlan.paths, dupPlan.bytes)}>{t('cleanup.add')}</button>
            </div>
          </>
        )}

        {tab === 'big' && (
          <>
            <p>{t('gov.bigDesc')}</p>
            <div className="gov-list">
              {big.map((f, i) => (
                <div key={f.path} className="gov-big-row">
                  <span className="gov-idx">{i + 1}</span>
                  <i className={`dot c-series-${f.colorIndex}`} />
                  <button className="gov-name" onClick={() => locatePath(f.path)} title={f.path}>{f.name}</button>
                  <span className="gov-size">{formatBytes(f.size)}</span>
                  <span className="gov-date">{formatDate(f.mtime)}</span>
                  <button className="btn btn-sm" onClick={() => onCleanupPaths([f.path], f.size)}>{t('gov.clean')}</button>
                </div>
              ))}
              {big.length === 0 && <div className="gov-empty">{t('gov.noBig')}</div>}
            </div>
            <div className="gov-footer">
              <span>{t('gov.total', { n: big.length, size: formatBytes(bigBytes) })}</span>
              <button className="btn primary" disabled={big.length === 0}
                onClick={() => onCleanupPaths(big.map((f) => f.path), bigBytes)}>{t('gov.cleanAll')}</button>
            </div>
          </>
        )}

        {tab === 'temp' && (
          <>
            <p>{t('gov.tempDesc')}</p>
            <div className="gov-list">
              {temps.map((x) => (
                <div key={x.node.id} className="gov-big-row">
                  <i className="dot c-series-6" />
                  <button className="gov-name" onClick={() => onLocate(x.node)} title={x.node.path}>{x.node.name}</button>
                  <span className="gov-reason">{t(x.reason, { ext: x.ext || '' })}</span>
                  <span className="gov-size">{formatBytes(x.node.total)}</span>
                  <button className="btn btn-sm" onClick={() => onCleanupPaths([x.node.path], x.node.total)}>{t('gov.clean')}</button>
                </div>
              ))}
              {temps.length === 0 && <div className="gov-empty">{t('gov.noTemp')}</div>}
            </div>
            <div className="gov-footer">
              <span>{t('gov.totalReclaim', { n: temps.length, size: formatBytes(tempBytes) })}</span>
              <button className="btn primary" disabled={temps.length === 0}
                onClick={() => onCleanupPaths(temps.map((x) => x.node.path), tempBytes)}>{t('gov.cleanAll')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
