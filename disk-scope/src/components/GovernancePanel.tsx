import { useEffect, useMemo, useState } from 'react'
import type { FileNode, ScanResult, HashResult } from '../types'
import { formatBytes, formatDate } from '../types'
import { collectTempFiles, collectBigFiles, duplicateCleanupPaths, type TempFile } from '../governance'
import { api } from '../api'

type Tab = 'dup' | 'big' | 'temp'

interface Props {
  result: ScanResult
  onClose: () => void
  onLocate: (n: FileNode) => void
  onCleanupPaths: (paths: string[], bytes: number) => void
}

export default function GovernancePanel({ result, onClose, onLocate, onCleanupPaths }: Props) {
  const [tab, setTab] = useState<Tab>('dup')
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [hashState, setHashState] = useState<HashResult | null>(null)
  const [hashing, setHashing] = useState(false)
  const [hashError, setHashError] = useState('')

  const candidates = result.duplicateGroups || []
  const activeDups = hashState ? hashState.groups : candidates
  const big = useMemo(() => collectBigFiles(result), [result])
  const temps = useMemo(() => collectTempFiles(result.root), [result])

  // 默认每组保留第一个
  useEffect(() => {
    const k: Record<string, string> = {}
    for (const g of activeDups) k[g.hash] = g.files[0]
    setKeep(k)
  }, [activeDups])

  const runHash = async () => {
    if (hashing || candidates.length === 0) return
    setHashing(true); setHashError('')
    try {
      const res = await api.hashDuplicates(candidates)
      setHashState(res)
    } catch (e) {
      setHashError((e as Error).message)
    } finally { setHashing(false) }
  }

  const dupPlan = duplicateCleanupPaths(activeDups, keep)
  const tempBytes = temps.reduce((s, t) => s + t.node.total, 0)
  const bigBytes = big.reduce((s, f) => s + f.size, 0)

  // 在树中按路径找节点（用于定位）
  const locatePath = (path: string) => {
    const find = (n: FileNode): FileNode | null => {
      if (n.path === path) return n
      if (n.children) for (const c of n.children) { const r = find(c); if (r) return r }
      return null
    }
    const node = find(result.root)
    if (node) onLocate(node)
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-wide gov-panel" onClick={(e) => e.stopPropagation()}>
        <div className="gov-head">
          <h3>治理中心</h3>
          <div className="gov-tabs">
            <button className={tab === 'dup' ? 'active' : ''} onClick={() => setTab('dup')}>重复文件 <span className="badge">{activeDups.length} 组</span></button>
            <button className={tab === 'big' ? 'active' : ''} onClick={() => setTab('big')}>大文件 <span className="badge">{big.length} 项</span></button>
            <button className={tab === 'temp' ? 'active' : ''} onClick={() => setTab('temp')}>临时文件 <span className="badge">{temps.length} 项</span></button>
          </div>
          <button className="btn-icon" onClick={onClose} title="关闭">×</button>
        </div>

        {tab === 'dup' && (
          <>
            <div className="gov-hash-bar">
              <span className="gov-hash-info">
                {hashState
                  ? `✓ 内容 SHA-256 已校验：${candidates.length} 组候选 → ${hashState.groups.length} 组真重复，排除 ${Math.max(0, candidates.length - hashState.groups.length)} 组误判（校验 ${hashState.hashed} 文件${hashState.failed ? `，${hashState.failed} 读取失败` : ''}）`
                  : `当前为"同名+同大小"预筛（${candidates.length} 组），可能误判。建议做内容哈希校验。`}
              </span>
              <button className="btn btn-sm" onClick={runHash} disabled={hashing || candidates.length === 0}>
                {hashing ? '校验中…' : hashState ? '重新校验' : '内容哈希校验'}
              </button>
            </div>
            {hashError && <div className="gov-hash-error">校验失败：{hashError}</div>}
            <div className="gov-list">
              {activeDups.map((g) => (
                <div key={g.hash} className="gov-dup-group">
                  <div className="gov-group-head">
                    <span className="gov-group-name">{g.files[0].split('\\').pop()}</span>
                    <span className="gov-group-size">{formatBytes(g.size)} × {g.files.length}</span>
                    <span className="gov-group-gain">可释放 {formatBytes(g.size * (g.files.length - 1))}</span>
                  </div>
                  {g.files.map((f) => (
                    <div key={f} className="gov-dup-row">
                      <label className="gov-keep">
                        <input type="radio" name={g.hash} checked={keep[g.hash] === f}
                          onChange={() => setKeep((k) => ({ ...k, [g.hash]: f }))} />
                        保留
                      </label>
                      <button className="gov-path" onClick={() => locatePath(f)} title={f}>{f}</button>
                    </div>
                  ))}
                </div>
              ))}
              {activeDups.length === 0 && <div className="gov-empty">{hashState ? '内容哈希校验后未发现真重复文件' : '未发现重复文件（1MB 以上、同名同大小）'}</div>}
            </div>
            <div className="gov-footer">
              <span>将清理 <b>{dupPlan.paths.length}</b> 个文件 · 释放约 <b className="ok">{formatBytes(dupPlan.bytes)}</b></span>
              <button className="btn primary" disabled={dupPlan.paths.length === 0}
                onClick={() => onCleanupPaths(dupPlan.paths, dupPlan.bytes)}>加入清理清单</button>
            </div>
          </>
        )}

        {tab === 'big' && (
          <>
            <p>扫描到的最大文件（≥10MB）。点击路径可定位，或加入清理清单。</p>
            <div className="gov-list">
              {big.map((f, i) => (
                <div key={f.path} className="gov-big-row">
                  <span className="gov-idx">{i + 1}</span>
                  <i className={`dot c-series-${f.colorIndex}`} />
                  <button className="gov-name" onClick={() => locatePath(f.path)} title={f.path}>{f.name}</button>
                  <span className="gov-size">{formatBytes(f.size)}</span>
                  <span className="gov-date">{formatDate(f.mtime)}</span>
                  <button className="btn btn-sm" onClick={() => onCleanupPaths([f.path], f.size)}>清理</button>
                </div>
              ))}
              {big.length === 0 && <div className="gov-empty">没有超过 10MB 的文件</div>}
            </div>
            <div className="gov-footer">
              <span>共 <b>{big.length}</b> 项 · 合计 {formatBytes(bigBytes)}</span>
              <button className="btn primary" disabled={big.length === 0}
                onClick={() => onCleanupPaths(big.map((f) => f.path), bigBytes)}>全部加入清理</button>
            </div>
          </>
        )}

        {tab === 'temp' && (
          <>
            <p>按扩展名与路径规则识别的临时/缓存文件。基于当前已加载的扫描树，请确认后再清理。</p>
            <div className="gov-list">
              {temps.map((t: TempFile) => (
                <div key={t.node.id} className="gov-big-row">
                  <i className="dot c-series-6" />
                  <button className="gov-name" onClick={() => onLocate(t.node)} title={t.node.path}>{t.node.name}</button>
                  <span className="gov-reason">{t.reason}</span>
                  <span className="gov-size">{formatBytes(t.node.total)}</span>
                  <button className="btn btn-sm" onClick={() => onCleanupPaths([t.node.path], t.node.total)}>清理</button>
                </div>
              ))}
              {temps.length === 0 && <div className="gov-empty">未识别到临时/缓存文件</div>}
            </div>
            <div className="gov-footer">
              <span>共 <b>{temps.length}</b> 项 · 可释放约 <b className="ok">{formatBytes(tempBytes)}</b></span>
              <button className="btn primary" disabled={temps.length === 0}
                onClick={() => onCleanupPaths(temps.map((t) => t.node.path), tempBytes)}>全部加入清理</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
